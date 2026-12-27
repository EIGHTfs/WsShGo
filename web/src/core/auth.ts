// 访问令牌的本地存取：单用户场景下令牌即唯一凭据，存 localStorage 以便刷新后免重复输入。
const TOKEN_STORAGE_KEY = "wsshgo_token";

export function getToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string): void {
  try {
    window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } catch {
    // 隐私模式下存储不可用时静默降级，当前页面仍可用。
  }
}

export function clearToken(): void {
  try {
    window.localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // 同上。
  }
}

// 门户自动登录：后端在文档导航时 302 到 /?token=<当次令牌>，这里取出令牌写入本地存储，
// 并把地址栏里的令牌抹掉（避免留在历史记录与截图里）。没有该参数时返回 null。
export function consumeTokenFromUrl(): string | null {
  try {
    const currentUrl = new URL(window.location.href);
    const token = currentUrl.searchParams.get("token");
    if (!token) {
      return null;
    }
    currentUrl.searchParams.delete("token");
    window.history.replaceState(null, "", currentUrl.pathname + currentUrl.search + currentUrl.hash);
    return token;
  } catch {
    return null;
  }
}
