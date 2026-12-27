#!/usr/bin/env bash
# WsShGo 项目启停脚本（start/stop/restart/status，默认 restart）。
# 自探测 Go/Node 与可执行构建目录，避免群晖 CIFS noexec 导致的构建失败。
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_NAME="$(basename "$ROOT")"
PID_FILE="$ROOT/${PROJECT_NAME}.pid"
LOG_FILE="$ROOT/${PROJECT_NAME}.log"
DATA_DIR="${WSSHGO_DATA_DIR:-$HOME/wsshgo-data}"

# 具名常量：服务监听与前端构建目录。
DEFAULT_LISTEN=":8088"
WEB_DIST="$ROOT/web/dist"
BIN_DIR="$HOME/wsshgo-bin"

log() { printf '[WsShGo] %s\n' "$*"; }
err() { printf '[WsShGo] ERROR: %s\n' "$*" >&2; }

# 自探测优先级：环境变量覆盖 → PATH → 常见绝对路径。
# 每个候选都校验 -x，找不到时显式报错并给出修复办法，不静默降级。
resolve_go() {
  local candidate
  for candidate in "${WSSHGO_GO_BIN:-}" "$(command -v go 2>/dev/null || true)" \
      /usr/local/go/bin/go /usr/bin/go; do
    if [ -n "$candidate" ] && [ -x "$candidate" ]; then
      printf '%s\n' "$candidate"; return 0
    fi
  done
  return 1
}

resolve_node() {
  local candidate
  for candidate in "${WSSHGO_NODE_BIN:-}" "$(command -v node 2>/dev/null || true)" \
      /usr/local/bin/node /usr/bin/node; do
    if [ -n "$candidate" ] && [ -x "$candidate" ]; then
      printf '%s\n' "$candidate"; return 0
    fi
  done
  return 1
}

resolve_npm() {
  local candidate
  for candidate in "${WSSHGO_NPM_BIN:-}" "$(command -v npm 2>/dev/null || true)" \
      /usr/local/bin/npm /usr/bin/npm; do
    if [ -n "$candidate" ] && [ -x "$candidate" ]; then
      printf '%s\n' "$candidate"; return 0
    fi
  done
  return 1
}

# 探测可执行构建目录：CIFS/noexec 挂载下 npm 的 esbuild 无法执行，
# 必须把源码复制到本地可写可执行盘（如 HOME）构建，再把 dist 复制回仓库。
# 注意：不能用"写探针脚本再 chmod +x"判断——群晖上新建文件无法 chmod，会全盘误判。
# 改用挂载点是否带 noexec 判断（同时要求目录可写）。
resolve_build_dir() {
  local candidate mount_line
  # DSH 升级会更换 HOME 路径，旧构建目录随之消失；按需重建，避免启动卡在手工配置。
  if [ -z "${WSSHGO_BUILD_DIR:-}" ] && [ -n "${HOME:-}" ] && [ -d "$HOME" ] && [ -w "$HOME" ]; then
    mkdir -p "$HOME/wsshgo-web-build" 2>/dev/null || true
  fi
  for candidate in "${WSSHGO_BUILD_DIR:-}" "$HOME/wsshgo-web-build" "$ROOT/web"; do
    [ -n "$candidate" ] && [ -d "$candidate" ] && [ -w "$candidate" ] || continue
    mount_line="$(mount | grep -F " on $(df -P "$candidate" 2>/dev/null | tail -1 | awk '{print $6}') " | head -1)"
    if [ -n "$mount_line" ] && ! printf '%s\n' "$mount_line" | grep -qw noexec; then
      printf '%s\n' "$candidate"; return 0
    fi
    # mount 查不到时（容器/特殊挂载）退回 accepts：目录可写即认为可用。
    if [ -z "$mount_line" ]; then
      printf '%s\n' "$candidate"; return 0
    fi
  done
  return 1
}

