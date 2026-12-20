package main

import (
	"log"
	"net/http"

	"wsshgo/internal/auth"
	"wsshgo/internal/config"
	"wsshgo/internal/httpapi"
	"wsshgo/internal/terminal"
)

func main() {
	appConfig := config.Load()
	authManager := auth.NewManager(appConfig)
	terminalManager := terminal.NewTerminalManager(
		config.TermIdleGraceSeconds,
		config.ScrollbackCapBytes,
	)
	router := httpapi.NewRouter(terminalManager, authManager)

	log.Printf("WsShGo PoC listening on %s", appConfig.ListenAddr)
	if err := http.ListenAndServe(appConfig.ListenAddr, router); err != nil {
		log.Fatal(err)
	}
}
