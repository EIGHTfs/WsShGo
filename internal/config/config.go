package config

import "os"

// 常量集中在这里，避免同样的数字散落在多个文件里导致改一处漏一处。
const (
	// 重连时回放的历史输出上限（字节）。
	// 取值理由：足以还原"刷新前屏幕"，又不让单会话内存无限增长。
	ScrollbackCapBytes = 256 * 1024

	// 从 SSH shell 读取输出时每次读取的块大小。
	// 取值理由：常规 PTY 输出远小于此值，8KB 是吞吐与系统调用开销的平衡点。
	ReadChunkBytes = 8192

	// 轨迹文件默认目录名（相对数据目录）。
	// 取值理由：轨迹与凭据/库同放本地数据根，避免 CIFS 文件锁问题。
	TraceSubdirectory = "traces"

	// 拦截器规则文件名（位于轨迹目录下）。
	GuardRulesFileName = "guard-rules.json"
)

// Config 是进程启动时从环境变量读取的运行配置。
type Config struct {
	ListenAddr  string
	DataDir     string
	Token       string
	TokenSecret string
	WebDir      string
	// PortalAutoLogin 开启「从群晖套件门户打开时自动携带令牌登录」的入口收敛。
	// 只有 SPK 的启动脚本会设置为 1；普通二进制与本地部署保持手动粘贴令牌。
	PortalAutoLogin bool
	// TrustLoopback 开启后，来自本机回环地址（127.0.0.1 / ::1）的请求免令牌访问。
	// 供本机 MCP 客户端与自检脚本使用，默认关闭。
	TrustLoopback bool
}

// Load 读取运行配置，未设置的地方用默认值补齐。
// 说明：PoC 阶段令牌密钥允许缺省（进程内随机生成），重启后旧令牌自然失效。
func Load() Config {
	return Config{
		ListenAddr:  envOrDefault("WSSHGO_LISTEN", ":8088"),
		DataDir:     envOrDefault("WSSHGO_DATA_DIR", "./data"),
		Token:       os.Getenv("WSSHGO_TOKEN"),
		TokenSecret: os.Getenv("WSSHGO_TOKEN_SECRET"),
		// 默认使用编译期嵌入的前端产物；部署外部目录时才设置 WSSHGO_WEB_DIR。
		WebDir: os.Getenv("WSSHGO_WEB_DIR"),
		// 套件门户打开自动带令牌；仅 SPK 启动脚本开启，普通部署保持手动令牌。
		PortalAutoLogin: os.Getenv("WSSHGO_PORTAL_AUTO_LOGIN") == "1",
		// 本机回环免令牌：供本机 MCP 客户端与自检使用，默认关闭。
		TrustLoopback: os.Getenv("WSSHGO_TRUST_LOOPBACK") == "1",
	}
}

func envOrDefault(key string, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}
