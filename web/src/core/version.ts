// 版本标识：来自部署时生成的 config.js，值取构建产物的 hash（如 Dg28RGOd）。
// API/WS 请求带上 ?v=<hash>，使浏览器缓存与构建版本绑定，重构建后必然拉新数据。
declare global {
  interface Window {
    __WEBSSH_CONFIG__?: { apiBase?: string; version?: string };
  }
}

const runtimeConfig = typeof window !== "undefined" ? window.__WEBSSH_CONFIG__ : undefined;

// 没有注入版本时用 "dev" 兜底（开发模式）。
export const APP_VERSION = runtimeConfig?.version || "dev";

// 给 URL 附加版本参数；调用方传的 URL 可以已有查询串。
export function withVersion(url: string): string {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}v=${encodeURIComponent(APP_VERSION)}`;
}
