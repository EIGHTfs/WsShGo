package terminal

import (
	"bytes"
	"fmt"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"

	"wsshgo/internal/config"
	"wsshgo/internal/guard"
	"wsshgo/internal/sessionstore"
	"wsshgo/internal/sshsvc"
	"wsshgo/internal/trace"
)

// LiveTerminal 是一条真实运行、且寿命长于任何单个浏览器连接的 SSH PTY shell。
// 浏览器关掉只断开 WebSocket，不会碰这里的 SSH 会话：cwd、正在跑的命令、输出都留在内存中，
// 直到附带同一个 termID 的浏览器重新连上来（或空闲超时被回收）。
type LiveTerminal struct {
	ID          string
	SessionSpec sshsvc.SessionSpec

	mu           sync.Mutex
	sshClient    *ssh.Client
	sshSession   *ssh.Session
	stdinWriter  interface{ Write([]byte) (int, error) }
	scrollback   *bytes.Buffer
	attachedConn OutputSink
	idleTimer    *time.Timer
	closed       bool
	collector    *commandCollector
}

// OutputSink 是浏览器 WebSocket 的最小抽象；终端只依赖"写字节"这一个能力，
// 便于在不启动 WebSocket 的测试里用假实现替换。
type OutputSink interface {
	WriteBytes(payload []byte) error
}

// TerminalManager 按 termID 管理所有存活的终端。
// termID 由浏览器生成并保存在自己的 localStorage，重连时复用同一个 ID 就能附回原会话。
type TerminalManager struct {
	mu            sync.Mutex
	terminals     map[string]*LiveTerminal
	idleGrace     time.Duration
	scrollbackCap int
	recorder      *trace.Recorder
	guard         *guard.Guard
	store         *sessionstore.Store
}

// SetStore 绑定会话元数据持久化存储；所有浏览器共享这份列表。
func (manager *TerminalManager) SetStore(store *sessionstore.Store) {
	manager.mu.Lock()
	defer manager.mu.Unlock()
	manager.store = store
}

// SetGuard 绑定命令拦截器；nil 表示不拦截。
func (manager *TerminalManager) SetGuard(commandGuard *guard.Guard) {
	manager.mu.Lock()
	defer manager.mu.Unlock()
	manager.guard = commandGuard
}

// SetRecorder 绑定轨迹录制器；nil 表示关闭录制。
// 独立方法而非构造参数：录制是可插拔能力，开关不影响会话核心。
func (manager *TerminalManager) SetRecorder(recorder *trace.Recorder) {
	manager.mu.Lock()
	defer manager.mu.Unlock()
	manager.recorder = recorder
}

// NewTerminalManager 创建终端管理器。
// 空闲时长与缓冲上限来自配置，不在这里写死，便于调整保活行为。
func NewTerminalManager(idleGraceSeconds int, scrollbackCapBytes int) *TerminalManager {
	return &TerminalManager{
		terminals:     make(map[string]*LiveTerminal),
		idleGrace:     time.Duration(idleGraceSeconds) * time.Second,
		scrollbackCap: scrollbackCapBytes,
	}
}

// Create 建立一条新的 SSH 连接并启动 PTY shell，注册到 termID 下。
// 注意：SSH 连接与浏览器连接在这里彻底分开——本方法完全不知道 WebSocket 的存在。
func (manager *TerminalManager) Create(termID string, sessionSpec sshsvc.SessionSpec, columns int, rows int) (*LiveTerminal, error) {
	sshClient, err := sshsvc.Dial(sessionSpec)
	if err != nil {
		return nil, err
	}
	sshSession, stdinWriter, stdoutReader, err := sshsvc.StartShell(sshClient, sessionSpec, columns, rows)
	if err != nil {
		sshClient.Close()
		return nil, err
	}

	manager.mu.Lock()
	recorder := manager.recorder
	hostLabel := fmt.Sprintf("%s@%s:%d", sessionSpec.Username, sessionSpec.Host, sessionSpec.Port)
	manager.mu.Unlock()
	liveTerminal := &LiveTerminal{
		ID:          termID,
		SessionSpec: sessionSpec,
		sshClient:   sshClient,
		sshSession:  sshSession,
		stdinWriter: stdinWriter,
		scrollback:  bytes.NewBuffer(make([]byte, 0, manager.scrollbackCap)),
		collector:   newCommandCollector(recorder, termID, hostLabel),
	}

	manager.mu.Lock()
	manager.terminals[termID] = liveTerminal
	store := manager.store
	manager.mu.Unlock()

	// 会话元数据落盘：所有浏览器共享同一份列表，不再依赖某个浏览器的 localStorage。
	// 密码传给 store.Add，由它用 AES-GCM 加密后落盘；明文不进文件。
	if store != nil {
		authType := "private_key"
		if sessionSpec.Password != "" && sessionSpec.PrivateKeyPath == "" {
			authType = "password"
		}
		port := sessionSpec.Port
		if port == 0 {
			port = 22
		}
		_ = store.Add(sessionstore.StoredSession{
			TermID: termID, Host: sessionSpec.Host, Port: port,
			Username: sessionSpec.Username, AuthType: authType,
			PrivateKeyPath: sessionSpec.PrivateKeyPath, Password: sessionSpec.Password,
			Term: sessionSpec.Term, Status: "active",
		})
	}

	// 每会话一个常驻 goroutine：持续把 SSH 输出喂进缓冲并推给当前附着的浏览器。
	// 它不随 WebSocket 断开而退出，这是"关浏览器进程仍在跑"的关键。
	go liveTerminal.pump(stdoutReader, manager.scrollbackCap)
	return liveTerminal, nil
}

