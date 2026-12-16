#!/usr/bin/env bash
set -euo pipefail

case "$1" in
  controller) prefix=github.com/yttydcs/forkself/controller/internal/buildinfo.Build ;;
  node) prefix=main.build ;;
  *) echo "Expected controller or node" >&2; exit 1 ;;
esac

flags="-s -w -X ${prefix}Version=$APP_VERSION -X ${prefix}Channel=$APP_CHANNEL -X ${prefix}Commit=$APP_COMMIT -X ${prefix}Time=$BUILD_TIME"
mkdir dist-bin
export CGO_ENABLED=0 GOAMD64=v1
for target in linux-amd64 linux-arm64 windows-amd64.exe; do
  arch="${target#*-}"
  GOOS="${target%-*}" GOARCH="${arch%.exe}" go build -trimpath -ldflags "$flags" \
    -o "dist-bin/forkself-$1-$target" "./cmd/$1"
done
(cd dist-bin && sha256sum forkself-* > SHA256SUMS)
