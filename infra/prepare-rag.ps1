param([string]$Directory = (Join-Path $PSScriptRoot '../../ticketflow-rag-runtime'))
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Path $Directory -Force | Out-Null
$models = @{
    'qwen3-embedding' = '06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439'
    'qwen3' = '3d0b790534fe4b79525fc3692950408dca41171676ed7e21db57af5c65ef6ab6'
}
foreach ($name in $models.Keys) {
    $file = Join-Path $Directory "$name.gguf"
    $digest = $models[$name]
    if (!(Test-Path -LiteralPath $file)) {
        curl.exe -fSL --retry 3 "https://registry.ollama.ai/v2/library/$name/blobs/sha256:$digest" -o "$file.part"
        if ($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath "$file.part").Hash -ne $digest) {
            throw "Download or checksum failed for $name"
        }
        Move-Item -LiteralPath "$file.part" -Destination $file
    }
    if ((Get-FileHash -LiteralPath $file).Hash -ne $digest) { throw "Unexpected model at $file" }
}
$env:RAG_MODEL_DIR = (Resolve-Path -LiteralPath $Directory).Path
docker compose -f "$PSScriptRoot/../compose.rag.yaml" up -d --wait --wait-timeout 180
if ($LASTEXITCODE -ne 0) { throw 'Model startup failed' }