// Get 按 termID 取出存活终端；第二个返回值为是否找到。
func (manager *TerminalManager) Get(termID string) (*LiveTerminal, bool) {
	manager.mu.Lock()
	defer manager.mu.Unlock()
	liveTerminal, found := manager.terminals[termID]
	return liveTerminal, found
}

// Attach 把浏览器输出通道绑定到终端，并取消空闲回收计时。
// 返回当前缓冲的全部历史，供新连上的浏览器一次性回放。
func (manager *TerminalManager) Attach(termID string, sink OutputSink) ([]byte, error) {
	liveTerminal, found := manager.Get(termID)
	if !found {
		return nil, ErrTerminalNotFound
	}

	liveTerminal.mu.Lock()
	defer liveTerminal.mu.Unlock()
	if liveTerminal.closed {
		return nil, ErrTerminalClosed
	}
	if liveTerminal.idleTimer != nil {
		liveTerminal.idleTimer.Stop()
		liveTerminal.idleTimer = nil
	}
	liveTerminal.attachedConn = sink

	// 回放缓冲里的内容：拷一份出来，避免调用方与后续写入共享底层数组。
	history := append([]byte(nil), liveTerminal.scrollback.Bytes()...)
	return history, nil
}

// Detach 解绑浏览器输出通道，并启动空闲回收计时。
// 从此刻起终端仍在跑，但没人接收输出；超过空闲时长自动销毁，防止泄漏连接。
func (manager *TerminalManager) Detach(termID string) {
	liveTerminal, found := manager.Get(termID)
	if !found {
		return
	}

	liveTerminal.mu.Lock()
	liveTerminal.attachedConn = nil
	if liveTerminal.idleTimer != nil {
		liveTerminal.idleTimer.Stop()
	}
	liveTerminal.idleTimer = time.AfterFunc(manager.idleGrace, func() {
		manager.Destroy(termID)
	})
	liveTerminal.mu.Unlock()
}

// WriteInput 把输入写进 SSH shell，默认标记为人类操作。
// 保留旧签名，兼容现有调用方。
func (manager *TerminalManager) WriteInput(termID string, payload []byte) error {
	return manager.WriteInputWithActor(termID, payload, "human")
}

// WriteInputWithActor 按来源标记写入输入，同时喂给轨迹收集器。
// actor 区分人/MCP，是轨迹里"谁发的命令"的来源。
func (manager *TerminalManager) WriteInputWithActor(termID string, payload []byte, actor string) error {
	liveTerminal, found := manager.Get(termID)
	if !found {
		return ErrTerminalNotFound
	}

	// 拦截在写 shell 之前：命中规则的命令不送达远端，同时留一条 rejected 轨迹。
	manager.mu.Lock()
	commandGuard := manager.guard
	recorder := manager.recorder
	manager.mu.Unlock()
	commandText := strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(string(payload), "\r", ""), "\n", ""))
	if commandGuard != nil && commandText != "" {
		if ruleID, reason, blocked := commandGuard.Check(commandText); blocked {
			manager.recordRejected(recorder, liveTerminal, actor, commandText, ruleID, reason)
			return fmt.Errorf("%w: %s", ErrDangerousCommand, reason)
		}
	}

	liveTerminal.collector.onInput(payload, actor)
	liveTerminal.mu.Lock()
	defer liveTerminal.mu.Unlock()
	if liveTerminal.closed || liveTerminal.stdinWriter == nil {
		return ErrTerminalClosed
	}
	_, err := liveTerminal.stdinWriter.Write(payload)
	return err
}

// recordRejected 把被拦截的命令记成轨迹，方便事后看到"谁试过什么、为何被拦"。
func (manager *TerminalManager) recordRejected(recorder *trace.Recorder, liveTerminal *LiveTerminal, actor string, command string, ruleID string, reason string) {
	if recorder == nil {
		return
	}
	_, _ = recorder.Append(trace.TraceRecord{
		TermID:    liveTerminal.ID,
		Host:      fmt.Sprintf("%s@%s:%d", liveTerminal.SessionSpec.Username, liveTerminal.SessionSpec.Host, liveTerminal.SessionSpec.Port),
		Actor:     actor,
		Command:   command,
		Rejected:  true,
		BlockRule: ruleID + ": " + reason,
	})
}

