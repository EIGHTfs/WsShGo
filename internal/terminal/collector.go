package terminal

import (
	"strings"
	"sync"
	"time"

	"wsshgo/internal/trace"
)

// commandCollector 收集"一条命令"的输入与输出，在提示符出现时封口成轨迹记录。
// 它独立于会话逻辑：WriteInput 喂输入、pump 喂输出，两边通过 mutex 协作，互不阻塞。
type commandCollector struct {
	mu         sync.Mutex
	recorder   *trace.Recorder
	termID     string
	host       string
	actor      string
	command    strings.Builder
	output     strings.Builder
	startedAt  time.Time
	collecting bool
}

// newCommandCollector 创建收集器；recorder 为 nil 时全部方法变成空操作（录制关闭）。
func newCommandCollector(recorder *trace.Recorder, termID string, host string) *commandCollector {
	return &commandCollector{recorder: recorder, termID: termID, host: host}
}

// onInput 收一条输入。回车/换行表示命令提交，标记一条新命令开始。
// AI 通过 MCP 的 send_input 一次就是一条完整命令，天然是边界。
func (collector *commandCollector) onInput(payload []byte, actor string) {
	if collector == nil || collector.recorder == nil {
		return
	}
	text := string(payload)
	collector.mu.Lock()
	defer collector.mu.Unlock()
	if !strings.ContainsAny(text, "\r\n") {
		return
	}
	// 一条新命令开始：把输入里的命令文本记下来（去掉控制字符与回车）。
	commandText := strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(text, "\r", ""), "\n", ""))
	if commandText == "" {
		return
	}
	collector.finalizeLocked()
	collector.command.Reset()
	collector.output.Reset()
	collector.command.WriteString(commandText)
	collector.actor = actor
	collector.startedAt = time.Now()
	collector.collecting = true
}

// onOutput 收一段输出，累积到当前命令；检测到提示符则封口。
func (collector *commandCollector) onOutput(chunk []byte) {
	if collector == nil || collector.recorder == nil {
		return
	}
	collector.mu.Lock()
	defer collector.mu.Unlock()
	if !collector.collecting {
		return
	}
	collector.output.Write(chunk)
	if looksLikePrompt(collector.output.String()) {
		collector.finalizeLocked()
	}
}

// finalizeLocked 把当前累积的命令与输出落盘成轨迹记录；调用方必须持有 mutex。
func (collector *commandCollector) finalizeLocked() {
	if !collector.collecting {
		return
	}
	collector.collecting = false
	record := trace.TraceRecord{
		TermID:    collector.termID,
		Host:      collector.host,
		Actor:     collector.actor,
		Command:   collector.command.String(),
		Stdout:    collector.output.String(),
		StartedAt: collector.startedAt.Format(time.RFC3339Nano),
		ExitCode:  0,
	}
	if _, err := collector.recorder.Append(record); err != nil {
		return
	}
}

// promptSuffixes 是常见 shell 提示符的结尾特征，用于识别"命令执行完毕"。
// 覆盖 bash/zsh/sh 的常见形态；自定义提示符可能漏检，录制 PoC 阶段可接受。
var promptSuffixes = []string{"# ", "$ ", "% ", "❯ "}

// looksLikePrompt 判断输出末尾是否像一个 shell 提示符。
// 只看最后 80 字符，避免长输出全文扫描。
func looksLikePrompt(output string) bool {
	tail := output
	if len(tail) > promptTailBytes {
		tail = tail[len(tail)-promptTailBytes:]
	}
	trimmed := strings.TrimRight(tail, " \t\r\n")
	for _, suffix := range promptSuffixes {
		if strings.HasSuffix(trimmed, strings.TrimSpace(suffix)) {
			return true
		}
	}
	return false
}

const promptTailBytes = 80
