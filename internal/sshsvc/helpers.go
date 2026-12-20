package sshsvc

import (
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
)

// buildAuthMethods 根据连接配置组装 SSH 认证方式。
// 认证顺序：显式私钥路径 > 搜索目录里的默认私钥 > 密码。
// 说明：显式路径优先，避免"配了密码却误用别的 key"这种难排查的行为。
func buildAuthMethods(spec SessionSpec) []ssh.AuthMethod {
	authMethods := make([]ssh.AuthMethod, 0, 2)
	if spec.PrivateKeyPath != "" {
		if privateKeyMethod, ok := loadPrivateKey(spec.PrivateKeyPath); ok {
			authMethods = append(authMethods, privateKeyMethod)
		}
	} else {
		for _, keyPath := range discoverPrivateKeyPaths() {
			if privateKeyMethod, ok := loadPrivateKey(keyPath); ok {
				authMethods = append(authMethods, privateKeyMethod)
				break
			}
		}
	}
	if spec.Password != "" {
		authMethods = append(authMethods, ssh.Password(spec.Password))
	}
	return authMethods
}

// discoverPrivateKeyPaths 返回候选私钥路径。
// 搜索目录来自环境变量 WSSHGO_KEY_DIRS（多个用冒号分隔），不在代码里写死具体路径。
func discoverPrivateKeyPaths() []string {
	keyNames := []string{"id_ed25519", "id_rsa", "id_ecdsa"}
	searchDirectories := strings.Split(os.Getenv("WSSHGO_KEY_DIRS"), ":")
	paths := make([]string, 0, len(searchDirectories)*len(keyNames))
	for _, directory := range searchDirectories {
		trimmed := strings.TrimSpace(directory)
		if trimmed == "" {
			continue
		}
		for _, keyName := range keyNames {
			paths = append(paths, filepath.Join(trimmed, keyName))
		}
	}
	return paths
}

// loadPrivateKey 读取并解析一把私钥，失败返回 false。
func loadPrivateKey(keyPath string) (ssh.AuthMethod, bool) {
	keyBytes, readErr := os.ReadFile(keyPath)
	if readErr != nil {
		return nil, false
	}
	signer, parseErr := ssh.ParsePrivateKey(keyBytes)
	if parseErr != nil {
		return nil, false
	}
	return ssh.PublicKeys(signer), true
}

func timeDurationFromSeconds(seconds int) time.Duration {
	return time.Duration(seconds) * time.Second
}

func netJoinHostPort(host string, port int) string {
	return net.JoinHostPort(host, strconv.Itoa(port))
}