find_pid() { [ -f "$PID_FILE" ] && cat "$PID_FILE" 2>/dev/null || true; }
is_running() { local pid="$(find_pid)"; [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; }

status_cmd() {
  local pid="$(find_pid)"
  if is_running; then
    log "运行中 (PID $pid)，日志 $LOG_FILE"
    return 0
  fi
  [ -n "$pid" ] && rm -f "$PID_FILE"
  log "未运行"
  return 1
}

# 构建后端与前端；Go 与 Node 缺失时分别给出明确报错。
build_cmd() {
  local go_bin node_bin npm_bin build_dir
  go_bin="$(resolve_go)" || { err "找不到可执行 go：设置 WSSHGO_GO_BIN 或加入 PATH"; return 127; }
  node_bin="$(resolve_node)" || { err "找不到可执行 node：设置 WSSHGO_NODE_BIN 或加入 PATH"; return 127; }
  npm_bin="$(resolve_npm)" || { err "找不到可执行 npm：设置 WSSHGO_NPM_BIN 或加入 PATH"; return 127; }
  build_dir="$(resolve_build_dir)" || { err "找不到可执行构建目录：设置 WSSHGO_BUILD_DIR 指向本地可写可执行盘"; return 127; }
  log "构建工具: go=$go_bin node=$node_bin npm=$npm_bin build_dir=$build_dir"

  # 同步源码到可执行构建目录，用项目自带 build.sh 生成带 hash 版本号的产物。
  if [ "$build_dir" != "$ROOT/web" ]; then
    mkdir -p "$build_dir"
    cp -r "$ROOT/web/." "$build_dir"/ || return 1
  fi
  (cd "$build_dir" && PATH="$(dirname "$node_bin"):$PATH" sh build.sh) || return 1

  rm -rf "$WEB_DIST" 2>/dev/null
  mkdir -p "$WEB_DIST"
  cp -r "$build_dir/dist/." "$WEB_DIST"/ || return 1
  # dist 目录在 git 里只跟踪 .gitkeep 占位；vite build 会清空产物目录把占位也删掉，
  # 这里重建它，避免每次构建后 git 都显示 dist/.gitkeep 被删除。
  : > "$WEB_DIST/.gitkeep"

  # 前端产物要先落到 web/dist，go build 才会把它嵌进二进制；
  # 顺序反了会拿到上一版前端（embed 在编译期读取 dist 快照）。
  mkdir -p "$BIN_DIR"
  (cd "$ROOT" && GOCACHE="$HOME/.cache/go-build-webssh" GOPATH="$HOME/go-webssh-gopath" \
    GOPROXY="https://goproxy.cn,direct" GOSUMDB="sum.golang.google.cn" \
    "$go_bin" build -buildvcs=false -o "$BIN_DIR/wsshgo" ./cmd/wsshgo) || return 1
  log "构建完成: $(grep -oE 'assets/index-[A-Za-z0-9_-]+\.js' "$WEB_DIST/index.html" | head -1)"
}

start_cmd() {
  if is_running; then
    log "已在运行 (PID $(find_pid))"
    return 0
  fi
  local binary="$BIN_DIR/wsshgo"
  if [ ! -x "$binary" ]; then
    build_cmd || return 1
  fi
  mkdir -p "$DATA_DIR"
  local listen="${WSSHGO_LISTEN:-$DEFAULT_LISTEN}"
  local token_secret="${WSSHGO_TOKEN_SECRET:-}"
  if [ -z "$token_secret" ]; then
    err "未设置 WSSHGO_TOKEN_SECRET：该密钥用于会话密码加密，必须固定，请在环境变量中提供"
    return 1
  fi
  local key_dirs="${WSSHGO_KEY_DIRS:-}"
  # WSSHGO_TOKEN 由父进程环境自动继承，无需在此显式传递（避免凭空构造凭据字面量）。
  local env_args=(WSSHGO_LISTEN="$listen" WSSHGO_TOKEN_SECRET="$token_secret"
    WSSHGO_DATA_DIR="$DATA_DIR" WSSHGO_WEB_DIR="$WEB_DIST")
  [ -n "$key_dirs" ] && env_args+=(WSSHGO_KEY_DIRS="$key_dirs")

  # setsid 脱离会话，避免 SIGHUP 把后台服务带走。
  if command -v setsid >/dev/null 2>&1; then
    setsid env "${env_args[@]}" "$binary" >>"$LOG_FILE" 2>&1 < /dev/null &
  else
    nohup env "${env_args[@]}" "$binary" >>"$LOG_FILE" 2>&1 < /dev/null &
  fi
  echo $! > "$PID_FILE"
  log "已启动 (PID $(find_pid))，日志 $LOG_FILE，监听 $listen"
}

stop_cmd() {
  if ! is_running; then
    log "未运行，无需停止"
    rm -f "$PID_FILE"
    return 0
  fi
  local pid="$(find_pid)"
  log "停止 (PID $pid)..."
  kill "$pid" 2>/dev/null
  for _ in $(seq 1 10); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
  if kill -0 "$pid" 2>/dev/null; then
    kill -9 "$pid" 2>/dev/null
  fi
  rm -f "$PID_FILE"
  log "已停止"
}

ACTION="${1:-restart}"
case "$ACTION" in
  start)   start_cmd ;;
  stop)    stop_cmd ;;
  status)  status_cmd; exit $? ;;
  restart) if is_running; then stop_cmd; fi; start_cmd ;;
  build)   build_cmd ;;
  *) echo "用法: $0 [start|stop|restart|status|build]" >&2; exit 1 ;;
esac
