#!/bin/bash
# WsShGo SPK 一键打包（群晖套件格式，参照 spksrc 约定）。
# 用法: bash tools/build-spk.sh [--version <SPK版本>] [--arch x86_64|arm64] \
#                              [--tag v<上游版本>] [--bin /path/to/wsshgo] [--out /path/to/out.spk]
# 版本号与架构默认来自 deps.sh（可被 WSSHGO_SPK_* 环境变量覆盖）；
# 未指定 --bin 时从 GitHub Release <tag> 下载对应架构的静态二进制，<tag> 默认由 --version 推导。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SPK_TEMPLATE="$SCRIPT_DIR/spk"

# 先加载 deps.sh 取得默认元数据（版本/架构/端口/DSM app id）。
. "$SCRIPT_DIR/deps.sh"
VERSION="$SPK_VERSION"
ARCH="$SPK_ARCH"
PORT="$SPK_PORT"
DSM_APP="$SPK_DSM_APP"
BINARY="${WSSHGO_BIN:-}"
OUT_FILE=""
RELEASE_TAG=""
GITHUB_REPO="EIGHTfs/WsShGo"

while [ $# -gt 0 ]; do
  case "$1" in
    --version) VERSION="$2"; shift 2 ;;
    --arch) ARCH="$2"; shift 2 ;;
    --tag) RELEASE_TAG="$2"; shift 2 ;;
    --bin) BINARY="$2"; shift 2 ;;
    --out) OUT_FILE="$2"; shift 2 ;;
    *) echo "未知参数: $1" >&2; exit 1 ;;
  esac
done

case "$ARCH" in
  x86_64) GOARCH="amd64" ;;
  arm64) GOARCH="arm64" ;;
  *) echo "不支持的架构: $ARCH（仅 x86_64 / arm64）" >&2; exit 1 ;;
esac
# INFO version 约定 <上游版本>-<build>，上游 tag 去掉 build 段即可推导。
[ -n "$RELEASE_TAG" ] || RELEASE_TAG="v${VERSION%%-*}"
RELEASE_ASSET="wsshgo-linux-${GOARCH}.tar.gz"

check_build_deps

WORK_DIR="$PROJECT_ROOT/.spk-build"
PKG_SRC="$WORK_DIR/package-src"
SPK_NAME="WsShGo-${ARCH}-${VERSION}"
[ -n "$OUT_FILE" ] || OUT_FILE="$PROJECT_ROOT/${SPK_NAME}.spk"
# 相对路径在子 shell cd 到 ASSEMBLE 后会写错位置，统一转成绝对路径。
case "$OUT_FILE" in
  /*) ;;
  *) OUT_FILE="$(cd "$(dirname "$OUT_FILE")" && pwd)/$(basename "$OUT_FILE")" ;;
esac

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

# INFO checksum 写 package.tgz 的 md5；version/arch/port/dsmappname 按本次构建参数注入。
CHECKSUM="$(md5sum "$ASSEMBLE/package.tgz" | awk '{print $1}')"
python3 - "$ASSEMBLE/INFO" "$CHECKSUM" "$VERSION" "$ARCH" "$PORT" "$DSM_APP" "$ASSEMBLE/ui/config" <<'PY'
import sys
path, checksum, version, arch, port, dsm_app = sys.argv[1:7]
replacements = {
    "checksum=": 'checksum="%s"' % checksum,
    "version=": 'version="%s"' % version,
    "arch=": 'arch="%s"' % arch,
    "dsmappname=": 'dsmappname="%s"' % dsm_app,
}
import os
lines = open(path, encoding="utf-8").read().splitlines()
out = []
for line in lines:
    matched = next((value for key, value in replacements.items() if line.startswith(key)), None)
    out.append(matched if matched is not None else line)
# 源文件在只读挂载上可能是 555；先写临时文件再原子替换，避免直接覆盖被拒绝。
tmp_path = path + ".tmp"
with open(tmp_path, "w", encoding="utf-8") as handle:
    handle.write("\n".join(out) + "\n")
os.replace(tmp_path, path)

# ui/config 键名必须与 INFO dsmappname 逐字一致；端口按构建参数注入。
import json
config_path = sys.argv[7]
with open(config_path, encoding="utf-8") as handle:
    config = json.load(handle)
entry = config[".url"].pop(next(iter(config[".url"])))
entry["port"] = port
config[".url"][dsm_app] = entry
config_tmp_path = config_path + ".tmp"
with open(config_tmp_path, "w", encoding="utf-8") as handle:
    json.dump(config, handle, ensure_ascii=False, indent=4)
    handle.write("\n")
os.replace(config_tmp_path, config_path)
PY

# 4. 外层未压缩 tar，文件列表不带 ./ 前缀。
( cd "$ASSEMBLE" && tar cf "$OUT_FILE" --mode=0755 \
    INFO PACKAGE_ICON.PNG PACKAGE_ICON_256.PNG conf scripts ui WIZARD_UIFILES package.tgz )

# 5. 格式自检（全部按本次构建参数动态校验）。
python3 - "$OUT_FILE" "$VERSION" "$ARCH" "$PORT" "$DSM_APP" <<'PY'
import json, sys, tarfile
path, version, arch, port, dsm_app = sys.argv[1:6]
with tarfile.open(path, "r:") as outer:
    names = outer.getnames()
    assert all(not n.startswith("./") for n in names), "外层含 ./ 前缀"
    for required in ("INFO", "PACKAGE_ICON.PNG", "PACKAGE_ICON_256.PNG",
                     "conf/privilege", "conf/resource", "scripts/start-stop-status",
                     "ui/config", "package.tgz"):
        assert required in names, f"缺少 {required}"
    info = outer.extractfile("INFO").read().decode()
    assert 'version="%s"' % version in info, f"INFO 版本号不符（期望 {version}）"
    assert 'arch="%s"' % arch in info, f"INFO 架构不符（期望 {arch}）"
    assert 'dsmappname="%s"' % dsm_app in info, "dsmappname 不符"
    ui_cfg = json.load(outer.extractfile("ui/config"))
    assert list(ui_cfg[".url"]) == [dsm_app], "ui/config 键名与 dsmappname 不一致"
    cfg = ui_cfg[".url"][dsm_app]
    assert cfg["type"] == "url" and cfg["protocol"] == "http", "ui/config 类型不符"
    assert cfg["port"] == port, f"ui/config 端口不符（期望 {port}）"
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
