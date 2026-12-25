package httpapi

import (
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"wsshgo/internal/auth"
	"wsshgo/internal/prefs"
	"wsshgo/internal/sessionstore"
	"wsshgo/internal/terminal"
	"wsshgo/internal/trace"
)

// 静态资源的缓存策略：带 hash 的文件名可长缓存，HTML 入口必须禁缓存。
const staticCacheMaxAgeSeconds = 31536000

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
	diskPath    string
	webDir      string
	store       *sessionstore.Store
	prefsStore  *prefs.Store
}

// NewRouter 创建路由，mcpHandler 是 MCP Server 的 HTTP handler（挂在 /mcp）。
// diskPath 是数据目录所在路径，系统状态接口用它查磁盘占用。
// webDir 是前端构建产物目录；由本服务直接托管，前端与 API 同源，无需反向代理。
// store 提供会话元数据（含解密后的密码），供目标机系统信息采集使用。
// prefsStore 提供外观偏好与上传字体/背景资源。
func NewRouter(manager *terminal.TerminalManager, authManager *auth.Manager, mcpHandler http.Handler, recorder *trace.Recorder, diskPath string, webDir string, store *sessionstore.Store, prefsStore *prefs.Store) *Router {
	return &Router{manager: manager, authManager: authManager, mcpHandler: mcpHandler, recorder: recorder, diskPath: diskPath, webDir: webDir, store: store, prefsStore: prefsStore}
}

// serveFrontend 托管前端静态资源并做 SPA 回退。
// 单一服务同源托管是部署简化关键：前端 API 走相对路径，不需要 nginx/CORS 反代。
func (router *Router) serveFrontend(responseWriter http.ResponseWriter, request *http.Request) bool {
	if router.webDir == "" {
		return false
	}
	// 上传的字体与背景图直接从数据目录提供，与前端产物同源，不需要额外静态服务。
	if router.prefsStore != nil {
		if strings.HasPrefix(request.URL.Path, "/assets/fonts/") {
			fileName := filepath.Base(request.URL.Path)
			http.ServeFile(responseWriter, request, filepath.Join(router.prefsStore.FontsDir(), fileName))
			return true
		}
		if strings.HasPrefix(request.URL.Path, "/assets/backgrounds/") {
			fileName := filepath.Base(request.URL.Path)
			http.ServeFile(responseWriter, request, filepath.Join(router.prefsStore.BackgroundsDir(), fileName))
			return true
		}
	}
	// 清理路径并校验越界：只服务 webDir 下的文件。
	// 根路径清理后为 "."，属于合法请求，交给后面的 index.html 回退处理。
	requestedPath := filepath.Clean(strings.TrimPrefix(request.URL.Path, "/"))
	if requestedPath == ".." || strings.HasPrefix(requestedPath, ".."+string(filepath.Separator)) {
		return false
	}
	filePath := filepath.Join(router.webDir, requestedPath)
	fileInfo, err := os.Stat(filePath)
	if err != nil || fileInfo.IsDir() {
		// 非文件路径回退到 index.html（SPA 客户端路由）。
		filePath = filepath.Join(router.webDir, "index.html")
		if _, err := os.Stat(filePath); err != nil {
			return false
		}
		responseWriter.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
	} else if strings.HasSuffix(filePath, ".html") {
		responseWriter.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
	} else {
		// Vite 产物文件名带内容 hash，可长缓存；版本变更即新文件名。
		responseWriter.Header().Set("Cache-Control", "public, max-age="+strconv.Itoa(staticCacheMaxAgeSeconds)+", immutable")
	}
	http.ServeFile(responseWriter, request, filePath)
	return true
}
