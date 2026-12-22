// Package sessionstore 把 SSH 会话元数据落盘，使所有浏览器共享同一份会话列表。
// 密码以 AES-GCM 加密后落盘（密钥来自 WSSHGO_TOKEN_SECRET），绝不存明文；
// List() 返回时解密到内存字段 Password，供采集/恢复使用，不写回文件。
package sessionstore

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const storeFileName = "sessions.json"

// StoredSession 落盘的会话元数据。
// PasswordCipher 是加密后的密码；Password 是 List() 时解密出的内存字段，不落盘。
type StoredSession struct {
	TermID         string `json:"term_id"`
	Host           string `json:"host"`
	Port           int    `json:"port"`
	Username       string `json:"username"`
	AuthType       string `json:"auth_type"`
	PrivateKeyPath string `json:"private_key_path"`
	PasswordCipher string `json:"password_cipher,omitempty"`
	Term           string `json:"term"`
	Status         string `json:"status"`
	CreatedAt      string `json:"created_at"`
	Password       string `json:"-"` // 仅内存，List() 解密填充，不写入文件
}

// Store 是线程安全的会话元数据文件存储。
type Store struct {
	mu       sync.Mutex
	filePath string
	aead     cipher.AEAD
}

// NewStore 创建存储；secret 用于密码字段的 AES-GCM 加解密。
// secret 为空时退化成不加密（仅 PoC 兼容；这种情况下密码不落盘）。
func NewStore(dataDir string, secret string) (*Store, error) {
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, err
	}
	store := &Store{filePath: filepath.Join(dataDir, storeFileName)}
	if secret != "" {
		// AES-256 需要 32 字节密钥；短密钥用 SHA-256 派生，避免直接截断。
		key := deriveKey(secret)
		block, err := aes.NewCipher(key)
		if err != nil {
			return nil, err
		}
		store.aead, err = cipher.NewGCM(block)
		if err != nil {
			return nil, err
		}
	}
	return store, nil
}

// deriveKey 把任意长度的密钥材料派生为 AES-256 的 32 字节密钥。
func deriveKey(secret string) []byte {
	sum := sha256.Sum256([]byte(secret))
	return sum[:]
}

// encryptPassword 加密密码为 base64（nonce + 密文）。
func (store *Store) encryptPassword(password string) string {
	if password == "" || store.aead == nil {
		return ""
	}
	nonce := make([]byte, store.aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return ""
	}
	sealed := store.aead.Seal(nonce, nonce, []byte(password), nil)
	return base64.StdEncoding.EncodeToString(sealed)
}

// decryptPassword 解密密码；解密失败（密钥变更/旧数据）返回空串，不报错。
func (store *Store) decryptPassword(cipherText string) string {
	if cipherText == "" || store.aead == nil {
		return ""
	}
	raw, err := base64.StdEncoding.DecodeString(cipherText)
	if err != nil || len(raw) < store.aead.NonceSize() {
		return ""
	}
	nonce, encrypted := raw[:store.aead.NonceSize()], raw[store.aead.NonceSize():]
	plain, err := store.aead.Open(nil, nonce, encrypted, nil)
	if err != nil {
		return ""
	}
	return string(plain)
}

// readAll 读取全部会话；文件不存在或损坏返回空列表。调用方需持有 mu。
func (store *Store) readAll() []StoredSession {
	raw, err := os.ReadFile(store.filePath)
	if err != nil {
		return []StoredSession{}
	}
	var sessions []StoredSession
	if json.Unmarshal(raw, &sessions) != nil {
		return []StoredSession{}
	}
	// 解密密码到内存字段，调用方拿到的是可用密码。
	for index := range sessions {
		sessions[index].Password = store.decryptPassword(sessions[index].PasswordCipher)
	}
	return sessions
}

// writeAll 原子写全部会话；Password 内存字段不会被序列化（json:"-"），只写 PasswordCipher。
func (store *Store) writeAll(sessions []StoredSession) error {
	encoded, err := json.MarshalIndent(sessions, "", "  ")
	if err != nil {
		return err
	}
	temporaryPath := store.filePath + ".tmp"
	if err := os.WriteFile(temporaryPath, encoded, 0o600); err != nil {
		return err
	}
	return os.Rename(temporaryPath, store.filePath)
}

// Add 新增或更新一条会话元数据；明文密码在写入前被加密。
func (store *Store) Add(session StoredSession) error {
	store.mu.Lock()
	defer store.mu.Unlock()
	session.PasswordCipher = store.encryptPassword(session.Password)
	session.Password = ""
	sessions := store.readAll()
	if session.CreatedAt == "" {
		session.CreatedAt = time.Now().Format(time.RFC3339)
	}
	for index, existing := range sessions {
		if existing.TermID == session.TermID {
			sessions[index] = session
			return store.writeAll(sessions)
		}
	}
	return store.writeAll(append(sessions, session))
}

// Remove 删除一条会话元数据。
func (store *Store) Remove(termID string) error {
	store.mu.Lock()
	defer store.mu.Unlock()
	sessions := store.readAll()
	remaining := make([]StoredSession, 0, len(sessions))
	for _, session := range sessions {
		if session.TermID != termID {
			remaining = append(remaining, session)
		}
	}
	return store.writeAll(remaining)
}

// List 返回全部会话元数据（含解密后的内存密码），按创建时间正序。
func (store *Store) List() []StoredSession {
	store.mu.Lock()
	defer store.mu.Unlock()
	return store.readAll()
}
