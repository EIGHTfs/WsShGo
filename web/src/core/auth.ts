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
