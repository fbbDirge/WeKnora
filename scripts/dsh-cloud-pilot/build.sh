#!/usr/bin/env bash
# Rebuild the locked Web pilot on Linux/amd64. Do not publish any ports.
set -eu
cd "$(dirname "$0")"
base=$(awk '$1=="FROM" {print $2; exit}' Dockerfile)
tag=$(awk '$1=="image:" {print $2; exit}' compose.yaml)
plugin=${1:-../../packages/wxg-prc-cpg-dsh-enterprise-login-1.5.0.tgz}
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cp "$plugin" "$work/login.tgz"
cp Dockerfile .dockerignore probe.mjs runtime.patch.yml profile.json package*.json "$work/"
cd "$work"
echo '0461460c7005b7f62cb923d8ee2d73ecc333c7b1b2601c4d2112b68e65b2a133  login.tgz' | sha256sum -c -
docker run --rm --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt=no-new-privileges \
  --memory 512m --memory-swap 768m --cpus 0.8 --pids-limit 96 --read-only \
  --tmpfs /tmp:rw,nosuid,nodev,noexec,size=128m -v "$work:/build" -w /build \
  -e NODE_OPTIONS=--max-old-space-size=340 "$base" \
  npm ci --cache=/build/.cache --ignore-scripts --no-fund --no-audit --maxsockets=16
docker build --network none -t "$tag" .
