package sshsvc

import (
	"golang.org/x/crypto/ssh"
)

const defaultSSHTimeoutSeconds = 10

// SessionSpec 描述如何连到目标 SSH 主机。
type SessionSpec struct {
	Host           string `json:"host"`
	Port           int    `json:"port"`
	Username       string `json:"username"`
	Password       string `json:"password"`
	PrivateKeyPath string `json:"private_key_path"`
	Term           string `json:"term"`
}

// Dial 建立 SSH 连接。
// 认证顺序：优先密码；留空时尝试本机默认私钥（适合已经配好免密的运维机）。
func Dial(spec SessionSpec) (*ssh.Client, error) {
	port := spec.Port
	if port == 0 {
		port = 22
	}
	authMethods := buildAuthMethods(spec)
	clientConfig := &ssh.ClientConfig{
		User:            spec.Username,
		Auth:            authMethods,
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         timeDurationFromSeconds(defaultSSHTimeoutSeconds),
	}
	address := netJoinHostPort(spec.Host, port)
	return ssh.Dial("tcp", address, clientConfig)
}

// StartShell 在 SSH 连接上启动带 PTY 的交互式 shell，返回标准输入与标准输出。
// PTY 尺寸必须显式给出，否则全屏程序（vim/htop）会按默认 80x24 错乱显示。
func StartShell(client *ssh.Client, spec SessionSpec, columns int, rows int) (*ssh.Session, interface{ Write([]byte) (int, error) }, interface{ Read([]byte) (int, error) }, error) {
	sshSession, err := client.NewSession()
	if err != nil {
		return nil, nil, nil, err
	}
	terminalType := spec.Term
	if terminalType == "" {
		terminalType = "xterm-256color"
	}
	modes := ssh.TerminalModes{}
	if err := sshSession.RequestPty(terminalType, rows, columns, modes); err != nil {
		sshSession.Close()
		return nil, nil, nil, err
	}
	stdinWriter, err := sshSession.StdinPipe()
	if err != nil {
		sshSession.Close()
		return nil, nil, nil, err
	}
	stdoutReader, err := sshSession.StdoutPipe()
	if err != nil {
		sshSession.Close()
		return nil, nil, nil, err
	}
	// PTY 模式下 SSH 协议会把 stderr 合入同一个 stdout channel，无需单独接管。
	if err := sshSession.Shell(); err != nil {
		sshSession.Close()
		return nil, nil, nil, err
	}
	return sshSession, stdinWriter, stdoutReader, nil
}
