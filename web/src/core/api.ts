import type {
  TerminalCreateResponse,
  TermCreateRequest,
  SystemStats,
  TraceRecord,
  StoredSession,
  DirectoryListing,
  Preferences,
  UploadResponse,
} from "./types";
import { getToken } from "./auth";
import { withVersion } from "./version";

// 运行时配置由 index.html 引入的 /config.js 注入；未注入时走同源相对地址。
const runtimeConfig = (
  window as Window & { __WEBSSH_CONFIG__?: { apiBase?: string } }
).__WEBSSH_CONFIG__;
const API_BASE = runtimeConfig?.apiBase ?? "";

// 所有写接口都靠这里带上的访问令牌通过鉴权。
async function sendJson<TResponse>(method: string, path: string, body: unknown): Promise<TResponse> {
  const token = getToken();
  const response = await fetch(withVersion(`${API_BASE}${path}`), {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`${path} 请求失败: HTTP ${response.status}`);
  }
  return (await response.json()) as TResponse;
}

async function postJson<TResponse>(path: string, body: unknown): Promise<TResponse> {
  return await sendJson<TResponse>("POST", path, body);
}

async function putJson<TResponse>(path: string, body: unknown): Promise<TResponse> {
  return await sendJson<TResponse>("PUT", path, body);
}

// 校验当前令牌是否有效；用于已保存令牌的自动登录判断。
export async function verifyToken(): Promise<void> {
  const token = getToken();
  if (!token) {
    throw new Error("no token");
  }
  const response = await fetch(withVersion(`${API_BASE}/api/auth/verify`), {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    throw new Error("invalid token");
  }
}

// 轮换令牌：必须持有当前有效令牌；成功后旧令牌立即失效。
export async function rotateToken(currentToken?: string): Promise<{ token: string }> {
  const token = currentToken || getToken();
  const response = await fetch(withVersion(`${API_BASE}/api/auth/rotate`), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({}),
  });
  if (!response.ok) {
    throw new Error(`rotate failed: ${response.status}`);
  }
  return await response.json();
}

export async function createTerminal(request: TermCreateRequest): Promise<TerminalCreateResponse> {
  return postJson<TerminalCreateResponse>("/api/term", request);
}

export async function getHealth(): Promise<unknown> {
  const response = await fetch(withVersion(`${API_BASE}/api/health`));
  if (!response.ok) {
    throw new Error(`/api/health 请求失败: HTTP ${response.status}`);
  }
  return response.json();
}

// 带令牌的 GET 请求：系统状态与轨迹查询都需要登录态。
async function getAuthenticated<T>(path: string): Promise<T> {
  const token = getToken();
  const response = await fetch(withVersion(`${API_BASE}${path}`), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) {
    throw new Error(`request failed: HTTP ${response.status}`);
  }
  return await response.json();
}

// 服务端持久化的会话列表：所有浏览器共享，MCP 建的连接前端也能看见。
export async function getTerminals(): Promise<StoredSession[]> {
  const result = await getAuthenticated<{ terms: StoredSession[] }>("/api/terms");
  return result.terms;
}

// 外观偏好：后端 JSON 权威，前端启动时读取、调节时保存。
export async function getPreferences(): Promise<Preferences> {
  return await getAuthenticated<Preferences>("/api/prefs");
}

export async function savePreferences(preferences: Preferences): Promise<Preferences> {
  return await putJson<Preferences>("/api/prefs", preferences);
}

// 上传字体或背景图；kind 决定服务端目录与扩展名白名单。
export async function uploadAsset(kind: "font" | "background", file: File): Promise<UploadResponse> {
  const formData = new FormData();
  formData.append("file", file);
  const response = await fetch(withVersion(`${API_BASE}/api/upload/${kind}`), {
    method: "POST",
    headers: { Authorization: `Bearer ${getToken() ?? ""}` },
    body: formData,
  });
  if (!response.ok) {
    throw new Error(`upload failed: ${response.status}`);
  }
  return await response.json();
}

// 列目标主机目录：文件管理只用它浏览，路径与条目都由后端解析。
export async function getFiles(termId: string, targetPath: string): Promise<DirectoryListing> {
  const parameters = new URLSearchParams({ term_id: termId, path: targetPath });
  return await getAuthenticated<DirectoryListing>(`/api/files?${parameters.toString()}`);
}

// 系统状态：不传 term_id 取网关本机（初始页），传了取目标主机（连接后）。
// 前端只消费，数据源由后端按 term_id 分流。
export async function getSystemStats(termId?: string): Promise<SystemStats> {
  const parameters = new URLSearchParams();
  if (termId) {
    parameters.set("term_id", termId);
  }
  const suffix = parameters.toString() ? `?${parameters.toString()}` : "";
  return await getAuthenticated<SystemStats>(`/api/system/stats${suffix}`);
}

// 查询 SSH 操作轨迹，支持按会话与 actor 过滤。
export async function getTraces(termId: string, actor: string): Promise<TraceRecord[]> {
  const parameters = new URLSearchParams();
  if (termId) {
    parameters.set("term_id", termId);
  }
  if (actor) {
    parameters.set("actor", actor);
  }
  parameters.set("limit", "200");
  const result = await getAuthenticated<{ traces: TraceRecord[] }>(`/api/traces?${parameters.toString()}`);
  return result.traces;
}
