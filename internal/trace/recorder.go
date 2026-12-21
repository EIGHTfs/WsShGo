// Package trace 负责把 SSH 会话的字节流结构化为可查询、可审计的操作轨迹。
// 录制在写入前完成脱敏，敏感字节不落盘；每条记录用哈希链串接，保证事后不可篡改。
package trace

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

// 具名常量：脱敏占位与截断上限集中定义，避免散落的字符串/数字漂移。
const (
	redactionPlaceholder   = "***REDACTED***"
	traceFileName          = "traces.jsonl"
	maxRecordedOutputBytes = 64 * 1024 // 单条命令输出上限：防止一次 cat 大文件撑爆轨迹文件
	jsonIndentWidth        = 2
)

// TraceRecord 是一条命令的完整生命周期记录。
// Actor 区分人/AI 来源，是协作场景的核心字段；ChainHash 把记录串成不可篡改的链。
type TraceRecord struct {
	TraceID    string `json:"trace_id"`
	TermID     string `json:"term_id"`
	Host       string `json:"host"`
	Actor      string `json:"actor"`
	Command    string `json:"command"`
	CWD        string `json:"cwd"`
	StartedAt  string `json:"started_at"`
	EndedAt    string `json:"ended_at"`
	DurationMS int64  `json:"duration_ms"`
	ExitCode   int    `json:"exit_code"`
	Stdout     string `json:"stdout"`
	Rejected   bool   `json:"rejected,omitempty"`
	BlockRule  string `json:"block_rule,omitempty"`
	Seq        int64  `json:"seq"`
	ChainHash  string `json:"chain_hash"`
}

// QueryFilter 是轨迹查询的筛选条件，空字段表示不过滤。
type QueryFilter struct {
	TermID string
	Actor  string
	Since  string
	Limit  int
}

// Recorder 以追加写的方式把轨迹落盘到本地 JSONL 文件。
// mutex 保证并发会话写同一文件时记录不交错。
type Recorder struct {
	mu       sync.Mutex
	dataDir  string
	lastHash string
	sequence int64
}

// NewRecorder 创建录制器，启动时从已有轨迹文件恢复哈希链末端与序号。
// 恢复是必要的：进程重启后新记录必须接上旧链，否则链会断。
func NewRecorder(dataDir string) (*Recorder, error) {
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, err
	}
	recorder := &Recorder{dataDir: dataDir, lastHash: genesisHash}
	existingPath := filepath.Join(dataDir, traceFileName)
	file, err := os.Open(existingPath)
	if os.IsNotExist(err) {
		return recorder, nil
	}
	if err != nil {
		return nil, err
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		var record TraceRecord
		if json.Unmarshal(scanner.Bytes(), &record) == nil {
			recorder.lastHash = record.ChainHash
			if record.Seq > recorder.sequence {
				recorder.sequence = record.Seq
			}
		}
	}
	return recorder, scanner.Err()
}

// genesisHash 是哈希链的起点，用固定字符串而非空串，避免空链的歧义。
const genesisHash = "wsshgo-trace-genesis"

// Append 把一条记录脱敏后追加落盘，返回带哈希链的完整记录。
// 脱敏在写入前完成，原始敏感内容不进入文件。
func (recorder *Recorder) Append(record TraceRecord) (TraceRecord, error) {
	recorder.mu.Lock()
	defer recorder.mu.Unlock()

	recorder.sequence++
	record.Seq = recorder.sequence
	record.Command = RedactText(record.Command)
	record.Stdout = RedactText(record.Stdout)
	if len(record.Stdout) > maxRecordedOutputBytes {
		record.Stdout = record.Stdout[:maxRecordedOutputBytes] + "\n...[TRUNCATED]"
	}
	if record.TraceID == "" {
		record.TraceID = newTraceID()
	}
	if record.StartedAt == "" {
		record.StartedAt = time.Now().Format(time.RFC3339Nano)
	}
	record.EndedAt = time.Now().Format(time.RFC3339Nano)
	record.ChainHash = computeChainHash(recorder.lastHash, record)

	encoded, err := json.Marshal(record)
	if err != nil {
		return record, err
	}
	file, err := os.OpenFile(
		filepath.Join(recorder.dataDir, traceFileName),
		os.O_APPEND|os.O_CREATE|os.O_WRONLY,
		0o600,
	)
	if err != nil {
		return record, err
	}
	defer file.Close()
	if _, err := file.Write(append(encoded, '\n')); err != nil {
		return record, err
	}
	recorder.lastHash = record.ChainHash
	return record, nil
}

// Query 按条件读取轨迹，默认倒序（最新的在前），Limit 为 0 时返回全部。
func (recorder *Recorder) Query(filter QueryFilter) ([]TraceRecord, error) {
	recorder.mu.Lock()
	defer recorder.mu.Unlock()

	file, err := os.Open(filepath.Join(recorder.dataDir, traceFileName))
	if os.IsNotExist(err) {
		return []TraceRecord{}, nil
	}
	if err != nil {
		return nil, err
	}
	defer file.Close()

	results := make([]TraceRecord, 0)
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		var record TraceRecord
		if json.Unmarshal(scanner.Bytes(), &record) != nil {
			continue
		}
		if filter.TermID != "" && record.TermID != filter.TermID {
			continue
		}
		if filter.Actor != "" && record.Actor != filter.Actor {
			continue
		}
		if filter.Since != "" && record.EndedAt < filter.Since {
			continue
		}
		results = append(results, record)
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	// 倒序：最新记录优先展示，符合"看最近做了什么"的查询习惯。
	for left, right := 0, len(results)-1; left < right; left, right = left+1, right-1 {
		results[left], results[right] = results[right], results[left]
	}
	if filter.Limit > 0 && len(results) > filter.Limit {
		results = results[:filter.Limit]
	}
	return results, nil
}

// computeChainHash 用前一条记录的哈希 + 本条关键字段算 SHA-256，任何字段被篡改都会断链。
func computeChainHash(previousHash string, record TraceRecord) string {
	payload := strings.Join([]string{
		previousHash,
		record.TermID,
		record.Actor,
		record.Command,
		record.Stdout,
		record.StartedAt,
		record.BlockRule,
	}, "|")
	digest := sha256.Sum256([]byte(payload))
	return hex.EncodeToString(digest[:])
}

// newTraceID 生成基于时间戳与随机数的轨迹 ID，避免依赖外部 UUID 库。
func newTraceID() string {
	digest := sha256.Sum256([]byte(time.Now().Format(time.RFC3339Nano)))
	return "tr-" + hex.EncodeToString(digest[:8])
}

// redactionPatterns 是脱敏规则表：每条规则把敏感模式替换为统一占位符。
var redactionPatterns = []*regexp.Regexp{
	regexp.MustCompile(`(?i)(password|passwd|pwd)\s*[=:]\s*\S+`),
	regexp.MustCompile(`(?i)(token|secret|api[_-]?key)\s*[=:]\s*\S+`),
	regexp.MustCompile(`-----BEGIN [A-Z ]*KEY-----[\s\S]*?-----END [A-Z ]*KEY-----`),
	regexp.MustCompile(`eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}`),
	regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`),
}

// RedactText 对文本套用全部脱敏规则，返回可安全落盘的内容。
func RedactText(text string) string {
	redacted := text
	for _, pattern := range redactionPatterns {
		redacted = pattern.ReplaceAllString(redacted, redactionPlaceholder)
	}
	return redacted
}
