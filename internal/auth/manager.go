package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"strconv"
	"strings"
	"sync"
	"time"

	"wsshgo/internal/config"
)

// Manager 负责登录令牌的签发与校验。
// 令牌自包含（用户名 + 签发时间 + HMAC 签名），不存内存 map——
// 服务重启后只要密钥不变，旧令牌依然有效，避免用户被反复登出。
type Manager struct {
	mu        sync.Mutex
	secret    []byte
	ttl       time.Duration
	adminUser string
	adminPass string
}

// NewManager 创建鉴权管理器；未配置密钥时随机生成（重启后旧令牌失效，需配 WSSHGO_TOKEN_SECRET 固定）。
func NewManager(appConfig config.Config) *Manager {
	secret := []byte(appConfig.TokenSecret)
	if len(secret) == 0 {
		secret = make([]byte, 32)
		_, _ = rand.Read(secret)
	}
	return &Manager{
		secret:    secret,
		ttl:       time.Duration(config.TokenTTLSeconds) * time.Second,
		adminUser: appConfig.AdminUser,
		adminPass: appConfig.AdminPass,
	}
}

// Login 校验账号密码，成功返回自包含令牌。
// 令牌格式：username.签名时间戳.随机串.HMAC，随机串保证同一用户多次登录令牌不同。
func (manager *Manager) Login(username string, password string) (string, bool) {
	if username != manager.adminUser || password != manager.adminPass {
		return "", false
	}
	issuedAt := time.Now().Unix()
	randomBytes := make([]byte, 12)
	_, _ = rand.Read(randomBytes)
	randomPart := hex.EncodeToString(randomBytes)
	payload := username + "." + strconv.FormatInt(issuedAt, 10) + "." + randomPart
	signature := manager.sign(payload)
	return payload + "." + signature, true
}

// Verify 校验令牌签名与有效期；不依赖内存状态，重启后仍有效。
func (manager *Manager) Verify(token string) bool {
	if token == "" {
		return false
	}
	parts := strings.Split(token, ".")
	if len(parts) != 4 {
		return false
	}
	payload := parts[0] + "." + parts[1] + "." + parts[2]
	if !hmac.Equal([]byte(manager.sign(payload)), []byte(parts[3])) {
		return false
	}
	issuedAt, err := strconv.ParseInt(parts[1], 10, 64)
	if err != nil {
		return false
	}
	return time.Since(time.Unix(issuedAt, 0)) < manager.ttl
}

// sign 用 HMAC-SHA256 生成签名。
func (manager *Manager) sign(payload string) string {
	mac := hmac.New(sha256.New, manager.secret)
	_, _ = mac.Write([]byte(payload))
	return hex.EncodeToString(mac.Sum(nil))
}
