package main

import (
	"log"
	"net/http"
	"path/filepath"

	"wsshgo/internal/auth"
	"wsshgo/internal/config"
	"wsshgo/internal/guard"
	"wsshgo/internal/httpapi"
	"wsshgo/internal/mcpserver"
	"wsshgo/internal/prefs"
	"wsshgo/internal/sessionstore"
	"wsshgo/internal/sshsvc"
	"wsshgo/internal/terminal"
	"wsshgo/internal/trace"
)

func main() {
	appConfig := config.Load()
	authManager, err := auth.NewManager(appConfig.DataDir, appConfig.Token)
	if err != nil {
		log.Fatalf("init auth: %v", err)
	}
	// 令牌是单用户唯一凭据；首次启动生成时打印一次供部署方取用。
	log.Printf("access token: %s", authManager.Token())
	terminalManager := terminal.NewTerminalManager(
		config.TermIdleGraceSeconds,
		config.ScrollbackCapBytes,
	)
	// 轨迹录制器与会话管理器共享同一进程；目录落在本地数据根，避免 CIFS 文件锁问题。
	traceDir := filepath.Join(appConfig.DataDir, config.TraceSubdirectory)
	traceRecorder, err := trace.NewRecorder(traceDir)
	if err != nil {
		log.Fatalf("init trace recorder: %v", err)
	}
	terminalManager.SetRecorder(traceRecorder)

	// 会话元数据持久化：所有浏览器共享同一份会话列表，不再依赖各自 localStorage。
	sessionStore, err := sessionstore.NewStore(appConfig.DataDir, appConfig.TokenSecret)
	if err != nil {
		log.Fatalf("init session store: %v", err)
	}
	terminalManager.SetStore(sessionStore)

	// 服务重启后恢复持久会话：按落盘的元数据重建 SSH PTY。
	// 所有会话都能自动恢复：密码已由 store 加密落盘并在 List() 时解密到内存字段。
	restored := 0
	for _, saved := range sessionStore.List() {
		spec := sshsvc.SessionSpec{
			Host: saved.Host, Port: saved.Port, Username: saved.Username,
			PrivateKeyPath: saved.PrivateKeyPath, Password: saved.Password, Term: saved.Term,
		}
		if spec.Port == 0 {
			spec.Port = 22
		}
		if spec.Term == "" {
			spec.Term = "xterm-256color"
		}
		columns, rows := 120, 32
		if _, err := terminalManager.Create(saved.TermID, spec, columns, rows); err != nil {
			log.Printf("restore session %s failed: %v", saved.TermID, err)
			continue
		}
		restored++
	}
	log.Printf("restored %d sessions from store", restored)

	// 危险命令拦截：规则从文件加载，规则文件不存在时不拦截。
	commandGuard, err := guard.LoadRules(filepath.Join(traceDir, config.GuardRulesFileName))
	if err != nil {
		log.Fatalf("load guard rules: %v", err)
	}
	terminalManager.SetGuard(commandGuard)
	log.Printf("guard rules loaded: %d", commandGuard.RuleCount())

	// MCP Server 与 HTTP/WS 共享同一个 TerminalManager：AI 和人操作同一条 PTY。
	mcpHandler := mcpserver.NewHandler(terminalManager, traceRecorder, sessionStore)
	prefsStore, err := prefs.NewStore(appConfig.DataDir)
	if err != nil {
		log.Fatalf("init prefs store: %v", err)
	}
	router := httpapi.NewRouter(terminalManager, authManager, mcpHandler, traceRecorder, appConfig.DataDir, appConfig.WebDir, sessionStore, prefsStore, appConfig.PortalAutoLogin)

	log.Printf("WsShGo PoC listening on %s (MCP at /mcp, trace at /api/traces)", appConfig.ListenAddr)
	if err := http.ListenAndServe(appConfig.ListenAddr, router); err != nil {
		log.Fatal(err)
	}
}
