package httpapi

import (
	"net/http"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"wsshgo/internal/auth"
	"wsshgo/internal/terminal"
	"wsshgo/internal/trace"
)

const (
	// WebSocket 读写缓冲大小。
	websocketBufferBytes = 4096
	// 写超时的界：卡住的客户端不要无限拖住服务端。
	websocketWriteTimeoutSeconds = 10
)

var websocketUpgrader = websocket.Upgrader{
	ReadBufferSize:  websocketBufferBytes,
	WriteBufferSize: websocketBufferBytes,
	CheckOrigin: func(request *http.Request) bool {
		return true
	},
}

// WebsocketSink 把一条 WebSocket 连接包装成终端可写的输出通道。
// 写操作加锁：pump goroutine 与回放逻辑可能先后写同一条连接。
type WebsocketSink struct {
	mu   sync.Mutex
	conn *websocket.Conn
}

// WriteBytes 以二进制帧把终端输出推给浏览器。
func (sink *WebsocketSink) WriteBytes(payload []byte) error {
	sink.mu.Lock()
	defer sink.mu.Unlock()
	_ = sink.conn.SetWriteDeadline(time.Now().Add(time.Duration(websocketWriteTimeoutSeconds) * time.Second))
	return sink.conn.WriteMessage(websocket.BinaryMessage, payload)
}

// Router 组装所有 HTTP 与 WebSocket 路由。
type Router struct {
	manager     *terminal.TerminalManager
	authManager *auth.Manager
	mcpHandler  http.Handler
	recorder    *trace.Recorder
}

// NewRouter 创建路由，mcpHandler 是 MCP Server 的 HTTP handler（挂在 /mcp）。
func NewRouter(manager *terminal.TerminalManager, authManager *auth.Manager, mcpHandler http.Handler, recorder *trace.Recorder) *Router {
	return &Router{manager: manager, authManager: authManager, mcpHandler: mcpHandler, recorder: recorder}
}
