package httpapi

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"github.com/gorilla/websocket"

	"wsshgo/internal/sshsvc"
	"wsshgo/internal/systemstats"
	"wsshgo/internal/trace"
)

// ServeHTTP 分发所有请求。PoC 用标准库路由，不引第三方框架。
func (router *Router) ServeHTTP(responseWriter http.ResponseWriter, request *http.Request) {
	switch {
	case request.URL.Path == "/api/login" && request.Method == http.MethodPost:
		router.handleLogin(responseWriter, request)
	case request.URL.Path == "/api/term" && request.Method == http.MethodPost:
		router.handleCreateTerminal(responseWriter, request)
	case request.URL.Path == "/api/terms" && request.Method == http.MethodGet:
		router.handleListTerminals(responseWriter, request)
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

// handleLogin 校验账号密码并签发令牌。
func (router *Router) handleLogin(responseWriter http.ResponseWriter, request *http.Request) {
	var credentials struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(request.Body).Decode(&credentials); err != nil {
		writeJSON(responseWriter, http.StatusBadRequest, map[string]string{"error": "bad request"})
		return
	}
	token, ok := router.authManager.Login(credentials.Username, credentials.Password)
	if !ok {
		writeJSON(responseWriter, http.StatusUnauthorized, map[string]string{"error": "invalid credentials"})
		return
	}
	writeJSON(responseWriter, http.StatusOK, map[string]string{"token": token})
}

// handleCreateTerminal 建立一条新的 SSH 持久终端，返回 termID 供后续重连复用。
func (router *Router) handleCreateTerminal(responseWriter http.ResponseWriter, request *http.Request) {
	token := tokenFromRequest(request)
	if !router.authManager.Verify(token) {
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
	if !router.authManager.Verify(token) {
		writeJSON(responseWriter, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	writeJSON(responseWriter, http.StatusOK, map[string]interface{}{"terms": router.manager.ListStoredSessions()})
}

// handleTerminalWebsocket 处理终端 WebSocket：先回放历史，再双向转发输入与输出。
func (router *Router) handleTerminalWebsocket(responseWriter http.ResponseWriter, request *http.Request) {
	token := request.URL.Query().Get("token")
	if !router.authManager.Verify(token) {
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
	if !router.authManager.Verify(token) {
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

// handleSystemStats 返回网关本机 CPU/内存/磁盘/负载，供前端状态面板显示。
func (router *Router) handleSystemStats(responseWriter http.ResponseWriter, request *http.Request) {
	token := tokenFromRequest(request)
	if !router.authManager.Verify(token) {
		writeJSON(responseWriter, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	snapshot, err := systemstats.Collect(router.diskPath)
	if err != nil {
		writeJSON(responseWriter, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(responseWriter, http.StatusOK, snapshot)
}

func writeJSON(responseWriter http.ResponseWriter, statusCode int, payload interface{}) {
	responseWriter.Header().Set("Content-Type", "application/json")
	responseWriter.WriteHeader(statusCode)
	_ = json.NewEncoder(responseWriter).Encode(payload)
}
