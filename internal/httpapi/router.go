package httpapi

import (
	"net"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"io/fs"
	"wsshgo/web"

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
	embeddedFS  fs.FS
	store       *sessionstore.Store
	prefsStore  *prefs.Store
	// portalAutoLogin 开启后，文档导航请求按「入口收敛」自动带上当前令牌（见 portal.go）。
	portalAutoLogin bool
	// trustLoopback 开启后，来自本机回环地址的请求免令牌访问（WSSHGO_TRUST_LOOPBACK=1）。
	trustLoopback bool
}

// NewRouter 创建路由，mcpHandler 是 MCP Server 的 HTTP handler（挂在 /mcp）。
// diskPath 是数据目录所在路径，系统状态接口用它查磁盘占用。
// webDir 是前端构建产物目录；由本服务直接托管，前端与 API 同源，无需反向代理。
// store 提供会话元数据（含解密后的密码），供目标机系统信息采集使用。
// prefsStore 提供外观偏好与上传字体/背景资源。
// portalAutoLogin 开启「从群晖套件门户打开时自动携带令牌登录」的入口收敛。
// trustLoopback 开启后本机回环地址的请求免令牌（WSSHGO_TRUST_LOOPBACK=1）。
func NewRouter(manager *terminal.TerminalManager, authManager *auth.Manager, mcpHandler http.Handler, recorder *trace.Recorder, diskPath string, webDir string, store *sessionstore.Store, prefsStore *prefs.Store, portalAutoLogin bool, trustLoopback bool) *Router {
	// 嵌入的前端产物作为默认源；运行时显式设置 WSSHGO_WEB_DIR 时优先用外部目录。
	embeddedDist, err := fs.Sub(web.DistFS, "dist")
	if err != nil {
		panic("embedded web/dist unavailable: " + err.Error())
	}
	return &Router{manager: manager, authManager: authManager, mcpHandler: mcpHandler, recorder: recorder, diskPath: diskPath, webDir: webDir, embeddedFS: embeddedDist, store: store, prefsStore: prefsStore, portalAutoLogin: portalAutoLogin, trustLoopback: trustLoopback}
}

// isLoopbackRemoteAddress 判断请求是否来自本机回环地址。
func isLoopbackRemoteAddress(remoteAddr string) bool {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		host = remoteAddr
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// authorizeRequest 判断请求是否通过鉴权：有效令牌，或开启回环信任且来源是本机。
// 统一入口避免每个 handler 各写一遍 token 校验逻辑。
func (router *Router) authorizeRequest(request *http.Request, token string) bool {
	if router.authManager != nil && router.authManager.Verify(token) {
		return true
	}
	return router.trustLoopback && isLoopbackRemoteAddress(request.RemoteAddr)
}

// serveFrontend 托管前端静态资源并做 SPA 回退。
// 单一服务同源托管是部署简化关键：前端 API 走相对路径，不需要 nginx/CORS 反代。
func (router *Router) serveFrontend(responseWriter http.ResponseWriter, request *http.Request) bool {
	// 套件门户入口收敛（仅 SPK 开启）：文档导航按需 302 补当前令牌，详见 portal.go。
	if router.maybePortalAutoLogin(responseWriter, request) {
		return true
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
	// 外部目录优先；未配置时回落到编译期嵌入的前端产物。
	if router.webDir != "" {
		return router.serveFrontendFromDisk(responseWriter, request)
	}
	return router.serveFrontendFromFS(responseWriter, request, router.embeddedFS)
}

func (router *Router) serveFrontendFromDisk(responseWriter http.ResponseWriter, request *http.Request) bool {
	requestedPath := filepath.Clean(strings.TrimPrefix(request.URL.Path, "/"))
	if requestedPath == ".." || strings.HasPrefix(requestedPath, ".."+string(filepath.Separator)) {
		return false
	}
	filePath := filepath.Join(router.webDir, requestedPath)
	fileInfo, err := os.Stat(filePath)
	if err != nil || fileInfo.IsDir() {
		filePath = filepath.Join(router.webDir, "index.html")
		if _, err := os.Stat(filePath); err != nil {
			return false
		}
		responseWriter.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
	} else if strings.HasSuffix(filePath, ".html") {
		responseWriter.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
	} else {
		responseWriter.Header().Set("Cache-Control", "public, max-age="+strconv.Itoa(staticCacheMaxAgeSeconds)+", immutable")
	}
	http.ServeFile(responseWriter, request, filePath)
	return true
}

func (router *Router) serveFrontendFromFS(responseWriter http.ResponseWriter, request *http.Request, fileSystem fs.FS) bool {
	requestedPath := strings.TrimPrefix(path.Clean("/"+request.URL.Path), "/")
	if requestedPath != "" {
		if fileInfo, err := fs.Stat(fileSystem, requestedPath); err == nil && !fileInfo.IsDir() {
			setFrontendCacheHeader(responseWriter, requestedPath)
			http.FileServer(http.FS(fileSystem)).ServeHTTP(responseWriter, request)
			return true
		}
	}
	if _, err := fs.Stat(fileSystem, "index.html"); err != nil {
		return false
	}
	responseWriter.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
	http.FileServer(http.FS(fileSystem)).ServeHTTP(responseWriter, request)
	return true
}

func setFrontendCacheHeader(responseWriter http.ResponseWriter, requestedPath string) {
	if strings.HasSuffix(requestedPath, ".html") {
		responseWriter.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
		return
	}
	responseWriter.Header().Set("Cache-Control", "public, max-age="+strconv.Itoa(staticCacheMaxAgeSeconds)+", immutable")
}
