// 文件操作：读取文本、下载、新建目录/文件、重命名、删除。
// 走 SSH exec + 单引号转义（与 List 同一通道），不依赖 SFTP 子系统——
// 群晖 DSM 的 sshd 上 SFTP 子系统一开通道就退出（exit 255），实测不可用。
package files

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"

	"wsshgo/internal/sshsvc"
)

// MaxTextBytes 是文本预览的大小上限：超过后不返回内容，只返回大小。
const MaxTextBytes = 1 << 20

// Client 封装一条 SSH 连接，提供文件操作。
// 每次请求新建连接（与 List、系统采集同一模式），不复用持久 PTY 的 client。
type Client struct {
	sshClient *ssh.Client
}

// Dial 建立 SSH 连接。
func Dial(spec sshsvc.SessionSpec) (*Client, error) {
	sshClient, err := sshsvc.Dial(spec)
	if err != nil {
		return nil, fmt.Errorf("connect target: %w", err)
	}
	return &Client{sshClient: sshClient}, nil
}

// Close 关闭 SSH 连接。
func (client *Client) Close() {
	_ = client.sshClient.Close()
}

// ReadResult 是读取文本文件的结果。
type ReadResult struct {
	Path     string `json:"path"`
	Content  string `json:"content"`
	Size     int64  `json:"size_bytes"`
	TooLarge bool   `json:"too_large"`
	Binary   bool   `json:"binary"`
}

// ReadText 读取文本文件；超过 MaxTextBytes 返回 TooLarge，含 NUL 字节视为二进制返回 Binary。
func (client *Client) ReadText(targetPath string) (ReadResult, error) {
	cleanPath := normalizePath(targetPath)
	result := ReadResult{Path: cleanPath}
	kind, size, err := client.statKind(cleanPath)
	if err != nil {
		return result, err
	}
	if kind == statDirectory {
		return result, fmt.Errorf("目标是目录: %s", cleanPath)
	}
	result.Size = size
	if size > MaxTextBytes {
		result.TooLarge = true
		return result, nil
	}
	content, err := runCommand(client.sshClient, fmt.Sprintf("cat -- %s", quotePath(cleanPath)))
	if err != nil {
		return result, err
	}
	raw := []byte(content)
	if len(raw) > MaxTextBytes {
		result.TooLarge = true
		return result, nil
	}
	if bytes.IndexByte(raw, 0) >= 0 {
		result.Binary = true
		return result, nil
	}
	result.Content = content
	return result, nil
}

// DownloadPlan 描述下载目标的元信息，供 HTTP 层先设置响应头再写流。
type DownloadPlan struct {
	Name  string // 建议下载文件名（目录会加 .tar.gz 后缀）
	IsDir bool
	Size  int64 // 未知时为 -1
}

// PlanDownload 查看下载目标并给出下载文件名。
func (client *Client) PlanDownload(targetPath string) (DownloadPlan, error) {
	cleanPath := normalizePath(targetPath)
	kind, size, err := client.statKind(cleanPath)
	if err != nil {
		return DownloadPlan{}, err
	}
	baseName := path.Base(cleanPath)
	if kind == statDirectory {
		return DownloadPlan{Name: baseName + ".tar.gz", IsDir: true, Size: -1}, nil
	}
	return DownloadPlan{Name: baseName, Size: size}, nil
}

// StreamDownload 把文件内容或目录的 tar.gz 流写入 writer。
// 目录用远端 `tar czf -` 直接流式打包，不在远端落临时文件、也不整包进内存。
func (client *Client) StreamDownload(writer io.Writer, targetPath string) error {
	cleanPath := normalizePath(targetPath)
	plan, err := client.PlanDownload(cleanPath)
	if err != nil {
		return err
	}
	command := fmt.Sprintf("cat -- %s", quotePath(cleanPath))
	if plan.IsDir {
		command = fmt.Sprintf("tar czf - -C %s -- %s", quotePath(path.Dir(cleanPath)), quotePath(path.Base(cleanPath)))
	}
	session, err := client.sshClient.NewSession()
	if err != nil {
		return err
	}
	defer session.Close()
	stdout, err := session.StdoutPipe()
	if err != nil {
		return err
	}
	if err := session.Start(command); err != nil {
		return err
	}
	_, copyErr := io.Copy(writer, stdout)
	waitErr := session.Wait()
	if copyErr != nil {
		return copyErr
	}
	if waitErr != nil {
		return fmt.Errorf("remote command failed: %w", waitErr)
	}
	return nil
}

// Mkdir 递归新建目录（已存在不报错）。
func (client *Client) Mkdir(targetPath string) error {
	cleanPath := normalizePath(targetPath)
	if cleanPath == "/" {
		return fmt.Errorf("根目录已存在")
	}
	_, err := runCommand(client.sshClient, fmt.Sprintf("mkdir -p -- %s", quotePath(cleanPath)))
	return err
}

