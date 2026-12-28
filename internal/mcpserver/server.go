package mcpserver

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/mark3labs/mcp-go/mcp"
	"github.com/mark3labs/mcp-go/server"

	"wsshgo/internal/files"
	"wsshgo/internal/sessionstore"
	"wsshgo/internal/sshsvc"
	"wsshgo/internal/terminal"
	"wsshgo/internal/trace"
)

// traceQueryDefaultLimit 限制 MCP 轨迹查询返回条数：避免长会话把工具结果撑爆。
const traceQueryDefaultLimit = 50

// NewHandler 创建 MCP Server 并返回一个可直接挂到 HTTP router 的 handler。
// 工具底层直接调用 TerminalManager，与浏览器 WebSocket 共享同一套会话状态——
// 这正是"AI 和人看同一块终端"的关键：两边操作的是同一个 termID 的同一条 PTY。
func NewHandler(manager *terminal.TerminalManager, recorder *trace.Recorder, store *sessionstore.Store) *server.StreamableHTTPServer {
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

	// 文件管理：与浏览器文件面板共用 internal/files 的同一套实现（SSH exec）。
	mcpServer.AddTool(
		mcp.NewTool("wssh_list_files",
			mcp.WithDescription("List a directory on the target host; returns JSON with path/parent/entries."),
			mcp.WithString("term_id", mcp.Description("Target terminal id."), mcp.Required()),
			mcp.WithString("path", mcp.Description("Directory path; default is /.")),
		),
		func(ctx context.Context, request mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			arguments := request.GetArguments()
			spec, err := findTargetSpec(store, stringArgument(arguments, "term_id"))
			if err != nil {
				return mcp.NewToolResultError(err.Error()), nil
			}
			listing, err := files.List(spec, stringArgument(arguments, "path"))
			if err != nil {
				return mcp.NewToolResultError("list files failed: " + err.Error()), nil
			}
			encoded, err := json.Marshal(listing)
			if err != nil {
				return mcp.NewToolResultError("encode listing failed: " + err.Error()), nil
			}
			return mcp.NewToolResultText(string(encoded)), nil
		},
	)

	mcpServer.AddTool(
		mcp.NewTool("wssh_read_file",
			mcp.WithDescription("Read a text file on the target host (max 1MB; oversized or binary files are flagged, not returned)."),
			mcp.WithString("term_id", mcp.Description("Target terminal id."), mcp.Required()),
			mcp.WithString("path", mcp.Description("File path."), mcp.Required()),
		),
		func(ctx context.Context, request mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			arguments := request.GetArguments()
			return withFileClient(store, stringArgument(arguments, "term_id"), func(client *files.Client) (string, error) {
				result, err := client.ReadText(stringArgument(arguments, "path"))
				if err != nil {
					return "", err
				}
				encoded, err := json.Marshal(result)
				if err != nil {
					return "", err
				}
				return string(encoded), nil
			})
		},
	)

	mcpServer.AddTool(
		mcp.NewTool("wssh_write_file",
			mcp.WithDescription("Overwrite a text file on the target host."),
			mcp.WithString("term_id", mcp.Description("Target terminal id."), mcp.Required()),
			mcp.WithString("path", mcp.Description("File path."), mcp.Required()),
			mcp.WithString("content", mcp.Description("New file content."), mcp.Required()),
		),
		func(ctx context.Context, request mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			arguments := request.GetArguments()
			targetPath := stringArgument(arguments, "path")
			return withFileClient(store, stringArgument(arguments, "term_id"), func(client *files.Client) (string, error) {
				if err := client.WriteText(targetPath, stringArgument(arguments, "content")); err != nil {
					return "", err
				}
				return "written: " + targetPath, nil
			})
		},
	)

	mcpServer.AddTool(
		mcp.NewTool("wssh_mkdir",
			mcp.WithDescription("Create a directory on the target host (recursive)."),
			mcp.WithString("term_id", mcp.Description("Target terminal id."), mcp.Required()),
			mcp.WithString("path", mcp.Description("Directory path."), mcp.Required()),
		),
		func(ctx context.Context, request mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			arguments := request.GetArguments()
			targetPath := stringArgument(arguments, "path")
			return withFileClient(store, stringArgument(arguments, "term_id"), func(client *files.Client) (string, error) {
				if err := client.Mkdir(targetPath); err != nil {
					return "", err
				}
				return "created directory: " + targetPath, nil
			})
		},
	)

	mcpServer.AddTool(
		mcp.NewTool("wssh_touch",
			mcp.WithDescription("Create an empty file on the target host if it does not exist."),
			mcp.WithString("term_id", mcp.Description("Target terminal id."), mcp.Required()),
			mcp.WithString("path", mcp.Description("File path."), mcp.Required()),
		),
		func(ctx context.Context, request mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			arguments := request.GetArguments()
			targetPath := stringArgument(arguments, "path")
			return withFileClient(store, stringArgument(arguments, "term_id"), func(client *files.Client) (string, error) {
				if err := client.Touch(targetPath); err != nil {
					return "", err
				}
				return "touched: " + targetPath, nil
			})
		},
	)

	mcpServer.AddTool(
		mcp.NewTool("wssh_rename",
			mcp.WithDescription("Rename or move a file or directory on the target host."),
			mcp.WithString("term_id", mcp.Description("Target terminal id."), mcp.Required()),
			mcp.WithString("old_path", mcp.Description("Current path."), mcp.Required()),
			mcp.WithString("new_path", mcp.Description("New path."), mcp.Required()),
		),
		func(ctx context.Context, request mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			arguments := request.GetArguments()
			oldPath := stringArgument(arguments, "old_path")
			newPath := stringArgument(arguments, "new_path")
			return withFileClient(store, stringArgument(arguments, "term_id"), func(client *files.Client) (string, error) {
				if err := client.Rename(oldPath, newPath); err != nil {
					return "", err
				}
				return "renamed: " + oldPath + " -> " + newPath, nil
			})
		},
	)

	mcpServer.AddTool(
		mcp.NewTool("wssh_delete",
			mcp.WithDescription("Delete a file or directory (recursive) on the target host."),
			mcp.WithString("term_id", mcp.Description("Target terminal id."), mcp.Required()),
			mcp.WithString("path", mcp.Description("Path to delete."), mcp.Required()),
		),
		func(ctx context.Context, request mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			arguments := request.GetArguments()
			targetPath := stringArgument(arguments, "path")
			return withFileClient(store, stringArgument(arguments, "term_id"), func(client *files.Client) (string, error) {
				if err := client.Remove(targetPath); err != nil {
					return "", err
				}
				return "deleted: " + targetPath, nil
			})
		},
	)

	mcpServer.AddTool(
		mcp.NewTool("wssh_chmod",
			mcp.WithDescription("Change file permissions on the target host (octal mode, e.g. 755)."),
			mcp.WithString("term_id", mcp.Description("Target terminal id."), mcp.Required()),
			mcp.WithString("path", mcp.Description("File or directory path."), mcp.Required()),
			mcp.WithString("mode", mcp.Description("Octal permission mode, 3-4 digits."), mcp.Required()),
			mcp.WithBoolean("recursive", mcp.Description("Apply recursively to a directory.")),
		),
		func(ctx context.Context, request mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			arguments := request.GetArguments()
			targetPath := stringArgument(arguments, "path")
			return withFileClient(store, stringArgument(arguments, "term_id"), func(client *files.Client) (string, error) {
				if err := client.Chmod(targetPath, stringArgument(arguments, "mode"), boolArgument(arguments, "recursive")); err != nil {
					return "", err
				}
				return "chmod applied: " + targetPath, nil
			})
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

func boolArgument(arguments map[string]interface{}, key string) bool {
	value, ok := arguments[key].(bool)
	return ok && value
}

// findTargetSpec 用 sessionstore 里的凭据按 term_id 找到目标会话。
func findTargetSpec(store *sessionstore.Store, termID string) (sshsvc.SessionSpec, error) {
	if store == nil {
		return sshsvc.SessionSpec{}, fmt.Errorf("session store not configured")
	}
	for _, session := range store.List() {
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

// withFileClient 解析目标会话、建立 SSH 文件连接，再把工作结果包装成 MCP 文本结果。
func withFileClient(store *sessionstore.Store, termID string, work func(client *files.Client) (string, error)) (*mcp.CallToolResult, error) {
	spec, err := findTargetSpec(store, termID)
	if err != nil {
		return mcp.NewToolResultError(err.Error()), nil
	}
	client, err := files.Dial(spec)
	if err != nil {
		return mcp.NewToolResultError("connect target failed: " + err.Error()), nil
	}
	defer client.Close()
	message, err := work(client)
	if err != nil {
		return mcp.NewToolResultError(err.Error()), nil
	}
	return mcp.NewToolResultText(message), nil
}
