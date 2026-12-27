package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// tokenFileName 是默认令牌的落盘文件名（位于数据目录，权限 0600）。
const tokenFileName = "token"

// tokenBytes 是生成复杂令牌的随机字节数（32 字节 = 64 位十六进制字符）。
const tokenBytes = 32

// Manager 负责单用户访问令牌的持有、校验与轮换。
// 面向单用户：不设用户名/密码，令牌即唯一凭据；校验用常量时间比较防时序侧信道。
type Manager struct {
	mu       sync.Mutex
	token    string
	filePath string
}

// NewManager 初始化令牌。
// 优先用环境变量 WSSHGO_TOKEN；否则读数据目录里已保存的令牌；
// 两者都没有则生成复杂随机令牌并落盘，由调用方把令牌打印到启动日志供首次取用。
func NewManager(dataDir string, configuredToken string) (*Manager, error) {
	manager := &Manager{filePath: filepath.Join(dataDir, tokenFileName)}
	token := strings.TrimSpace(configuredToken)
	if token == "" {
		if existing, err := os.ReadFile(manager.filePath); err == nil {
			token = strings.TrimSpace(string(existing))
		}
	}
	if token == "" {
		generated, err := generateToken()
		if err != nil {
			return nil, err
		}
		token = generated
		if err := manager.persist(token); err != nil {
			return nil, err
		}
	}
	manager.token = token
	return manager, nil
}

// Token 返回当前有效令牌，供启动日志打印一次。
func (manager *Manager) Token() string {
	manager.mu.Lock()
	defer manager.mu.Unlock()
	return manager.token
}

// Verify 用常量时间比较校验令牌；空令牌永远无效。
func (manager *Manager) Verify(provided string) bool {
	if provided == "" {
		return false
	}
	manager.mu.Lock()
	expected := manager.token
	manager.mu.Unlock()
	return hmac.Equal([]byte(provided), []byte(expected))
}

// portalCookieLabel 是门户自动登录 cookie 值里 HMAC 使用的固定消息。
// cookie 值由「当前令牌 + 固定消息」派生，令牌轮换后旧 cookie 自动失效，
// 下次文档导航会重新 302 带新令牌，不需要额外维护 cookie 版本。
const portalCookieLabel = "wsshgo-portal-auth"

// PortalCookieValue 计算门户自动登录 cookie 的值。
func (manager *Manager) PortalCookieValue() string {
	manager.mu.Lock()
	token := manager.token
	manager.mu.Unlock()
	mac := hmac.New(sha256.New, []byte(token))
	mac.Write([]byte(portalCookieLabel))
	return hex.EncodeToString(mac.Sum(nil))
}

// VerifyPortalCookie 用常量时间比较门户 cookie 值；空值或令牌已轮换时无效。
func (manager *Manager) VerifyPortalCookie(value string) bool {
	if value == "" {
		return false
	}
	return hmac.Equal([]byte(value), []byte(manager.PortalCookieValue()))
}

// Rotate 生成新的复杂令牌、写盘并替换内存值；旧令牌立即失效。
// 只有已持有当前令牌的调用方才能触发（由 HTTP handler 前置校验保证）。
func (manager *Manager) Rotate() (string, error) {
	generated, err := generateToken()
	if err != nil {
		return "", err
	}
	if err := manager.persist(generated); err != nil {
		return "", err
	}
	manager.mu.Lock()
	manager.token = generated
	manager.mu.Unlock()
	return generated, nil
}

// generateToken 生成 32 字节 CSPRNG 随机令牌（64 位十六进制）。
func generateToken() (string, error) {
	randomBytes := make([]byte, tokenBytes)
	if _, err := rand.Read(randomBytes); err != nil {
		return "", err
	}
	return hex.EncodeToString(randomBytes), nil
}

// persist 以 0600 权限写入令牌文件。
func (manager *Manager) persist(token string) error {
	if err := os.MkdirAll(filepath.Dir(manager.filePath), 0o700); err != nil {
		return err
	}
	return os.WriteFile(manager.filePath, []byte(token+"\n"), 0o600)
}
