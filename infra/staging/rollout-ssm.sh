#!/usr/bin/env bash
set -euo pipefail
bundle=${1:?Pass the release archive}
: "${STAGING_BUCKET:?}" "${STAGING_INSTANCE_ID:?}" "${STAGING_ENV_PARAMETER:?}"
[[ $STAGING_BUCKET =~ ^[a-z0-9][a-z0-9.-]+$ ]]
[[ $STAGING_INSTANCE_ID =~ ^i-[a-f0-9]+$ ]]
[[ $STAGING_ENV_PARAMETER =~ ^/[a-zA-Z0-9/_-]+$ ]]
[[ $GITHUB_SHA =~ ^[a-f0-9]{40}$ ]]
uri="s3://$STAGING_BUCKET/releases/$GITHUB_SHA.tar.gz"
checksum=$(sha256sum "$bundle" | cut -d' ' -f1)
aws s3 cp --only-show-errors "$bundle" "$uri"
script=$(cat <<EOF
set -eu
umask 077
state=/opt/ticketflow
release="\$state/releases/$GITHUB_SHA"
mkdir -p "\$release"
bundle=\$(mktemp)
secrets=\$(mktemp "\$state/.runtime-XXXXXXXX")
trap 'rm -f -- "\$bundle" "\$secrets"' EXIT
aws s3 cp --only-show-errors '$uri' "\$bundle"
printf '%s  %s\\n' '$checksum' "\$bundle" | sha256sum -c -
tar -xzf "\$bundle" -C "\$release"
aws ssm get-parameter --name '$STAGING_ENV_PARAMETER' --with-decryption --query 'Parameter.Value' --output text >"\$secrets"
test -s "\$secrets"
TICKETFLOW_ENV_FILE="\$secrets" "\$release/deploy.sh" "\$release" "\$state"
mv -f -- "\$secrets" "\$state/runtime.env"
EOF
)
parameters=$(jq -n --arg script "$script" '{commands: [$script], executionTimeout: ["600"]}')
id=$(aws ssm send-command --document-name AWS-RunShellScript --instance-ids "$STAGING_INSTANCE_ID" \
  --parameters "$parameters" --query Command.CommandId --output text)
for attempt in {1..90}; do
  status=$(aws ssm get-command-invocation --command-id "$id" --instance-id "$STAGING_INSTANCE_ID" \
    --query Status --output text 2>/dev/null || true)
  case "$status" in
    Success) echo "SSM deployment succeeded ($id)"; exit 0 ;;
    Failed|Cancelled|TimedOut|Cancelling) echo "SSM rollout $status ($id)" >&2; exit 1 ;;
  esac
  sleep 7
done
echo "Timed out polling SSM invocation $id" >&2
exit 1
