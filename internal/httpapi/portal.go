package httpapi

import (
	"net"
	"net/http"
	"net/url"
	"path"
	"strings"
)

const (
	// portalCookieName 是「经门户自动登录过」的标记 cookie，不是 API 鉴权凭据：
	// 鉴权仍走前端 localStorage 里的令牌（Authorization: Bearer …）。
	// 设了它，文档导航就不会每次都被 302 带一遍令牌（地址栏不反复闪现 token）。
	portalCookieName = "wsshgo_portal"

	// portalTokenQueryKey 是自动登录时令牌放在 URL 上的参数名，与前端启动读取的一致。
	portalTokenQueryKey = "token"
)

// portalAssetExtensions 是静态资源扩展名：它们不参与入口收敛。
// 参考项目踩过的坑：把 302 用在所有 GET 上时，/favicon.svg 这类静态资源也被
// 302 成 HTML 页（浏览器把 HTML 当图标）→ 标签页图标变空白。所以只对文档导航生效。
var portalAssetExtensions = map[string]bool{
	".svg": true, ".png": true, ".ico": true, ".jpg": true, ".jpeg": true,
	".gif": true, ".webp": true, ".avif": true, ".bmp": true,
	".css": true, ".js": true, ".mjs": true, ".json": true, ".map": true,
	".woff": true, ".woff2": true, ".ttf": true, ".otf": true, ".eot": true,
	".txt": true, ".xml": true, ".webmanifest": true,
}

// maybePortalAutoLogin 实现「从群晖套件门户打开时自动携带令牌登录」的入口收敛，
// 对应参考项目打包规范 §9 的请求处理顺序：
//
//	⓪ 局域网校验：非局域网来源不做自动跳转（仍可手动粘贴令牌登录）
//	① URL 自带当次令牌 → 放行（并顺手种下「已自动登录过」cookie）
//	② URL 带的是陈旧令牌 → 302 换成当次令牌（防门户入口缓存旧地址）
//	③ 已带有效 cookie → 放行（认证过一次不再重复跳转）
//	④ 无 cookie 无令牌 → 302 到带当次令牌的 URL
//
// 只有文档级导航（地址栏 / 新标签页 / iframe 首次加载）参与收敛，
// 页面内 XHR、WebSocket 握手、静态资源一律放行。
// 返回 true 表示请求已处理完（302），调用方不再继续托管静态文件。
func (router *Router) maybePortalAutoLogin(responseWriter http.ResponseWriter, request *http.Request) bool {
	if !router.portalAutoLogin || router.authManager == nil {
		return false
	}
	if !isDocumentNavigation(request) || isAssetRequest(request.URL.Path) {
		return false
	}
	if !isLANRemoteAddress(request.RemoteAddr) {
		return false
	}
	currentToken := router.authManager.Token()
	if currentToken == "" {
		return false
	}
	providedToken := request.URL.Query().Get(portalTokenQueryKey)
	if providedToken != "" {
		if providedToken == currentToken {
			router.setPortalCookie(responseWriter)
			// 继续托管 index.html：前端从 URL 读令牌、写入 localStorage、抹掉地址栏参数。
			return false
		}
		// 陈旧令牌：门户入口缓存了上次的地址，直接换成当次令牌。
		redirectWithPortalToken(responseWriter, request, currentToken)
		return true
	}
	if cookie, err := request.Cookie(portalCookieName); err == nil && router.authManager.VerifyPortalCookie(cookie.Value) {
		return false
	}
	redirectWithPortalToken(responseWriter, request, currentToken)
	return true
}

// isDocumentNavigation 判断请求是不是文档级导航。
// Sec-Fetch-Dest 为 document / iframe / frame 时参与；旧浏览器不发该头，
// 退化为「请求 HTML 的 GET/HEAD」。页面内 XHR / fetch 的 destination 是 empty，不参与。
func isDocumentNavigation(request *http.Request) bool {
	if request.Method != http.MethodGet && request.Method != http.MethodHead {
		return false
	}
	if destination := request.Header.Get("Sec-Fetch-Dest"); destination != "" {
		switch destination {
		case "document", "iframe", "frame":
			return true
		default:
			return false
		}
	}
	return strings.Contains(request.Header.Get("Accept"), "text/html")
}

func isAssetRequest(requestPath string) bool {
	return portalAssetExtensions[strings.ToLower(path.Ext(requestPath))]
}

// isLANRemoteAddress 判断来源是否本机或私网地址。
// 门户入口收敛只在局域网内做：公网访问不自动带令牌，仍需手动粘贴。
func isLANRemoteAddress(remoteAddr string) bool {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		host = remoteAddr
	}
	ip := net.ParseIP(host)
	if ip == nil {
		return false
	}
	return ip.IsLoopback() || ip.IsPrivate()
}

// setPortalCookie 标记「这个浏览器已经通过门户自动登录过」。
// SameSite=Lax：DSM 门户是 https、套件是 http，属跨 scheme 顶层导航；
// Strict 会丢 cookie 导致每次打开都重新 302（参考项目实测的无限跳转坑）。
func (router *Router) setPortalCookie(responseWriter http.ResponseWriter) {
	http.SetCookie(responseWriter, &http.Cookie{
		Name:     portalCookieName,
		Value:    router.authManager.PortalCookieValue(),
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
	})
}

// redirectWithPortalToken 302 到同一地址并把令牌换成当次令牌（保留其余 query 参数）。
func redirectWithPortalToken(responseWriter http.ResponseWriter, request *http.Request, token string) {
	target, err := url.Parse(request.URL.String())
	if err != nil {
		return
	}
	query := target.Query()
	query.Set(portalTokenQueryKey, token)
	target.RawQuery = query.Encode()
	responseWriter.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
	http.Redirect(responseWriter, request, target.String(), http.StatusFound)
}
