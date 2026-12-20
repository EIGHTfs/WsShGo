# WsShGo

A WebSSH gateway written in Go — browser → SSH → remote host, with persistent gateway-side sessions.

## What it is

WsShGo keeps an SSH session alive on the gateway even after the browser disconnects.
The PTY, its current directory, and running commands live in a long-running goroutine;
a bounded scrollback buffer replays the full output when you reconnect with the same `term_id`.
No tmux or any agent is installed on the target machine — persistence is entirely gateway-side.

**Not a local-shell WebSocket broadcaster.** It speaks the SSH protocol to remote hosts;
it is not a "share my local shell over WebSocket" tool.

## Current status

Early PoC. Backend only (no frontend UI yet).

## Build

```bash
go build -o wsshgo ./cmd/wsshgo
```

## Run

```bash
WSSHGO_LISTEN=":8088" \
WSSHGO_ADMIN_PASS="your-password" \
WSSHGO_KEY_DIRS="/path/to/.ssh" \
./wsshgo
```

## API

| Endpoint | Purpose |
|---|---|
| `POST /api/login` | Get a bearer token (`username`, `password`) |
| `POST /api/term` | Create a persistent terminal (`term_id`, `session`, `columns`, `rows`) |
| `GET /api/term/ws?token=&term_id=` | Attach: replays history, then bidirectional bytes |
| `GET /api/health` | Health check |

The WebSocket API is scriptable, so an AI agent can drive the same terminal a human sees.

## Configuration

All via environment variables (no hardcoded paths):

| Variable | Default | Meaning |
|---|---|---|
| `WSSHGO_LISTEN` | `:8088` | Listen address |
| `WSSHGO_ADMIN_PASS` | `wsshgo-poc` | Admin password (change it!) |
| `WSSHGO_ADMIN_USER` | `admin` | Admin username |
| `WSSHGO_KEY_DIRS` | empty | Colon-separated dirs to search for SSH private keys |
| `WSSHGO_TOKEN_SECRET` | random | Token signing secret (restart invalidates tokens) |
