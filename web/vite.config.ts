import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

// 用 Vite 自己的 loadEnv 读配置，避免依赖 process 与 @types/node。
// /api 走同源相对地址，开发态由 Vite 转发到后端；生产由网关同源托管。

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", "WSSH_");
  const backendOrigin = env.WSSH_BACKEND_ORIGIN || "http://127.0.0.1:8080";
  const wsProxy = {
    target: backendOrigin.replace(/^http/, "ws"),
    ws: true,
    changeOrigin: true,
  } as const;
  const httpProxy = {
    target: backendOrigin,
    changeOrigin: true,
  } as const;
  return {
    plugins: [react()],
    server: {
      proxy: {
        "/api/term/ws": wsProxy,
        "/api": httpProxy,
      },
    },
  };
});
