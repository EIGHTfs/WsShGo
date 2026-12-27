// Package web 承载前端构建产物的嵌入文件系统，让 Go 单二进制自带 Web UI。
// CI 在 go build 前先跑 web/build.sh 生成 dist，本地开发时 dist 可为空占位。
package web

import "embed"

// DistFS 是 Vite 构建产物（dist/）的只读嵌入文件系统。
// 发布版二进制无需外部 WSSHGO_WEB_DIR 即可提供前端页面；运行时仍可用该变量覆盖。
//
//go:embed all:dist
var DistFS embed.FS
