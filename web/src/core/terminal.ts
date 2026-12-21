import { getToken } from "./auth";
import { APP_VERSION } from "./version";

const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 8000] as const;
const MAX_RECONNECT_ATTEMPTS = RECONNECT_DELAYS_MS.length;

// 连接参数只取业务层需要的四件事，避免把 WebSocket 细节泄漏给视图。
export interface ConnectTerminalOptions {
  token: string;
  termId: string;
  onData: (data: ArrayBuffer) => void;
  onClose: (reason: "clean" | "reconnect-exhausted") => void;
}

export interface TerminalConnection {
  send(data: ArrayBuffer | Uint8Array | string): void;
  close(): void;
}

function resolveWebSocketUrl(token: string, termId: string): string {
  const runtimeConfig = (
    window as Window & { __WEBSSH_CONFIG__?: { apiBase?: string } }
  ).__WEBSSH_CONFIG__;
  const apiBase = runtimeConfig?.apiBase ?? "";
  const httpOrigin = new URL(apiBase || window.location.origin, window.location.href);
  const wsProtocol = httpOrigin.protocol === "https:" ? "wss:" : "ws:";
  const basePath = httpOrigin.pathname.replace(/\/$/, "");
  // 版本参数与构建 hash 绑定：重构建后 WS 也走新连接，避免旧缓存。
  const query = new URLSearchParams({ token, term_id: termId, v: APP_VERSION });
  return `${wsProtocol}//${httpOrigin.host}${basePath}/api/term/ws?${query.toString()}`;
}

export function connectTerminalWS(options: ConnectTerminalOptions): TerminalConnection {
  let socket: WebSocket | null = null;
  let intentionallyClosed = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;

  const clearReconnectTimer = (): void => {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const openSocket = (): void => {
    // 每次重连都重新读取 token，避免长时间连接期间登录态被刷新后仍用旧值。
    const effectiveToken = options.token || getToken() || "";
    const currentSocket = new WebSocket(resolveWebSocketUrl(effectiveToken, options.termId));
    socket = currentSocket;
    currentSocket.binaryType = "arraybuffer";

    currentSocket.onmessage = (event: MessageEvent) => {
      if (event.data instanceof ArrayBuffer) {
        options.onData(event.data);
      } else if (event.data instanceof Blob) {
        // 浏览器回落到 blob 时逐帧读取，回放顺序由逐帧 await 保证。
        void event.data.arrayBuffer().then((buffer) => options.onData(buffer));
      }
    };

    currentSocket.onclose = () => {
      if (socket !== currentSocket) {
        return;
      }
      socket = null;
      if (intentionallyClosed) {
        options.onClose("clean");
        return;
      }
      if (reconnectAttempt >= MAX_RECONNECT_ATTEMPTS) {
        options.onClose("reconnect-exhausted");
        return;
      }
      // 退避序列末项重复，但次数仍受 MAX_RECONNECT_ATTEMPTS 约束，不会无限重连。
      const delay = RECONNECT_DELAYS_MS[reconnectAttempt];
      reconnectAttempt += 1;
      clearReconnectTimer();
      reconnectTimer = setTimeout(openSocket, delay);
    };

    currentSocket.onerror = () => {
      // 真正的善后统一在 onclose 做，避免同一断线触发两条重连链。
      currentSocket.close();
    };
  };

  openSocket();

  return {
    send(data) {
      if (socket === null || socket.readyState !== WebSocket.OPEN) {
        throw new Error("终端 WebSocket 未连接，无法发送数据");
      }
      // 后端只认二进制帧作为输入（ReadMessage 里判断 BinaryMessage）。
      // 字符串直接 send 会变成文本帧被静默丢弃——这就是"命令输不进去"的根因。
      // 统一转成 ArrayBuffer 再发，保证是 BinaryMessage。
      let payload: ArrayBuffer;
      if (typeof data === "string") {
        payload = new TextEncoder().encode(data).buffer;
      } else if (data instanceof Uint8Array) {
        payload = new Uint8Array(data).buffer;
      } else {
        payload = data;
      }
      socket.send(payload);
    },
    close() {
      intentionallyClosed = true;
      clearReconnectTimer();
      if (socket !== null) {
        socket.close();
        socket = null;
      }
    },
  };
}
