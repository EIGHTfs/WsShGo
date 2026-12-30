package httpapi

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"wsshgo/internal/prefs"
)

// 上传允许的扩展名与对应 Content-Type，白名单校验防上传可执行文件。
var allowedFontExtensions = map[string]string{
	".woff2": "font/woff2",
	".woff":  "font/woff",
	".ttf":   "font/ttf",
	".otf":   "font/otf",
}
var allowedImageExtensions = map[string]string{
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif":  "image/gif",
}

// handleGetPrefs 读取外观偏好（前端启动时消费，据此渲染设置面板与终端）。
func (router *Router) handleGetPrefs(responseWriter http.ResponseWriter, request *http.Request) {
	if !router.authorizeRequest(request, tokenFromRequest(request)) {
		writeJSON(responseWriter, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	if router.prefsStore == nil {
		writeJSON(responseWriter, http.StatusOK, prefs.Default())
		return
	}
	writeJSON(responseWriter, http.StatusOK, router.prefsStore.Load())
}

// handlePutPrefs 保存外观偏好；数值范围在 Store.Save 内钳制，未知枚举退回默认。
func (router *Router) handlePutPrefs(responseWriter http.ResponseWriter, request *http.Request) {
	if !router.authorizeRequest(request, tokenFromRequest(request)) {
		writeJSON(responseWriter, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	if router.prefsStore == nil {
		writeJSON(responseWriter, http.StatusServiceUnavailable, map[string]string{"error": "prefs store not configured"})
		return
	}
	var input prefs.Preferences
	if err := json.NewDecoder(request.Body).Decode(&input); err != nil {
		writeJSON(responseWriter, http.StatusBadRequest, map[string]string{"error": "bad request"})
		return
	}
	saved, err := router.prefsStore.Save(input)
	if err != nil {
		writeJSON(responseWriter, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(responseWriter, http.StatusOK, saved)
}

// handleUploadFont 上传自定义字体文件，返回可供 font_family 引用的资源路径。
func (router *Router) handleUploadFont(responseWriter http.ResponseWriter, request *http.Request) {
	router.handleUpload(responseWriter, request, allowedFontExtensions, router.prefsStore.FontsDir(), "/assets/fonts/")
}

// handleUploadBackground 上传背景图，返回可供 background_image 引用的资源路径。
func (router *Router) handleUploadBackground(responseWriter http.ResponseWriter, request *http.Request) {
	router.handleUpload(responseWriter, request, allowedImageExtensions, router.prefsStore.BackgroundsDir(), "/assets/backgrounds/")
}

// handleUpload 是字体与背景上传的公共实现：鉴权 → 扩展名白名单 → 大小上限 → 随机文件名落盘。
func (router *Router) handleUpload(responseWriter http.ResponseWriter, request *http.Request, allowedExtensions map[string]string, directory string, urlPrefix string) {
	if !router.authorizeRequest(request, tokenFromRequest(request)) {
		writeJSON(responseWriter, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	if router.prefsStore == nil {
		writeJSON(responseWriter, http.StatusServiceUnavailable, map[string]string{"error": "prefs store not configured"})
		return
	}
	if err := request.ParseMultipartForm(prefs.MaxUploadBytes() + 1024*1024); err != nil {
		writeJSON(responseWriter, http.StatusBadRequest, map[string]string{"error": "multipart parse failed"})
		return
	}
	file, header, err := request.FormFile("file")
	if err != nil {
		writeJSON(responseWriter, http.StatusBadRequest, map[string]string{"error": "file field required"})
		return
	}
	defer file.Close()

	originalName := filepath.Base(header.Filename)
	extension := strings.ToLower(filepath.Ext(originalName))
	contentType, allowed := allowedExtensions[extension]
	if !allowed {
		writeJSON(responseWriter, http.StatusBadRequest, map[string]string{"error": "unsupported file type"})
		return
	}
	if header.Size > prefs.MaxUploadBytes() {
		writeJSON(responseWriter, http.StatusRequestEntityTooLarge, map[string]string{"error": "file too large"})
		return
	}
	// 随机文件名避免覆盖已有资源、避免用户文件名里的特殊字符。
	randomBytes := make([]byte, 12)
	if _, err := rand.Read(randomBytes); err != nil {
		writeJSON(responseWriter, http.StatusInternalServerError, map[string]string{"error": "random name failed"})
		return
	}
	storedName := hex.EncodeToString(randomBytes) + extension
	destination := filepath.Join(directory, storedName)
	output, err := createExclusiveFile(destination)
	if err != nil {
		writeJSON(responseWriter, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	defer output.Close()
	if _, err := io.Copy(output, io.LimitReader(file, prefs.MaxUploadBytes())); err != nil {
		writeJSON(responseWriter, http.StatusInternalServerError, map[string]string{"error": "write failed"})
		return
	}
	writeJSON(responseWriter, http.StatusOK, map[string]string{
		"name":         storedName,
		"path":         urlPrefix + storedName,
		"content_type": contentType,
	})
}

// createExclusiveFile 以 0600 创建文件；重复随机名时直接报错（概率极低），不覆盖旧文件。
func createExclusiveFile(path string) (*os.File, error) {
	return os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
}