// ReadScrollback 返回一条终端当前的滚动缓冲快照。
// 供 MCP 的 wssh_read_output 工具调用：AI 借此观察长任务进度，看到的就是人屏幕上的内容。
func (manager *TerminalManager) ReadScrollback(termID string) (string, error) {
	liveTerminal, found := manager.Get(termID)
	if !found {
		return "", ErrTerminalNotFound
	}
	liveTerminal.mu.Lock()
	defer liveTerminal.mu.Unlock()
	return string(liveTerminal.scrollback.Bytes()), nil
}

// ListTerminals 以可读文本列出所有存活终端及其状态，供 MCP 的 wssh_list_sessions 工具调用。
func (manager *TerminalManager) ListTerminals() string {
	manager.mu.Lock()
	defer manager.mu.Unlock()
	if len(manager.terminals) == 0 {
		return "no live terminals"
	}
	lines := make([]string, 0, len(manager.terminals))
	for termID, liveTerminal := range manager.terminals {
		liveTerminal.mu.Lock()
		status := "running"
		if liveTerminal.closed {
			status = "closed"
		}
		lines = append(lines, fmt.Sprintf("%s\t%s\t%s\t%d bytes", termID, status, liveTerminal.SessionSpec.Host, liveTerminal.scrollback.Len()))
		liveTerminal.mu.Unlock()
	}
	return strings.Join(lines, "\n")
}

// Destroy 主动销毁一条终端（浏览器显式关闭会话或空闲超时）。
func (manager *TerminalManager) Destroy(termID string) {
	manager.mu.Lock()
	liveTerminal, found := manager.terminals[termID]
	store := manager.store
	delete(manager.terminals, termID)
	manager.mu.Unlock()

	// 无论内存里有没有，都从持久化列表删除：保证"关闭会话"在所有浏览器一致生效。
	if store != nil {
		_ = store.Remove(termID)
	}
	if !found {
		return
	}
	liveTerminal.mu.Lock()
	liveTerminal.closed = true
	if liveTerminal.idleTimer != nil {
		liveTerminal.idleTimer.Stop()
	}
	liveTerminal.mu.Unlock()
	liveTerminal.kill()
}

// ListStoredSessions 返回持久化的会话列表，供 HTTP API 给所有浏览器共享。
// 与 ListTerminals（内存存活列表）不同：这里即使服务重启后也能列出已保存的连接。
func (manager *TerminalManager) ListStoredSessions() []sessionstore.StoredSession {
	manager.mu.Lock()
	store := manager.store
	manager.mu.Unlock()
	if store == nil {
		return []sessionstore.StoredSession{}
	}
	return store.List()
}

// pump 持续读取 SSH 输出：写入滚动缓冲，并推给当前附着的浏览器。
// 缓冲采用"满了就丢弃最老一半"的策略，避免高频输出时来回裁剪。
func (liveTerminal *LiveTerminal) pump(stdoutReader interface{ Read([]byte) (int, error) }, scrollbackCap int) {
	readBuffer := make([]byte, config.ReadChunkBytes)
	for {
		bytesRead, readErr := stdoutReader.Read(readBuffer)
		if bytesRead > 0 {
			chunk := readBuffer[:bytesRead]
			liveTerminal.record(chunk, scrollbackCap)
			liveTerminal.broadcast(chunk)
			// 输出旁路喂给轨迹收集器；录制关闭时是空操作。
			liveTerminal.collector.onOutput(chunk)
		}
		if readErr != nil {
			liveTerminal.kill()
			return
		}
	}
}

// record 把新输出追加进滚动缓冲，超限时裁掉最老的一半。
func (liveTerminal *LiveTerminal) record(chunk []byte, scrollbackCap int) {
	liveTerminal.mu.Lock()
	defer liveTerminal.mu.Unlock()
	liveTerminal.scrollback.Write(chunk)
	if liveTerminal.scrollback.Len() > scrollbackCap {
		overflow := liveTerminal.scrollback.Len() - scrollbackCap
		trimmed := append([]byte(nil), liveTerminal.scrollback.Bytes()[overflow:]...)
		liveTerminal.scrollback.Reset()
		liveTerminal.scrollback.Write(trimmed)
	}
}

// broadcast 把输出推给当前附着的浏览器；没人附着时直接丢弃（缓冲已留存）。
func (liveTerminal *LiveTerminal) broadcast(chunk []byte) {
	liveTerminal.mu.Lock()
	sink := liveTerminal.attachedConn
	liveTerminal.mu.Unlock()
	if sink != nil {
		// 写失败不终止终端：浏览器可能正在断开，下次重连仍可从缓冲回放。
		_ = sink.WriteBytes(chunk)
	}
}

// kill 释放 SSH 连接与 shell。
func (liveTerminal *LiveTerminal) kill() {
	liveTerminal.mu.Lock()
	if liveTerminal.sshSession != nil {
		_ = liveTerminal.sshSession.Close()
	}
	if liveTerminal.sshClient != nil {
		_ = liveTerminal.sshClient.Close()
	}
	liveTerminal.mu.Unlock()
}
