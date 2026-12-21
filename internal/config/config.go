package config

import "os"

// 常量集中在这里，避免同样的数字散落在多个文件里导致改一处漏一处。
const (
	// 浏览器断开后，持久 PTY 在没有附带客户端时继续存活的时长。
	// 取值理由：覆盖"关标签页去喝杯水再回来"的场景，同时给泄漏的连接一个上限。
	TermIdleGraceSeconds = 30 * 60

	// 重连时回放的历史输出上限（字节）。
	// 取值理由：足以还原"刷新前屏幕"，又不让单会话内存无限增长。
	ScrollbackCapBytes = 256 * 1024

	// 从 SSH shell 读取输出时每次读取的块大小。
	// 取值理由：常规 PTY 输出远小于此值，8KB 是吞吐与系统调用开销的平衡点。
	ReadChunkBytes = 8192

	// 登录令牌的有效时长。
	// 取值理由：PoC 场景够用；过期后需重新登录。
	TokenTTLSeconds = 24 * 60 * 60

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
	AdminUser   string
	AdminPass   string
	TokenSecret string
	WebDir      string
}

// Load 读取运行配置，未设置的地方用默认值补齐。
// 说明：PoC 阶段令牌密钥允许缺省（进程内随机生成），重启后旧令牌自然失效。
func Load() Config {
	return Config{
		ListenAddr:  envOrDefault("WSSHGO_LISTEN", ":8088"),
		DataDir:     envOrDefault("WSSHGO_DATA_DIR", "./data"),
		AdminUser:   envOrDefault("WSSHGO_ADMIN_USER", "admin"),
		AdminPass:   envOrDefault("WSSHGO_ADMIN_PASS", "wsshgo-poc"),
		TokenSecret: os.Getenv("WSSHGO_TOKEN_SECRET"),
		WebDir:      envOrDefault("WSSHGO_WEB_DIR", "./web/dist"),
	}
}

func envOrDefault(key string, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}