// Touch 新建空文件；已存在时不截断内容。
func (client *Client) Touch(targetPath string) error {
	cleanPath := normalizePath(targetPath)
	if cleanPath == "/" {
		return fmt.Errorf("路径不能是根目录")
	}
	_, err := runCommand(client.sshClient, fmt.Sprintf("touch -- %s", quotePath(cleanPath)))
	return err
}

// Rename 重命名或移动文件/目录。
func (client *Client) Rename(oldPath string, newPath string) error {
	cleanOld := normalizePath(oldPath)
	cleanNew := normalizePath(newPath)
	if cleanOld == "/" || cleanNew == "/" {
		return fmt.Errorf("不能移动或重命名根目录")
	}
	if cleanOld == cleanNew {
		return nil
	}
	_, err := runCommand(client.sshClient, fmt.Sprintf("mv -- %s %s", quotePath(cleanOld), quotePath(cleanNew)))
	return err
}

// Remove 递归删除文件或目录。
func (client *Client) Remove(targetPath string) error {
	cleanPath := normalizePath(targetPath)
	if err := ensureRemovable(cleanPath); err != nil {
		return err
	}
	_, err := runCommand(client.sshClient, fmt.Sprintf("rm -rf -- %s", quotePath(cleanPath)))
	return err
}

// WriteText 覆盖写入文本文件内容（走 stdin 管道，不把内容拼进命令字符串）。
func (client *Client) WriteText(targetPath string, content string) error {
	cleanPath := normalizePath(targetPath)
	if cleanPath == "/" {
		return fmt.Errorf("路径不能是根目录")
	}
	return client.writeStream(fmt.Sprintf("cat > %s", quotePath(cleanPath)), strings.NewReader(content))
}

// writeStream 在 SSH 上执行命令，把 reader 作为 stdin 写入。
func (client *Client) writeStream(command string, reader io.Reader) error {
	session, err := client.sshClient.NewSession()
	if err != nil {
		return err
	}
	defer session.Close()
	stdin, err := session.StdinPipe()
	if err != nil {
		return err
	}
	if err := session.Start(command); err != nil {
		return err
	}
	_, copyErr := io.Copy(stdin, reader)
	closeErr := stdin.Close()
	waitErr := session.Wait()
	if copyErr != nil {
		return copyErr
	}
	if closeErr != nil {
		return closeErr
	}
	if waitErr != nil {
		return fmt.Errorf("remote command failed: %w", waitErr)
	}
	return nil
}

// octalModePattern 校验权限字符串：只接受 3~4 位八进制数字。
var octalModePattern = regexp.MustCompile(`^[0-7]{3,4}$`)

// Chmod 修改文件权限；recursive 为真时递归。
func (client *Client) Chmod(targetPath string, mode string, recursive bool) error {
	if !octalModePattern.MatchString(mode) {
		return fmt.Errorf("权限格式非法，需为 3~4 位八进制数字: %s", mode)
	}
	cleanPath := normalizePath(targetPath)
	recursiveFlag := ""
	if recursive {
		recursiveFlag = "-R "
	}
	_, err := runCommand(
		client.sshClient,
		fmt.Sprintf("chmod %s-- %s %s", recursiveFlag, mode, quotePath(cleanPath)),
	)
	return err
}

// UploadFile 把 reader 流式写入目录下的指定文件名（不整包进内存）。
func (client *Client) UploadFile(directoryPath string, fileName string, reader io.Reader) error {
	cleanDirectory := normalizePath(directoryPath)
	cleanName := sanitizeFileName(fileName)
	if cleanName == "" {
		return fmt.Errorf("文件名非法: %s", fileName)
	}
	destination := path.Join(cleanDirectory, cleanName)
	// 目标目录可能还不存在：写入前先 mkdir -p，避免 cat 因父目录缺失直接失败。
	if _, err := runCommand(client.sshClient, fmt.Sprintf("mkdir -p -- %s", quotePath(cleanDirectory))); err != nil {
		return err
	}
	return client.writeStream(fmt.Sprintf("cat > %s", quotePath(destination)), reader)
}

// sanitizeFileName 只保留单层文件名：去掉目录部分并拒绝空名/./..。
func sanitizeFileName(name string) string {
	trimmed := strings.TrimSpace(strings.ReplaceAll(name, "\\", "/"))
	if index := strings.LastIndex(trimmed, "/"); index >= 0 {
		trimmed = trimmed[index+1:]
	}
	if trimmed == "" || trimmed == "." || trimmed == ".." {
		return ""
	}
	return trimmed
}

