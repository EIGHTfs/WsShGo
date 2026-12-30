import type {
  TerminalCreateResponse,
  TermCreateRequest,
  SystemStats,
  TraceRecord,
  StoredSession,
  DirectoryListing,
  TextFileResult,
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
// 无令牌也发请求：服务端开启本机回环免令牌时会返回 200，前端据此直接进入。
export async function verifyToken(): Promise<void> {
  const token = getToken();
  const response = await fetch(withVersion(`${API_BASE}/api/auth/verify`), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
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

// 读取文本文件内容（GET /api/files/content）；超限或二进制由后端标记。
export async function getFileContent(termId: string, targetPath: string): Promise<TextFileResult> {
  const parameters = new URLSearchParams({ term_id: termId, path: targetPath });
  return await getAuthenticated<TextFileResult>(`/api/files/content?${parameters.toString()}`);
}

// 对文件执行写操作（mkdir / touch / rename / delete）：统一带令牌发请求。
async function sendFileAction(method: string, path: string, parameters: URLSearchParams): Promise<void> {
  const token = getToken();
  const response = await fetch(withVersion(`${API_BASE}${path}?${parameters.toString()}`), {
    method,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const body = (await response.json()) as { error?: string };
      if (body.error) {
        message = body.error;
      }
    } catch {
      // 响应不是 JSON 时保留状态码。
    }
    throw new Error(message);
  }
}

export async function makeDirectory(termId: string, targetPath: string): Promise<void> {
  await sendFileAction("POST", "/api/files/mkdir", new URLSearchParams({ term_id: termId, path: targetPath }));
}

export async function touchFile(termId: string, targetPath: string): Promise<void> {
  await sendFileAction("POST", "/api/files/touch", new URLSearchParams({ term_id: termId, path: targetPath }));
}

export async function renamePath(termId: string, oldPath: string, newPath: string): Promise<void> {
  await sendFileAction("POST", "/api/files/rename", new URLSearchParams({ term_id: termId, old_path: oldPath, new_path: newPath }));
}

export async function deletePath(termId: string, targetPath: string): Promise<void> {
  await sendFileAction("DELETE", "/api/files", new URLSearchParams({ term_id: termId, path: targetPath }));
}

// 下载文件或目录（目录由后端打 tar.gz）：把响应存成附件并触发浏览器保存。
export async function downloadPath(termId: string, targetPath: string): Promise<void> {
  const token = getToken();
  const parameters = new URLSearchParams({ term_id: termId, path: targetPath });
  const response = await fetch(withVersion(`${API_BASE}/api/files/download?${parameters.toString()}`), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) {
    throw new Error(`download failed: HTTP ${response.status}`);
  }
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  const fileName = match ? decodeURIComponent(match[1]) : "download";
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

// 写入文本文件内容（PUT /api/files/content）。
export async function saveFileContent(termId: string, targetPath: string, content: string): Promise<void> {
  const token = getToken();
  const parameters = new URLSearchParams({ term_id: termId, path: targetPath });
  const response = await fetch(withVersion(`${API_BASE}/api/files/content?${parameters.toString()}`), {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ content }),
  });
  if (!response.ok) {
    throw new Error(`保存失败: HTTP ${response.status}`);
  }
}

// 修改文件权限（POST /api/files/chmod）。
export async function chmodPath(termId: string, targetPath: string, mode: string, recursive: boolean): Promise<void> {
  const parameters = new URLSearchParams({ term_id: termId, path: targetPath, mode, recursive: recursive ? "1" : "0" });
  await sendFileAction("POST", "/api/files/chmod", parameters);
}

// 上传一个或多个文件到指定目录（multipart）。
export async function uploadFiles(
  termId: string,
  directoryPath: string,
  files: File[],
): Promise<{ uploaded: number; failed: number; errors: string[] }> {
  const token = getToken();
  const parameters = new URLSearchParams({ term_id: termId, path: directoryPath });
  const formData = new FormData();
  for (const file of files) {
    formData.append("file", file, file.name);
  }
  const response = await fetch(withVersion(`${API_BASE}/api/files/upload?${parameters.toString()}`), {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: formData,
  });
  if (!response.ok) {
    throw new Error(`upload failed: HTTP ${response.status}`);
  }
  return await response.json();
}

// 上传归档（tar.gz / zip）并解压到指定目录。
export async function uploadArchive(termId: string, directoryPath: string, file: File): Promise<void> {
  const token = getToken();
  const parameters = new URLSearchParams({ term_id: termId, path: directoryPath });
  const formData = new FormData();
  formData.append("file", file, file.name);
  const response = await fetch(withVersion(`${API_BASE}/api/files/upload-archive?${parameters.toString()}`), {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: formData,
  });
  if (!response.ok) {
    throw new Error(`archive upload failed: HTTP ${response.status}`);
  }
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
