#!/bin/sh
# WsShGo SPK 依赖声明：元数据与打包期工具探测。
# 运行时零外部依赖（Go 单二进制已 embed 前端）；打包期仅需 tar/gzip/curl/python3。
# 元数据默认值可被 WSSHGO_SPK_* 环境变量覆盖（CI 按 tag 注入，避免写死单一版本）。
set -eu

SPK_NAME="WsShGo"
SPK_DISPLAY_NAME="WsShGo"
SPK_VERSION="${WSSHGO_SPK_VERSION:-0.1.2-1}"
SPK_ARCH="${WSSHGO_SPK_ARCH:-x86_64}"
SPK_PORT="${WSSHGO_SPK_PORT:-8088}"
SPK_DSM_APP="${WSSHGO_SPK_DSM_APP:-SYNO.SDS.WsShGo.Application}"

# 运行时依赖：无（静态 Go 二进制）。
RUNTIME_DEPS=""

# 打包期依赖：探测 PATH，缺失时显式报错给修复建议。
check_build_deps() {
  missing=""
  for tool in tar gzip curl python3; do
    if ! command -v "$tool" >/dev/null 2>&1; then
      missing="${missing} ${tool}"
    fi
  done
  if [ -n "$missing" ]; then
    echo "缺少打包工具:${missing}，请安装后重试" >&2
    return 1
  fi
  return 0
}

if [ "${1:-}" = "check" ]; then
  check_build_deps
  echo "SPK 元数据: ${SPK_NAME} ${SPK_VERSION} (${SPK_ARCH}) 端口 ${SPK_PORT}"
  echo "运行时依赖: 无（静态二进制）"
fi
