#!/bin/bash
# WsShGo SPK 一键打包（群晖套件格式，参照 spksrc 约定）。
# 用法: bash tools/build-spk.sh [--version 0.1.1-1] [--bin /path/to/wsshgo] [--out /path/to/out.spk]
# 默认从本项目 GitHub Release v0.1.1 下载 amd64 静态二进制；WSSHGO_BIN 可覆盖。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SPK_TEMPLATE="$SCRIPT_DIR/spk"
VERSION="0.1.1-1"
BINARY="${WSSHGO_BIN:-}"
OUT_FILE=""
RELEASE_TAG="v0.1.1"
RELEASE_ASSET="wsshgo-linux-amd64.tar.gz"
GITHUB_REPO="EIGHTfs/WsShGo"

while [ $# -gt 0 ]; do
  case "$1" in
    --version) VERSION="$2"; shift 2 ;;
    --bin) BINARY="$2"; shift 2 ;;
    --out) OUT_FILE="$2"; shift 2 ;;
    *) echo "未知参数: $1" >&2; exit 1 ;;
  esac
done

. "$SCRIPT_DIR/deps.sh"
check_build_deps

WORK_DIR="$PROJECT_ROOT/.spk-build"
PKG_SRC="$WORK_DIR/package-src"
SPK_NAME="WsShGo-x86_64-${VERSION}"
[ -n "$OUT_FILE" ] || OUT_FILE="$PROJECT_ROOT/${SPK_NAME}.spk"

# 每次构建从干净目录开始（仅清本脚本自己的临时构建目录）。
rm -rf "$WORK_DIR"
mkdir -p "$PKG_SRC/bin" "$PKG_SRC/ui"

# 1. 获取静态二进制（embed 前端，运行时零外部依赖）。
if [ -z "$BINARY" ]; then
  ARCHIVE="$WORK_DIR/$RELEASE_ASSET"
  URL="https://github.com/${GITHUB_REPO}/releases/download/${RELEASE_TAG}/${RELEASE_ASSET}"
  echo "下载 Release 二进制: $URL"
  curl -fsSL --retry 2 --connect-timeout 8 --max-time 180 -o "$ARCHIVE" "$URL"
  tar xzf "$ARCHIVE" -C "$WORK_DIR"
  BINARY="$(find "$WORK_DIR" -maxdepth 2 -type f -name 'wsshgo' -perm /111 | head -1)"
  [ -n "$BINARY" ] || { echo "解压后未找到 wsshgo 二进制" >&2; exit 1; }
fi
# CIFS 挂载下 install -m 会触发 chmod EPERM；用 cp 后由 tar --mode 统一设执行位。
cp "$BINARY" "$PKG_SRC/bin/wsshgo"
cp "$SCRIPT_DIR/service-setup.sh" "$PKG_SRC/bin/service-setup.sh"
cp -r "$SPK_TEMPLATE/ui/." "$PKG_SRC/ui/"

# 2. 内层 package.tgz（gzip，解压即 target 内容）。
( cd "$PKG_SRC" && tar czf "$WORK_DIR/package.tgz" --owner=0 --group=0 --mode=0755 . )

# 3. 组装外层 SPK 目录（未压缩 tar，无 ./ 前缀）。
ASSEMBLE="$WORK_DIR/assemble"
mkdir -p "$ASSEMBLE/conf" "$ASSEMBLE/scripts" "$ASSEMBLE/ui" "$ASSEMBLE/WIZARD_UIFILES"
cp "$SPK_TEMPLATE/INFO" "$ASSEMBLE/INFO"
cp "$SPK_TEMPLATE/icons/PACKAGE_ICON.PNG" "$ASSEMBLE/PACKAGE_ICON.PNG"
cp "$SPK_TEMPLATE/icons/PACKAGE_ICON_256.PNG" "$ASSEMBLE/PACKAGE_ICON_256.PNG"
cp "$SPK_TEMPLATE/conf/"* "$ASSEMBLE/conf/"
cp "$SPK_TEMPLATE/scripts/"* "$ASSEMBLE/scripts/"
cp -r "$SPK_TEMPLATE/ui/." "$ASSEMBLE/ui/"
cp "$SPK_TEMPLATE/WIZARD_UIFILES/"* "$ASSEMBLE/WIZARD_UIFILES/"
cp "$WORK_DIR/package.tgz" "$ASSEMBLE/package.tgz"

# INFO checksum 写 package.tgz 的 md5（群晖套件中心校验用）。
CHECKSUM="$(md5sum "$ASSEMBLE/package.tgz" | awk '{print $1}')"
python3 - "$ASSEMBLE/INFO" "$CHECKSUM" <<'PY'
import sys
path, checksum = sys.argv[1], sys.argv[2]
lines = open(path, encoding="utf-8").read().splitlines()
out = ["checksum=\"%s\"" % checksum if line.startswith("checksum=") else line for line in lines]
open(path, "w", encoding="utf-8").write("\n".join(out) + "\n")
PY

# 4. 外层未压缩 tar，文件列表不带 ./ 前缀。
( cd "$ASSEMBLE" && tar cf "$OUT_FILE" --mode=0755 \
    INFO PACKAGE_ICON.PNG PACKAGE_ICON_256.PNG conf scripts ui WIZARD_UIFILES package.tgz )

# 5. 格式自检（指南装前自测清单）。
python3 - "$OUT_FILE" <<'PY'
import json, sys, tarfile
path = sys.argv[1]
with tarfile.open(path, "r:") as outer:
    names = outer.getnames()
    assert all(not n.startswith("./") for n in names), "外层含 ./ 前缀"
    for required in ("INFO", "PACKAGE_ICON.PNG", "PACKAGE_ICON_256.PNG",
                     "conf/privilege", "conf/resource", "scripts/start-stop-status",
                     "ui/config", "package.tgz"):
        assert required in names, f"缺少 {required}"
    info = outer.extractfile("INFO").read().decode()
    assert 'version="0.1.1-1"' in info, "INFO 版本号不符"
    assert 'dsmappname="SYNO.SDS.WsShGo.Application"' in info, "dsmappname 不符"
    ui_cfg = json.load(outer.extractfile("ui/config"))
    cfg = ui_cfg[".url"]["SYNO.SDS.WsShGo.Application"]
    assert cfg["type"] == "url" and cfg["protocol"] == "http" and cfg["port"] == "8088", "ui/config 不符"
    assert "url" not in cfg, "ui/config 不应含 url 字段"
    json.load(outer.extractfile("conf/privilege"))
    json.load(outer.extractfile("conf/resource"))
    status_sh = outer.extractfile("scripts/start-stop-status").read().decode()
    assert "pgrep" not in status_sh, "禁止使用 pgrep"
    with tarfile.open(fileobj=outer.extractfile("package.tgz"), mode="r:gz") as inner:
        inner_names = {n.lstrip("./") for n in inner.getnames()}
        assert "bin/wsshgo" in inner_names, "缺少 bin/wsshgo"
        assert "bin/service-setup.sh" in inner_names, "缺少 bin/service-setup.sh"
print("SPK 格式自检通过")
PY

# 清理中间产物（用完即删）。
rm -rf "$WORK_DIR"
echo "已生成: $OUT_FILE"
