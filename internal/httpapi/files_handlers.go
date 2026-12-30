// 文件管理 HTTP 处理：读取文本、下载、新建目录/文件、重命名、删除。
// 每个接口都要求 Bearer 令牌 + term_id，并通过 sessionstore 的凭据新建 SSH 连接。
package httpapi

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"wsshgo/internal/files"
	"wsshgo/internal/sshsvc"
)

// maxUploadBytes 是单次上传请求的大小上限（1GB），防止无限流写满磁盘。
const maxUploadBytes = 1 << 30

// authorizeFileRequest 校验令牌并按 term_id 解析目标会话；失败时已写好响应。
func (router *Router) authorizeFileRequest(responseWriter http.ResponseWriter, request *http.Request) (sshsvc.SessionSpec, bool) {
	if !router.authorizeRequest(request, tokenFromRequest(request)) {
		writeJSON(responseWriter, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return sshsvc.SessionSpec{}, false
	}
	termID := request.URL.Query().Get("term_id")
	if termID == "" {
		writeJSON(responseWriter, http.StatusBadRequest, map[string]string{"error": "term_id required"})
		return sshsvc.SessionSpec{}, false
	}
	spec, err := router.findSessionSpec(termID)
	if err != nil {
		writeJSON(responseWriter, http.StatusNotFound, map[string]string{"error": err.Error()})
		return sshsvc.SessionSpec{}, false
	}
	return spec, true
}

// dialFileClient 建立 SSH 文件操作连接；失败时已写好响应。
func (router *Router) dialFileClient(responseWriter http.ResponseWriter, request *http.Request) (*files.Client, bool) {
	spec, ok := router.authorizeFileRequest(responseWriter, request)
	if !ok {
		return nil, false
	}
	client, err := files.Dial(spec)
	if err != nil {
		writeJSON(responseWriter, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return nil, false
	}
	return client, true
}

// requirePathParam 取必填的 path 查询参数；缺失时已写好响应。
func requirePathParam(responseWriter http.ResponseWriter, request *http.Request) (string, bool) {
	value := request.URL.Query().Get("path")
	if value == "" {
		writeJSON(responseWriter, http.StatusBadRequest, map[string]string{"error": "path required"})
		return "", false
	}
	return value, true
}

// handleReadFileContent 读取文本文件内容（GET /api/files/content）。
func (router *Router) handleReadFileContent(responseWriter http.ResponseWriter, request *http.Request) {
	client, ok := router.dialFileClient(responseWriter, request)
	if !ok {
		return
	}
	defer client.Close()
	filePath, ok := requirePathParam(responseWriter, request)
	if !ok {
		return
	}
	result, err := client.ReadText(filePath)
	if err != nil {
		writeJSON(responseWriter, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(responseWriter, http.StatusOK, result)
}

// handleDownloadFile 流式下载文件或目录（目录打 tar.gz）（GET /api/files/download）。
func (router *Router) handleDownloadFile(responseWriter http.ResponseWriter, request *http.Request) {
	client, ok := router.dialFileClient(responseWriter, request)
	if !ok {
		return
	}
	defer client.Close()
	filePath, ok := requirePathParam(responseWriter, request)
	if !ok {
		return
	}
	plan, err := client.PlanDownload(filePath)
	if err != nil {
		writeJSON(responseWriter, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	responseWriter.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename*=UTF-8''%s", url.PathEscape(plan.Name)))
	if plan.IsDir {
		responseWriter.Header().Set("Content-Type", "application/gzip")
	} else {
		responseWriter.Header().Set("Content-Type", "application/octet-stream")
		if plan.Size >= 0 {
			responseWriter.Header().Set("Content-Length", strconv.FormatInt(plan.Size, 10))
		}
	}
	// 已经开始写响应体后无法再改状态码，失败只能中断连接。
	_ = client.StreamDownload(responseWriter, filePath)
}

// handleMkdir 新建目录（POST /api/files/mkdir）。
func (router *Router) handleMkdir(responseWriter http.ResponseWriter, request *http.Request) {
	client, ok := router.dialFileClient(responseWriter, request)
	if !ok {
		return
	}
	defer client.Close()
	targetPath, ok := requirePathParam(responseWriter, request)
	if !ok {
		return
	}
	if err := client.Mkdir(targetPath); err != nil {
		writeJSON(responseWriter, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(responseWriter, http.StatusOK, map[string]string{"status": "ok"})
}

// handleTouch 新建空文件（POST /api/files/touch）。
func (router *Router) handleTouch(responseWriter http.ResponseWriter, request *http.Request) {
	client, ok := router.dialFileClient(responseWriter, request)
	if !ok {
		return
	}
	defer client.Close()
	targetPath, ok := requirePathParam(responseWriter, request)
	if !ok {
		return
	}
	if err := client.Touch(targetPath); err != nil {
		writeJSON(responseWriter, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(responseWriter, http.StatusOK, map[string]string{"status": "ok"})
}

// handleRename 重命名或移动文件/目录（POST /api/files/rename）。
func (router *Router) handleRename(responseWriter http.ResponseWriter, request *http.Request) {
	client, ok := router.dialFileClient(responseWriter, request)
	if !ok {
		return
	}
	defer client.Close()
	oldPath := request.URL.Query().Get("old_path")
	newPath := request.URL.Query().Get("new_path")
	if oldPath == "" || newPath == "" {
		writeJSON(responseWriter, http.StatusBadRequest, map[string]string{"error": "old_path and new_path required"})
		return
	}
	if err := client.Rename(oldPath, newPath); err != nil {
		writeJSON(responseWriter, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(responseWriter, http.StatusOK, map[string]string{"status": "ok"})
}

// handleDeleteFile 递归删除文件或目录（DELETE /api/files）。
func (router *Router) handleDeleteFile(responseWriter http.ResponseWriter, request *http.Request) {
	client, ok := router.dialFileClient(responseWriter, request)
	if !ok {
		return
	}
	defer client.Close()
	targetPath, ok := requirePathParam(responseWriter, request)
	if !ok {
		return
	}
	if err := client.Remove(targetPath); err != nil {
		writeJSON(responseWriter, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(responseWriter, http.StatusOK, map[string]string{"status": "ok"})
}

// handleWriteFileContent 写入文本文件内容（PUT /api/files/content）。
func (router *Router) handleWriteFileContent(responseWriter http.ResponseWriter, request *http.Request) {
	client, ok := router.dialFileClient(responseWriter, request)
	if !ok {
		return
	}
	defer client.Close()
	filePath, ok := requirePathParam(responseWriter, request)
	if !ok {
		return
	}
	payload := struct {
		Content string `json:"content"`
	}{}
	limitedBody := http.MaxBytesReader(responseWriter, request.Body, files.MaxTextBytes+4096)
	if err := json.NewDecoder(limitedBody).Decode(&payload); err != nil {
		writeJSON(responseWriter, http.StatusBadRequest, map[string]string{"error": "请求体不是合法 JSON 或内容过大"})
		return
	}
	if err := client.WriteText(filePath, payload.Content); err != nil {
		writeJSON(responseWriter, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(responseWriter, http.StatusOK, map[string]string{"status": "ok"})
}

// handleChmod 修改文件权限（POST /api/files/chmod）。
func (router *Router) handleChmod(responseWriter http.ResponseWriter, request *http.Request) {
	client, ok := router.dialFileClient(responseWriter, request)
	if !ok {
		return
	}
	defer client.Close()
	targetPath, ok := requirePathParam(responseWriter, request)
	if !ok {
		return
	}
	mode := request.URL.Query().Get("mode")
	if mode == "" {
		writeJSON(responseWriter, http.StatusBadRequest, map[string]string{"error": "mode required"})
		return
	}
	recursiveValue := strings.ToLower(request.URL.Query().Get("recursive"))
	recursive := recursiveValue == "1" || recursiveValue == "true"
	if err := client.Chmod(targetPath, mode, recursive); err != nil {
		writeJSON(responseWriter, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(responseWriter, http.StatusOK, map[string]string{"status": "ok"})
}

// handleUploadFile 上传一个或多个文件到目标目录（POST /api/files/upload）。
// 支持一个 multipart 请求里带多个 file 字段；逐个流式写入，不收进内存。
func (router *Router) handleUploadFile(responseWriter http.ResponseWriter, request *http.Request) {
	client, ok := router.dialFileClient(responseWriter, request)
	if !ok {
		return
	}
	defer client.Close()
	directoryPath, ok := requirePathParam(responseWriter, request)
	if !ok {
		return
	}
	request.Body = http.MaxBytesReader(responseWriter, request.Body, maxUploadBytes)
	multipartReader, err := request.MultipartReader()
	if err != nil {
		writeJSON(responseWriter, http.StatusBadRequest, map[string]string{"error": "需要 multipart/form-data 上传"})
		return
	}
	uploaded := 0
	failures := make([]string, 0)
	for {
		part, nextErr := multipartReader.NextPart()
		if nextErr == io.EOF {
			break
		}
		if nextErr != nil {
			failures = append(failures, "读取上传流失败: "+nextErr.Error())
			break
		}
		if part.FormName() != "file" {
			_ = part.Close()
			continue
		}
		name := part.FileName()
		if uploadErr := client.UploadFile(directoryPath, name, part); uploadErr != nil {
			failures = append(failures, name+": "+uploadErr.Error())
		} else {
			uploaded++
		}
		_ = part.Close()
	}
	writeJSON(responseWriter, http.StatusOK, map[string]interface{}{
		"uploaded": uploaded,
		"failed":   len(failures),
		"errors":   failures,
	})
}

// handleUploadArchive 上传归档并解压到目标目录（POST /api/files/upload-archive）。
func (router *Router) handleUploadArchive(responseWriter http.ResponseWriter, request *http.Request) {
	client, ok := router.dialFileClient(responseWriter, request)
	if !ok {
		return
	}
	defer client.Close()
	directoryPath, ok := requirePathParam(responseWriter, request)
	if !ok {
		return
	}
	request.Body = http.MaxBytesReader(responseWriter, request.Body, maxUploadBytes)
	multipartReader, err := request.MultipartReader()
	if err != nil {
		writeJSON(responseWriter, http.StatusBadRequest, map[string]string{"error": "需要 multipart/form-data 上传"})
		return
	}
	for {
		part, nextErr := multipartReader.NextPart()
		if nextErr == io.EOF {
			break
		}
		if nextErr != nil {
			writeJSON(responseWriter, http.StatusInternalServerError, map[string]string{"error": nextErr.Error()})
			return
		}
		if part.FormName() != "file" {
			_ = part.Close()
			continue
		}
		name := part.FileName()
		archiveErr := client.UploadArchive(directoryPath, name, part)
		_ = part.Close()
		if archiveErr != nil {
			writeJSON(responseWriter, http.StatusInternalServerError, map[string]string{"error": archiveErr.Error()})
			return
		}
		writeJSON(responseWriter, http.StatusOK, map[string]string{"status": "ok"})
		return
	}
	writeJSON(responseWriter, http.StatusBadRequest, map[string]string{"error": "缺少 file 字段"})
}
