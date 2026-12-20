package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"sync"
	"time"

	"wsshgo/internal/config"
)

// Manager 负责登录令牌的签发与校验。
// 单人 + AI 协作场景：令牌只需能区分"已登录"，不需要复杂的用户体系。
type Manager struct {
	mu        sync.Mutex
	secret    []byte
	issuedAt  map[string]time.Time
	ttl       time.Duration
	adminUser string
	adminPass string
}

// NewManager 创建鉴权管理器；未配置密钥时随机生成一个（重启后旧令牌失效）。
func NewManager(appConfig config.Config) *Manager {
	secret := []byte(appConfig.TokenSecret)
	if len(secret) == 0 {
		secret = make([]byte, 32)
		_, _ = rand.Read(secret)
	}
	return &Manager{
		secret:    secret,
		issuedAt:  make(map[string]time.Time),
		ttl:       time.Duration(config.TokenTTLSeconds) * time.Second,
		adminUser: appConfig.AdminUser,
		adminPass: appConfig.AdminPass,
	}
}

// Login 校验账号密码，成功返回令牌。
func (manager *Manager) Login(username string, password string) (string, bool) {
	if username != manager.adminUser || password != manager.adminPass {
		return "", false
	}
	randomBytes := make([]byte, 24)
	_, _ = rand.Read(randomBytes)
	token := hex.EncodeToString(randomBytes)
	manager.mu.Lock()
	manager.issuedAt[token] = time.Now()
	manager.mu.Unlock()
	return token, true
}

// Verify 检查令牌是否有效且未过期。
func (manager *Manager) Verify(token string) bool {
	if token == "" {
		return false
	}
	manager.mu.Lock()
	issuedAt, found := manager.issuedAt[token]
	manager.mu.Unlock()
	if !found {
		return false
	}
	return time.Since(issuedAt) < manager.ttl
}

// Sign 生成带 HMAC 的签名串，供需要防篡改的字段使用（PoC 预留）。
func (manager *Manager) Sign(payload string) string {
	mac := hmac.New(sha256.New, manager.secret)
	_, _ = mac.Write([]byte(payload))
	return hex.EncodeToString(mac.Sum(nil))
}
