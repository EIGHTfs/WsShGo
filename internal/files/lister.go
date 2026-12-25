// Package files 提供目标主机的文件浏览能力。
// 当前只做只读列目录；下载/上传后续按需在同一模块内新增函数，不影响已有调用方。
package files

import (
	"fmt"
	"path"
	"strconv"
	"strings"

	"golang.org/x/crypto/ssh"

	"wsshgo/internal/sshsvc"
)

// Entry 是一个目录项。
type Entry struct {
	Name     string `json:"name"`
	Type     string `json:"type"` // dir / file / link / other
	Size     uint64 `json:"size_bytes"`
	Mode     string `json:"mode"`
	Owner    string `json:"owner"`
	Modified string `json:"modified"`
}

// Listing 是一次列目录的结果。
type Listing struct {
	Path    string  `json:"path"`
	Parent  string  `json:"parent"`
	Entries []Entry `json:"entries"`
}

// listCommandTemplate 是列目录命令模板。
// 单引号包裹路径并把内部单引号转义，防止路径里的特殊字符被 shell 解释。
const listCommandTemplate = "LC_ALL=C ls -la -- '%s' 2>/dev/null"

// List 列出目标主机上 path 目录的内容。
// 每次调用新建一条 SSH 连接（与系统信息采集同一模式），不复用持久 PTY 的 client。
func List(spec sshsvc.SessionSpec, targetPath string) (Listing, error) {
	client, err := sshsvc.Dial(spec)
	if err != nil {
		return Listing{}, fmt.Errorf("connect target: %w", err)
	}
	defer client.Close()

	cleanPath := normalizePath(targetPath)
	output, err := runCommand(client, fmt.Sprintf(listCommandTemplate, escapeSingleQuotes(cleanPath)))
	if err != nil {
		return Listing{}, err
	}
	if strings.TrimSpace(output) == "" {
		return Listing{}, fmt.Errorf("目录不存在或无权访问: %s", cleanPath)
	}
	return Listing{Path: cleanPath, Parent: parentPath(cleanPath), Entries: parseLsOutput(output)}, nil
}

// runCommand 在 SSH 连接上执行一条只读命令并返回 stdout。
func runCommand(client *ssh.Client, command string) (string, error) {
	session, err := client.NewSession()
	if err != nil {
		return "", err
	}
	defer session.Close()
	output, err := session.Output(command)
	if err != nil {
		return "", fmt.Errorf("remote command failed: %w", err)
	}
	return string(output), nil
}

// normalizePath 规整路径：保证绝对路径、去掉多余斜杠与结尾斜杠。
func normalizePath(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "/"
	}
	if !strings.HasPrefix(trimmed, "/") {
		trimmed = "/" + trimmed
	}
	cleaned := path.Clean(trimmed)
	if cleaned == "." {
		return "/"
	}
	return cleaned
}

// parentPath 返回上级目录路径；根目录的上级仍是根。
func parentPath(current string) string {
	if current == "/" {
		return "/"
	}
	parent := path.Dir(current)
	if parent == "." {
		return "/"
	}
	return parent
}

// escapeSingleQuotes 把单引号转义成 '\” 形式，供 shell 单引号包裹使用。
func escapeSingleQuotes(raw string) string {
	return strings.ReplaceAll(raw, "'", `'\''`)
}

// parseLsOutput 解析 `ls -la` 输出。
// 前 8 个字段位置固定（权限/链接数/属主/属组/大小/月/日/时间），
// 第 9 个字段起是文件名——这样含空格的文件名不会被拆开。
func parseLsOutput(output string) []Entry {
	entries := make([]Entry, 0, 32)
	for _, line := range strings.Split(output, "\n") {
		fields := strings.Fields(line)
		// 至少要有 9 个字段；`total N` 汇总行只有 2 个，会被跳过。
		if len(fields) < 9 {
			continue
		}
		mode := fields[0]
		// 符号链接形如 "name -> target"，取 " -> " 之前的部分作为名字。
		name := strings.SplitN(strings.Join(fields[8:], " "), " -> ", 2)[0]
		if name == "." || name == ".." {
			continue
		}
		size, err := strconv.ParseUint(fields[4], 10, 64)
		if err != nil {
			size = 0
		}
		entries = append(entries, Entry{
			Name:     name,
			Type:     typeFromMode(mode),
			Size:     size,
			Mode:     mode,
			Owner:    fields[2],
			Modified: strings.Join(fields[5:8], " "),
		})
	}
	// 目录在前、其余按名字排序，符合文件管理器的常规预期。
	sortEntries(entries)
	return entries
}

// typeFromMode 从权限串首字符判断类型。
func typeFromMode(mode string) string {
	if mode == "" {
		return "other"
	}
	switch mode[0] {
	case 'd':
		return "dir"
	case 'l':
		return "link"
	case '-':
		return "file"
	default:
		return "other"
	}
}

// sortEntries 目录优先，同类型按名字不区分大小写排序。
func sortEntries(entries []Entry) {
	for outer := 1; outer < len(entries); outer++ {
		for inner := outer; inner > 0; inner-- {
			current, previous := entries[inner], entries[inner-1]
			currentIsDir := current.Type == "dir"
			previousIsDir := previous.Type == "dir"
			if currentIsDir == previousIsDir {
				if strings.ToLower(current.Name) >= strings.ToLower(previous.Name) {
					break
				}
			} else if !currentIsDir {
				break
			}
			entries[inner], entries[inner-1] = entries[inner-1], entries[inner]
		}
	}
}
