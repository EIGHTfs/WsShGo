package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/gorilla/websocket"

	"wsshgo/internal/files"
	"wsshgo/internal/sshsvc"
	"wsshgo/internal/systemstats"
	"wsshgo/internal/trace"
)

// ServeHTTP 分发所有请求。PoC 用标准库路由，不引第三方框架。
func (router *Router) ServeHTTP(responseWriter http.ResponseWriter, request *http.Request) {
	switch {
	case request.URL.Path == "/api/auth/verify" && request.Method == http.MethodGet:
		router.handleVerifyToken(responseWriter, request)
	case request.URL.Path == "/api/auth/rotate" && request.Method == http.MethodPost:
		router.handleRotateToken(responseWriter, request)
	case request.URL.Path == "/api/term" && request.Method == http.MethodPost:
		router.handleCreateTerminal(responseWriter, request)
	case request.URL.Path == "/api/terms" && request.Method == http.MethodGet:
		router.handleListTerminals(responseWriter, request)
	case request.URL.Path == "/api/files" && request.Method == http.MethodGet:
		router.handleListFiles(responseWriter, request)
	case request.URL.Path == "/api/files" && request.Method == http.MethodDelete:
		router.handleDeleteFile(responseWriter, request)
	case request.URL.Path == "/api/files/content" && request.Method == http.MethodGet:
		router.handleReadFileContent(responseWriter, request)
	case request.URL.Path == "/api/files/content" && request.Method == http.MethodPut:
		router.handleWriteFileContent(responseWriter, request)
	case request.URL.Path == "/api/files/chmod" && request.Method == http.MethodPost:
		router.handleChmod(responseWriter, request)
	case request.URL.Path == "/api/files/upload" && request.Method == http.MethodPost:
		router.handleUploadFile(responseWriter, request)
	case request.URL.Path == "/api/files/upload-archive" && request.Method == http.MethodPost:
		router.handleUploadArchive(responseWriter, request)
	case request.URL.Path == "/api/files/download" && request.Method == http.MethodGet:
		router.handleDownloadFile(responseWriter, request)
	case request.URL.Path == "/api/files/mkdir" && request.Method == http.MethodPost:
		router.handleMkdir(responseWriter, request)
	case request.URL.Path == "/api/files/touch" && request.Method == http.MethodPost:
		router.handleTouch(responseWriter, request)
	case request.URL.Path == "/api/files/rename" && request.Method == http.MethodPost:
		router.handleRename(responseWriter, request)
	case request.URL.Path == "/api/prefs" && request.Method == http.MethodGet:
		router.handleGetPrefs(responseWriter, request)
	case request.URL.Path == "/api/prefs" && request.Method == http.MethodPut:
		router.handlePutPrefs(responseWriter, request)
	case request.URL.Path == "/api/upload/font" && request.Method == http.MethodPost:
		router.handleUploadFont(responseWriter, request)
	case request.URL.Path == "/api/upload/background" && request.Method == http.MethodPost:
		router.handleUploadBackground(responseWriter, request)
	case request.URL.Path == "/api/term/ws" && request.Method == http.MethodGet:
		router.handleTerminalWebsocket(responseWriter, request)
	case request.URL.Path == "/api/health":
		writeJSON(responseWriter, http.StatusOK, map[string]string{"status": "ok"})
	case request.URL.Path == "/api/traces" && request.Method == http.MethodGet:
		router.handleQueryTraces(responseWriter, request)
	case request.URL.Path == "/api/system/stats" && request.Method == http.MethodGet:
		router.handleSystemStats(responseWriter, request)
	case request.URL.Path == "/mcp" && router.mcpHandler != nil:
		// MCP 端点与 API/WS 共享同一进程、同一套 TerminalManager——
		// AI 通过 MCP 发的命令和人通过浏览器发的命令落在同一条 PTY 上。
		router.mcpHandler.ServeHTTP(responseWriter, request)
	default:
		// 非 API 请求交给前端静态托管；前端与 API 同源，无需反向代理。
		if !router.serveFrontend(responseWriter, request) {
			http.NotFound(responseWriter, request)
		}
	}
}

