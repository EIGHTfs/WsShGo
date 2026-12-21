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
	"wsshgo/internal/terminal"
	"wsshgo/internal/trace"
)

func main() {
	appConfig := config.Load()
	authManager := auth.NewManager(appConfig)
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

	// 危险命令拦截：规则从文件加载，规则文件不存在时不拦截。
	commandGuard, err := guard.LoadRules(filepath.Join(traceDir, config.GuardRulesFileName))
	if err != nil {
		log.Fatalf("load guard rules: %v", err)
	}
	terminalManager.SetGuard(commandGuard)
	log.Printf("guard rules loaded: %d", commandGuard.RuleCount())

	// MCP Server 与 HTTP/WS 共享同一个 TerminalManager：AI 和人操作同一条 PTY。
	mcpHandler := mcpserver.NewHandler(terminalManager, traceRecorder)
	router := httpapi.NewRouter(terminalManager, authManager, mcpHandler, traceRecorder)

	log.Printf("WsShGo PoC listening on %s (MCP at /mcp, trace at /api/traces)", appConfig.ListenAddr)
	if err := http.ListenAndServe(appConfig.ListenAddr, router); err != nil {
		log.Fatal(err)
	}
}