// UploadArchive 上传归档（tar.gz / tgz / zip）到目录并解压，随后删除远端临时文件。
func (client *Client) UploadArchive(directoryPath string, archiveName string, reader io.Reader) error {
	cleanDirectory := normalizePath(directoryPath)
	lowerName := strings.ToLower(archiveName)
	isTar := strings.HasSuffix(lowerName, ".tar.gz") || strings.HasSuffix(lowerName, ".tgz")
	isZip := strings.HasSuffix(lowerName, ".zip")
	if !isTar && !isZip {
		return fmt.Errorf("仅支持 .tar.gz / .tgz / .zip 归档: %s", archiveName)
	}
	tempName := ".wsshgo-upload-" + randomHex(8) + path.Ext(archiveName)
	if err := client.UploadFile(cleanDirectory, tempName, reader); err != nil {
		return err
	}
	tempPath := path.Join(cleanDirectory, tempName)
	cleanup := func() {
		_, _ = runCommand(client.sshClient, fmt.Sprintf("rm -f -- %s", quotePath(tempPath)))
	}
	entries, listError := listArchiveEntries(client, tempPath, isTar)
	if listError != nil {
		cleanup()
		return listError
	}
	// 解压前检查成员路径：拒绝绝对路径与含 .. 的穿越条目（zip-slip）。
	if validateError := validateArchiveEntries(entries); validateError != nil {
		cleanup()
		return validateError
	}
	var extractError error
	if isTar {
		_, extractError = runCommand(client.sshClient, fmt.Sprintf("tar -xzf %s -C %s", quotePath(tempPath), quotePath(cleanDirectory)))
	} else {
		_, extractError = runCommand(client.sshClient, fmt.Sprintf("unzip -q -o %s -d %s", quotePath(tempPath), quotePath(cleanDirectory)))
	}
	cleanup()
	return extractError
}

// listArchiveEntries 列出归档内的成员路径（解压前用于路径穿越校验）。
func listArchiveEntries(client *Client, archivePath string, isTar bool) ([]string, error) {
	command := fmt.Sprintf("unzip -Z1 %s", quotePath(archivePath))
	if isTar {
		command = fmt.Sprintf("tar -tzf %s", quotePath(archivePath))
	}
	output, err := runCommand(client.sshClient, command)
	if err != nil {
		return nil, fmt.Errorf("列出归档内容失败: %w", err)
	}
	entries := make([]string, 0, 32)
	for _, line := range strings.Split(output, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed != "" {
			entries = append(entries, trimmed)
		}
	}
	return entries, nil
}

// validateArchiveEntries 拒绝绝对路径与含 .. 段的成员，防止解压写到目标目录之外。
func validateArchiveEntries(entries []string) error {
	for _, entry := range entries {
		normalized := strings.ReplaceAll(entry, "\\", "/")
		if strings.HasPrefix(normalized, "/") {
			return fmt.Errorf("归档包含绝对路径成员: %s", entry)
		}
		for _, segment := range strings.Split(normalized, "/") {
			if segment == ".." {
				return fmt.Errorf("归档包含路径穿越成员: %s", entry)
			}
		}
	}
	return nil
}

// randomHex 生成 n 字节随机数的十六进制串（归档临时文件名用）。
func randomHex(byteLength int) string {
	buffer := make([]byte, byteLength)
	if _, err := rand.Read(buffer); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 16)
	}
	return hex.EncodeToString(buffer)
}

// pathKind 是 statKind 的探测结果。
type pathKind int

const (
	statMissing pathKind = iota
	statFile
	statDirectory
)

// statKind 用一次 shell 探测判断路径类型与大小（目录大小返回 0）。
func (client *Client) statKind(cleanPath string) (pathKind, int64, error) {
	quoted := quotePath(cleanPath)
	command := fmt.Sprintf(
		`if [ -d %s ]; then echo __DIR__; elif [ -f %s ]; then echo __FILE__; wc -c < %s; else echo __MISSING__; fi`,
		quoted, quoted, quoted,
	)
	output, err := runCommand(client.sshClient, command)
	if err != nil {
		return statMissing, 0, err
	}
	lines := strings.Split(strings.TrimSpace(output), "\n")
	if len(lines) == 0 {
		return statMissing, 0, nil
	}
	switch strings.TrimSpace(lines[0]) {
	case "__DIR__":
		return statDirectory, 0, nil
	case "__FILE__":
		var size int64
		if len(lines) > 1 {
			if parsed, err := strconv.ParseInt(strings.TrimSpace(lines[1]), 10, 64); err == nil {
				size = parsed
			}
		}
		return statFile, size, nil
	default:
		return statMissing, 0, fmt.Errorf("路径不存在: %s", cleanPath)
	}
}

// quotePath 把路径包进 shell 单引号并转义内部单引号，防止特殊字符被 shell 解释。
func quotePath(cleanPath string) string {
	return "'" + escapeSingleQuotes(cleanPath) + "'"
}

// ensureRemovable 拒绝根目录与顶级卷目录，避免在文件管理器里误删整个卷。
func ensureRemovable(cleanPath string) error {
	if cleanPath == "/" {
		return fmt.Errorf("拒绝删除根目录")
	}
	if path.Dir(cleanPath) == "/" && strings.HasPrefix(path.Base(cleanPath), "volume") {
		return fmt.Errorf("拒绝删除卷目录: %s", cleanPath)
	}
	return nil
}