// handleVerifyToken 校验当前令牌是否有效（前端登录页用）。
func (router *Router) handleVerifyToken(responseWriter http.ResponseWriter, request *http.Request) {
	if !router.authorizeRequest(request, tokenFromRequest(request)) {
		writeJSON(responseWriter, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	writeJSON(responseWriter, http.StatusOK, map[string]string{"status": "ok"})
}

// handleRotateToken 生成新令牌替换旧令牌；必须持有当前有效令牌才能调用。
// 新令牌落盘，旧令牌立即失效；调用方拿到新令牌后需替换本地保存的令牌。
func (router *Router) handleRotateToken(responseWriter http.ResponseWriter, request *http.Request) {
	if !router.authorizeRequest(request, tokenFromRequest(request)) {
		writeJSON(responseWriter, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	newToken, err := router.authManager.Rotate()
	if err != nil {
		writeJSON(responseWriter, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(responseWriter, http.StatusOK, map[string]string{"token": newToken})
}

// handleCreateTerminal 建立一条新的 SSH 持久终端，返回 termID 供后续重连复用。
func (router *Router) handleCreateTerminal(responseWriter http.ResponseWriter, request *http.Request) {
	token := tokenFromRequest(request)
	if !router.authorizeRequest(request, token) {
		writeJSON(responseWriter, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	var createRequest struct {
		TermID  string             `json:"term_id"`
		Session sshsvc.SessionSpec `json:"session"`
		Columns int                `json:"columns"`
		Rows    int                `json:"rows"`
	}
	if err := json.NewDecoder(request.Body).Decode(&createRequest); err != nil {
		writeJSON(responseWriter, http.StatusBadRequest, map[string]string{"error": "bad request"})
		return
	}
	if createRequest.TermID == "" {
		writeJSON(responseWriter, http.StatusBadRequest, map[string]string{"error": "term_id required"})
		return
	}
	if createRequest.Columns == 0 {
		createRequest.Columns = 120
	}
	if createRequest.Rows == 0 {
		createRequest.Rows = 32
	}
	_, err := router.manager.Create(createRequest.TermID, createRequest.Session, createRequest.Columns, createRequest.Rows)
	if err != nil {
		writeJSON(responseWriter, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(responseWriter, http.StatusOK, map[string]string{"term_id": createRequest.TermID, "status": "created"})
}

// handleListTerminals 返回服务端持久化的会话列表，所有浏览器共享。
func (router *Router) handleListTerminals(responseWriter http.ResponseWriter, request *http.Request) {
	token := tokenFromRequest(request)
	if !router.authorizeRequest(request, token) {
		writeJSON(responseWriter, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	writeJSON(responseWriter, http.StatusOK, map[string]interface{}{"terms": router.manager.ListStoredSessions()})
}

// handleTerminalWebsocket 处理终端 WebSocket：先回放历史，再双向转发输入与输出。
func (router *Router) handleTerminalWebsocket(responseWriter http.ResponseWriter, request *http.Request) {
	token := request.URL.Query().Get("token")
	if !router.authorizeRequest(request, token) {
		http.Error(responseWriter, "unauthorized", http.StatusUnauthorized)
		return
	}
	termID := request.URL.Query().Get("term_id")
	if termID == "" {
		http.Error(responseWriter, "term_id required", http.StatusBadRequest)
		return
	}
	connection, err := websocketUpgrader.Upgrade(responseWriter, request, nil)
	if err != nil {
		return
	}
	sink := &WebsocketSink{conn: connection}
	defer connection.Close()

	history, err := router.manager.Attach(termID, sink)
	if err != nil {
		_ = connection.WriteJSON(map[string]string{"error": err.Error()})
		return
	}
	defer router.manager.Detach(termID)

	// 连上第一件事：把缓冲里的历史输出整块回放给浏览器。
	if len(history) > 0 {
		if err := sink.WriteBytes(history); err != nil {
			return
		}
	}

	for {
		messageType, payload, readErr := connection.ReadMessage()
		if readErr != nil {
			return
		}
		if messageType == websocket.BinaryMessage {
			// 二进制帧 = 用户输入，直接写进 SSH shell。
			if err := router.manager.WriteInput(termID, payload); err != nil {
				_ = connection.WriteJSON(map[string]string{"error": err.Error()})
				return
			}
		}
	}
}

// tokenFromRequest 从 Authorization 头或查询参数里取令牌。
func tokenFromRequest(request *http.Request) string {
	authorization := request.Header.Get("Authorization")
	if strings.HasPrefix(authorization, "Bearer ") {
		return strings.TrimPrefix(authorization, "Bearer ")
	}
	return request.URL.Query().Get("token")
}

// handleQueryTraces 按 term_id/actor/since 筛选轨迹，供人与 AI 查询操作历史。
func (router *Router) handleQueryTraces(responseWriter http.ResponseWriter, request *http.Request) {
	token := tokenFromRequest(request)
	if !router.authorizeRequest(request, token) {
		writeJSON(responseWriter, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	if router.recorder == nil {
		writeJSON(responseWriter, http.StatusOK, map[string]interface{}{"traces": []interface{}{}})
		return
	}
	query := request.URL.Query()
	limitValue := query.Get("limit")
	limit := 0
	if limitValue != "" {
		if parsed, err := strconv.Atoi(limitValue); err == nil && parsed > 0 {
			limit = parsed
		}
	}
	filter := trace.QueryFilter{
		TermID: query.Get("term_id"),
		Actor:  query.Get("actor"),
		Since:  query.Get("since"),
		Limit:  limit,
	}
	records, err := router.recorder.Query(filter)
	if err != nil {
		writeJSON(responseWriter, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(responseWriter, http.StatusOK, map[string]interface{}{"traces": records})
}

// handleSystemStats 返回系统信息：不传 term_id 时是网关本机，传了则采集目标主机。
// 前端初始页与连接后都用这一个端点，靠 term_id 分流，保持"前端纯消费"。
func (router *Router) handleSystemStats(responseWriter http.ResponseWriter, request *http.Request) {
	token := tokenFromRequest(request)
	if !router.authorizeRequest(request, token) {
		writeJSON(responseWriter, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}

	termID := request.URL.Query().Get("term_id")
	var snapshot systemstats.Snapshot
	var err error
	if termID == "" {
		// 无 term_id：网关本机（读本地 /proc），用于初始页空状态。
		snapshot, err = systemstats.Collect(router.diskPath)
	} else {
		// 有 term_id：从会话存储取主机与凭据，新建 SSH 连接采集目标机。
		// 绝不复用持久 PTY 的 client——长会话的 exec channel 会失效。
		snapshot, err = router.collectRemoteStats(termID)
	}
	if err != nil {
		writeJSON(responseWriter, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(responseWriter, http.StatusOK, snapshot)
}

// findSessionSpec 按 term_id 找到会话并构造 SSH 配置；找不到返回错误。
// 系统信息采集与文件浏览都从这里取凭据，避免两处各写一遍查找逻辑。
func (router *Router) findSessionSpec(termID string) (sshsvc.SessionSpec, error) {
	if router.store == nil {
		return sshsvc.SessionSpec{}, fmt.Errorf("session store not configured")
	}
	for _, session := range router.store.List() {
		if session.TermID != termID {
			continue
		}
		return sshsvc.SessionSpec{
			Host: session.Host, Port: session.Port, Username: session.Username,
			Password: session.Password, PrivateKeyPath: session.PrivateKeyPath, Term: session.Term,
		}, nil
	}
	return sshsvc.SessionSpec{}, fmt.Errorf("session %s not found", termID)
}

// collectRemoteStats 按 term_id 找到会话并采集目标机系统信息。
func (router *Router) collectRemoteStats(termID string) (systemstats.Snapshot, error) {
	spec, err := router.findSessionSpec(termID)
	if err != nil {
		return systemstats.Snapshot{}, err
	}
	return systemstats.CollectRemote(spec)
}

// handleListFiles 列出目标主机上某个目录的内容（只读浏览）。
// term_id 必填——文件管理只对已连接的主机有意义；path 缺省为根目录。
func (router *Router) handleListFiles(responseWriter http.ResponseWriter, request *http.Request) {
	token := tokenFromRequest(request)
	if !router.authorizeRequest(request, token) {
		writeJSON(responseWriter, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	termID := request.URL.Query().Get("term_id")
	if termID == "" {
		writeJSON(responseWriter, http.StatusBadRequest, map[string]string{"error": "term_id required"})
		return
	}
	spec, err := router.findSessionSpec(termID)
	if err != nil {
		writeJSON(responseWriter, http.StatusNotFound, map[string]string{"error": err.Error()})
		return
	}
	listing, err := files.List(spec, request.URL.Query().Get("path"))
	if err != nil {
		writeJSON(responseWriter, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(responseWriter, http.StatusOK, listing)
}

func writeJSON(responseWriter http.ResponseWriter, statusCode int, payload interface{}) {
	responseWriter.Header().Set("Content-Type", "application/json")
	responseWriter.WriteHeader(statusCode)
	_ = json.NewEncoder(responseWriter).Encode(payload)
}
