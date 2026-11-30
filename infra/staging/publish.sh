#!/usr/bin/env bash
set -euo pipefail
out=${1:?Pass the bundle directory}
mkdir -p "$out"
cp compose.yaml "$out/"
cp infra/staging/{compose.staging.yaml,Caddyfile,staging-realip.conf,common.sh,deploy.sh,db-maintenance.sh} "$out/"
chmod 0755 "$out/"*.sh
: >"$out/images.env"
for target in backend migrate web; do
  image="ghcr.io/${GITHUB_REPOSITORY,,}-$target"
  metadata=$(mktemp)
  docker buildx build --platform linux/amd64 --push --file infra/docker/Dockerfile \
    --target "$target" --tag "$image:$GITHUB_SHA" --metadata-file "$metadata" \
    --label "org.opencontainers.image.source=$GITHUB_SERVER_URL/$GITHUB_REPOSITORY" \
    --label "org.opencontainers.image.revision=$GITHUB_SHA" .
  digest=$(jq -er '."containerimage.digest" | select(test("^sha256:[a-f0-9]{64}$"))' "$metadata")
  printf '%s_IMAGE=%s@%s\n' "${target^^}" "$image" "$digest" >>"$out/images.env"
  rm -f -- "$metadata"
done
