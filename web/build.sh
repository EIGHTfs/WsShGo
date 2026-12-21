#!/bin/sh
# 前端构建脚本：tsc + vite build，然后把产物 JS 的 hash 写进 config.js 作为版本号。
# 版本号取 hash 的目的：API/WS 请求带 ?v=<hash>，浏览器缓存随构建版本自动失效。
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$SCRIPT_DIR"

npm run build

# 从 dist/index.html 引用的 JS 文件名提取 Vite 生成的 hash。
JS_REF=$(grep -oE 'assets/index-[A-Za-z0-9_-]+\.js' dist/index.html | head -1)
if [ -z "$JS_REF" ]; then
  echo "build.sh: 未能从 index.html 提取 JS hash" >&2
  exit 1
fi
BASENAME=$(basename "$JS_REF")
# index-XXXXXXXX.js -> XXXXXXXX
BUILD_HASH=$(printf '%s' "$BASENAME" | sed -E 's/^index-([A-Za-z0-9_-]+)\.js$/\1/')

printf 'window.__WEBSSH_CONFIG__ = { apiBase: "", version: "%s" };\n' "$BUILD_HASH" > dist/config.js
echo "build.sh: version=$BUILD_HASH"
