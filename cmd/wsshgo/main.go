package main

import (
	"log"
	"net/http"

	"wsshgo/internal/auth"
	"wsshgo/internal/config"
	"wsshgo/internal/httpapi"
	"wsshgo/internal/mcpserver"
	"wsshgo/internal/terminal"
)

func main() {
	appConfig := config.Load()
	authManager := auth.NewManager(appConfig)
	terminalManager := terminal.NewTerminalManager(
		config.TermIdleGraceSeconds,
		config.ScrollbackCapBytes,
	)
	// MCP Server 与 HTTP/WS 共享同一个 TerminalManager：AI 和人操作同一条 PTY。
	mcpHandler := mcpserver.NewHandler(terminalManager)
	router := httpapi.NewRouter(terminalManager, authManager, mcpHandler)

	log.Printf("WsShGo PoC listening on %s (MCP at /mcp)", appConfig.ListenAddr)
	if err := http.ListenAndServe(appConfig.ListenAddr, router); err != nil {
		log.Fatal(err)
	}
}
