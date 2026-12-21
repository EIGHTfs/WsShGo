package mcpserver

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/mark3labs/mcp-go/mcp"
	"github.com/mark3labs/mcp-go/server"

	"wsshgo/internal/sshsvc"
	"wsshgo/internal/terminal"
	"wsshgo/internal/trace"
)

// traceQueryDefaultLimit 限制 MCP 轨迹查询返回条数：避免长会话把工具结果撑爆。
const traceQueryDefaultLimit = 50

// NewHandler 创建 MCP Server 并返回一个可直接挂到 HTTP router 的 handler。
// 工具底层直接调用 TerminalManager，与浏览器 WebSocket 共享同一套会话状态——
// 这正是"AI 和人看同一块终端"的关键：两边操作的是同一个 termID 的同一条 PTY。
func NewHandler(manager *terminal.TerminalManager, recorder *trace.Recorder) *server.StreamableHTTPServer {
	mcpServer := server.NewMCPServer(
		"wsshgo",
		"0.1.0",
		server.WithToolCapabilities(true),
	)

	// 建会话：AI 指定目标机与 termID，拿到一个持久 PTY。
	mcpServer.AddTool(
		mcp.NewTool("wssh_create_session",
			mcp.WithDescription("Create a persistent SSH terminal on the gateway. Returns term_id for later operations."),
			mcp.WithString("term_id", mcp.Description("Caller-chosen terminal id; reuse it to reattach."), mcp.Required()),
			mcp.WithString("host", mcp.Description("Target SSH host."), mcp.Required()),
			mcp.WithString("username", mcp.Description("SSH username."), mcp.Required()),
			mcp.WithNumber("port", mcp.Description("SSH port, default 22."), mcp.DefaultNumber(22)),
			mcp.WithString("private_key_path", mcp.Description("Optional path to a private key.")),
		),
		func(ctx context.Context, request mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			arguments := request.GetArguments()
			termID := stringArgument(arguments, "term_id")
			host := stringArgument(arguments, "host")
			username := stringArgument(arguments, "username")
			if termID == "" || host == "" || username == "" {
				return mcp.NewToolResultError("term_id, host and username are required"), nil
			}
			sessionSpec := sshsvc.SessionSpec{
				Host:           host,
				Port:           intArgument(arguments, "port", 22),
				Username:       username,
				PrivateKeyPath: stringArgument(arguments, "private_key_path"),
			}
			_, err := manager.Create(termID, sessionSpec, 120, 32)
			if err != nil {
				return mcp.NewToolResultError("create session failed: " + err.Error()), nil
			}
			return mcp.NewToolResultText(fmt.Sprintf("session %s created on %s@%s", termID, username, host)), nil
		},
	)

	// 发输入：等价于人在终端里敲键盘，浏览器会实时看到。
	mcpServer.AddTool(
		mcp.NewTool("wssh_send_input",
			mcp.WithDescription("Send keystrokes to a terminal. Include a trailing \\r to execute a command."),
			mcp.WithString("term_id", mcp.Description("Target terminal id."), mcp.Required()),
			mcp.WithString("data", mcp.Description("Bytes to send to the shell."), mcp.Required()),
		),
		func(ctx context.Context, request mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			arguments := request.GetArguments()
			termID := stringArgument(arguments, "term_id")
			data := stringArgument(arguments, "data")
			if termID == "" {
				return mcp.NewToolResultError("term_id is required"), nil
			}
			if err := manager.WriteInputWithActor(termID, []byte(data), "ai:mcp"); err != nil {
				return mcp.NewToolResultError("send input failed: " + err.Error()), nil
			}
			return mcp.NewToolResultText("input sent to " + termID), nil
		},
	)

	// 读输出：从环形缓冲里取当前快照，AI 可以观察长任务进度。
	mcpServer.AddTool(
		mcp.NewTool("wssh_read_output",
			mcp.WithDescription("Read the current scrollback snapshot of a terminal (what the human sees)."),
			mcp.WithString("term_id", mcp.Description("Target terminal id."), mcp.Required()),
		),
		func(ctx context.Context, request mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			arguments := request.GetArguments()
			termID := stringArgument(arguments, "term_id")
			snapshot, err := manager.ReadScrollback(termID)
			if err != nil {
				return mcp.NewToolResultError("read output failed: " + err.Error()), nil
			}
			return mcp.NewToolResultText(snapshot), nil
		},
	)

	// 列出会话：AI  discovers 现存的终端。
	mcpServer.AddTool(
		mcp.NewTool("wssh_list_sessions",
			mcp.WithDescription("List all live terminals with their ids and status."),
		),
		func(ctx context.Context, request mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			return mcp.NewToolResultText(manager.ListTerminals()), nil
		},
	)

	// 关会话：主动释放 PTY 与 SSH 连接。
	mcpServer.AddTool(
		mcp.NewTool("wssh_close_session",
			mcp.WithDescription("Destroy a terminal and free its SSH connection."),
			mcp.WithString("term_id", mcp.Description("Target terminal id."), mcp.Required()),
		),
		func(ctx context.Context, request mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			arguments := request.GetArguments()
			termID := stringArgument(arguments, "term_id")
			if termID == "" {
				return mcp.NewToolResultError("term_id is required"), nil
			}
			manager.Destroy(termID)
			return mcp.NewToolResultText("session " + termID + " closed"), nil
		},
	)

	// 查询 SSH 操作轨迹：AI 可核对人/AI 各自发过的命令及结果。
	mcpServer.AddTool(
		mcp.NewTool("wssh_read_trace",
			mcp.WithDescription("Query SSH operation traces. Filter by term_id/actor; returns newest first."),
			mcp.WithString("term_id", mcp.Description("Filter by terminal id.")),
			mcp.WithString("actor", mcp.Description("Filter by actor: human or ai:mcp.")),
		),
		func(ctx context.Context, request mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			if recorder == nil {
				return mcp.NewToolResultText("tracing disabled"), nil
			}
			arguments := request.GetArguments()
			records, err := recorder.Query(trace.QueryFilter{
				TermID: stringArgument(arguments, "term_id"),
				Actor:  stringArgument(arguments, "actor"),
				Limit:  traceQueryDefaultLimit,
			})
			if err != nil {
				return mcp.NewToolResultError("query traces failed: " + err.Error()), nil
			}
			encoded, err := json.Marshal(records)
			if err != nil {
				return mcp.NewToolResultError("encode traces failed: " + err.Error()), nil
			}
			return mcp.NewToolResultText(string(encoded)), nil
		},
	)

	// PoC 阶段允许非 localhost 的 DSH 客户端连接；生产应换成 token 鉴权。
	return server.NewStreamableHTTPServer(mcpServer,
		server.WithDisableLocalhostProtection(true),
	)
}

func stringArgument(arguments map[string]interface{}, key string) string {
	value, ok := arguments[key].(string)
	if !ok {
		return ""
	}
	return value
}

func intArgument(arguments map[string]interface{}, key string, fallback int) int {
	value, ok := arguments[key].(float64)
	if !ok {
		return fallback
	}
	return int(value)
}
