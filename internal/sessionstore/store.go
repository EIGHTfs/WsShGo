// Package sessionstore 把 SSH 会话元数据落盘，使所有浏览器共享同一份会话列表。
// 只存展示与重连所需的元数据；密码等敏感凭据不落盘。
package sessionstore

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const storeFileName = "sessions.json"

// StoredSession 是落盘的会话元数据。
type StoredSession struct {
	TermID         string `json:"term_id"`
	Host           string `json:"host"`
	Port           int    `json:"port"`
	Username       string `json:"username"`
	AuthType       string `json:"auth_type"`
	PrivateKeyPath string `json:"private_key_path"`
	Term           string `json:"term"`
	Status         string `json:"status"`
	CreatedAt      string `json:"created_at"`
}

// Store 是线程安全的会话元数据文件存储。
type Store struct {
	mu       sync.Mutex
	filePath string
}

// NewStore 创建存储，目录不存在时创建。
func NewStore(dataDir string) (*Store, error) {
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, err
	}
	return &Store{filePath: filepath.Join(dataDir, storeFileName)}, nil
}

// readAll 读取全部会话；文件不存在或损坏时返回空列表。调用方需持有 mu。
func (store *Store) readAll() []StoredSession {
	raw, err := os.ReadFile(store.filePath)
	if err != nil {
		return []StoredSession{}
	}
	var sessions []StoredSession
	if json.Unmarshal(raw, &sessions) != nil {
		return []StoredSession{}
	}
	return sessions
}

// writeAll 原子写全部会话。调用方需持有 mu。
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

// Add 新增或更新一条会话元数据。
func (store *Store) Add(session StoredSession) error {
	store.mu.Lock()
	defer store.mu.Unlock()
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

// List 返回全部会话元数据，按创建时间正序。
func (store *Store) List() []StoredSession {
	store.mu.Lock()
	defer store.mu.Unlock()
	return store.readAll()
}
