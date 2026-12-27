#!/bin/sh
# WsShGo 套件服务安装与启停（spksrc service-setup.sh 风格）。
# 由 spk/scripts/start-stop-status 与独立 hook 文件 source 调用；
# 群晖无 pgrep/ss，使用 netstat + ps 判活。
set -u

PKG_NAME="WsShGo"
LISTEN_PORT="8088"
PID_FILE="${SYNOPKG_PKGVAR:-/var/packages/${PKG_NAME}/var}/wsshgo.pid"
LOG_FILE="${SYNOPKG_PKGVAR:-/var/packages/${PKG_NAME}/var}/wsshgo.log"
BIN_FILE="${SYNOPKG_PKGDEST:-/var/packages/${PKG_NAME}/target}/bin/wsshgo"
DATA_DIR="${SYNOPKG_PKGVAR:-/var/packages/${PKG_NAME}/var}/data"
TOKEN_SECRET_FILE="${SYNOPKG_PKGVAR:-/var/packages/${PKG_NAME}/var}/token-secret"

SERVICE_COMMAND="${BIN_FILE}"
SVC_BACKGROUND=y
SVC_WRITE_PID=y

is_running() {
  netstat -tln 2>/dev/null | grep -q ":${LISTEN_PORT} "
}

read_pid() {
  [ -f "$PID_FILE" ] && cat "$PID_FILE" 2>/dev/null || echo ""
}

service_start() {
  if is_running; then
    return 0
  fi
  mkdir -p "$DATA_DIR" "$(dirname "$LOG_FILE")"
  # token secret 固定落盘：重启后已保存会话密码与浏览器令牌保持有效。
  if [ ! -s "$TOKEN_SECRET_FILE" ]; then
    head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$TOKEN_SECRET_FILE"
  fi
  TOKEN_SECRET="$(cat "$TOKEN_SECRET_FILE")"
  cd "$(dirname "$BIN_FILE")" || return 1
  WSSHGO_LISTEN=":${LISTEN_PORT}" \
  WSSHGO_DATA_DIR="$DATA_DIR" \
  WSSHGO_TOKEN_SECRET="$TOKEN_SECRET" \
  WSSHGO_PORTAL_AUTO_LOGIN="1" \
    nohup "$BIN_FILE" >> "$LOG_FILE" 2>&1 &
  echo $! > "$PID_FILE"
  attempt=0
  while [ "$attempt" -lt 30 ]; do
    if is_running; then
      return 0
    fi
    sleep 0.5
    attempt=$((attempt + 1))
  done
  echo "WsShGo 启动失败，请查看 $LOG_FILE" >> "$LOG_FILE"
  return 1
}

service_stop() {
  pid="$(read_pid)"
  if [ -n "$pid" ]; then
    kill "$pid" 2>/dev/null || true
    attempt=0
    while [ "$attempt" -lt 20 ] && is_running; do
      sleep 0.5
      attempt=$((attempt + 1))
    done
    if is_running; then
      kill -9 "$pid" 2>/dev/null || true
    fi
    rm -f "$PID_FILE"
  fi
  return 0
}

service_status() {
  if is_running; then
    return 0
  fi
  if [ -f "$PID_FILE" ]; then
    return 1
  fi
  return 3
}

fix_ownership() {
  var_real="$(readlink -f "${SYNOPKG_PKGVAR:-}" 2>/dev/null || true)"
  [ -n "$var_real" ] && [ -d "$var_real" ] && \
    pkg_user="${SYNOPKG_PKGUSER:-${SYNOPKG_PKGNAME:-wsshgo}}"
  chown -R "${pkg_user}:${pkg_user}" "$var_real" 2>/dev/null || true
}

service_postinst() {
  fix_ownership
}

service_postupgrade() {
  fix_ownership
}

service_postuninst() {
  if [ "${wizard_delete_data:-false}" = "true" ]; then
    var_real="$(readlink -f "${SYNOPKG_PKGVAR:-}" 2>/dev/null || true)"
    if [ -n "$var_real" ] && [ -d "$var_real" ]; then
      find "$var_real" -mindepth 1 -delete 2>/dev/null || true
    fi
  fi
}

# 直接执行时按参数分发（兼容 spksrc 框架）。
if [ "$(basename "$0")" = "service-setup.sh" ]; then
  case "${1:-}" in
    start) service_start ;;
    stop) service_stop ;;
    status) service_status ;;
    postinst) service_postinst ;;
    postupgrade) service_postupgrade ;;
    postuninst) service_postuninst ;;
    *) echo "用法: $0 {start|stop|status|postinst|postupgrade|postuninst}" >&2; exit 4 ;;
  esac
fi
