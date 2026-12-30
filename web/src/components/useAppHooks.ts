import { useCallback, useEffect, useState, type RefObject } from "react";
import { createTerminal, getPreferences, getTerminals, rotateToken, verifyToken } from "../core/api";
import { applyPreferencesToRoot } from "../core/appearance";
import { clearToken, getToken, setToken } from "../core/auth";
import type { Preferences, SessionSpec, StoredSession, TermCreateRequest } from "../core/types";
import type { ConnectionSubmitDetail } from "./ConnectionDialog";

const SESSIONS_REFRESH_MS = 2000;
const TERMINAL_COLUMNS = 80;
const TERMINAL_ROWS = 24;
const DEFAULT_TERM = "xterm-256color";
const EMPTY_PRIVATE_KEY_PATH = "";

// 后端偏好还没取到时的兜底外观；与后端默认值保持一致。
const FALLBACK_PREFERENCES: Preferences = {
  font_family: "JetBrains Mono",
  font_size: 14,
  line_height: 1.2,
  background_mode: "solid",
  background_image: "",
  background_blur: 0,
  background_opacity: 1.0,
  background_overlay: 0,
  text_color: "",
  text_color_override_ansi: false,
  text_stroke_enabled: false,
  text_stroke_color: "#000000",
  text_stroke_width: 1,
  touch_keybar_mode: "auto",
};

type SessionEntry = StoredSession;
type LoginSubmitDetail = { token: string };

function normalizeConnectionDetail(detail: ConnectionSubmitDetail): SessionSpec {
  return {
    host: detail.host ?? "",
    port: detail.port ?? 22,
    username: detail.username ?? "",
    password: detail.authType === "password" ? detail.password ?? "" : EMPTY_PRIVATE_KEY_PATH,
    private_key_path: detail.authType === "password" ? EMPTY_PRIVATE_KEY_PATH : detail.privateKeyPath ?? EMPTY_PRIVATE_KEY_PATH,
    term: DEFAULT_TERM,
  };
}

// 会话列表全部来自后端 API，前端只消费；轮询用于感知 MCP 或其它浏览器新建的会话。
export function useSessionList(isAuthenticated: boolean) {
  const [sessions, setSessions] = useState<SessionEntry[]>([]);
  const [activeTermId, setActiveTermId] = useState<string | null>(null);
  useEffect(() => {
    if (!isAuthenticated) return;
    let active = true;
    const refresh = () => {
      getTerminals()
        .then((terms) => {
          if (!active) return;
          setSessions(terms);
          setActiveTermId((current) => (current && terms.some((term) => term.term_id === current) ? current : terms[0]?.term_id ?? null));
        })
        .catch(() => {});
    };
    refresh();
    const timer = window.setInterval(refresh, SESSIONS_REFRESH_MS);
    return () => { active = false; window.clearInterval(timer); };
  }, [isAuthenticated]);
  return { sessions, activeTermId, setActiveTermId };
}

// 外观偏好来自后端 JSON；调节时先更新本地预览，SettingsPanel 防抖写回后端。
export function usePreferences(isAuthenticated: boolean) {
  const [preferences, setPreferences] = useState<Preferences | null>(null);
  // 登录后拉取偏好并写入 CSS 变量；未登录时不请求以免 401。
  useEffect(() => {
    if (!isAuthenticated) return;
    getPreferences()
      .then((loaded) => {
        setPreferences(loaded);
        applyPreferencesToRoot(loaded);
      })
      .catch(() => {
        // 读取失败时保持默认外观，不阻塞界面。
      });
  }, [isAuthenticated]);
  const handlePreferencesChange = useCallback((next: Preferences) => {
    setPreferences(next);
    applyPreferencesToRoot(next);
  }, []);
  return { activePreferences: preferences ?? FALLBACK_PREFERENCES, handlePreferencesChange };
}

// 启动时校验已保存的令牌；轮换后旧令牌失效时自动回到登录页。
export function useTokenVerification(isAuthenticated: boolean, setIsAuthenticated: (value: boolean) => void) {
  // 启动探测：没有令牌也试一次 /api/auth/verify——服务端开启本机回环免令牌时会直接放行。
  useEffect(() => {
    if (isAuthenticated) return;
    verifyToken()
      .then(() => setIsAuthenticated(true))
      .catch(() => {});
  }, [isAuthenticated, setIsAuthenticated]);

  useEffect(() => {
    if (!isAuthenticated) return;
    verifyToken().catch(() => {
      clearToken();
      setIsAuthenticated(false);
    });
  }, [isAuthenticated, setIsAuthenticated]);
}

// 登录页自定义元素（wssh-login）的事件：提交令牌与生成复杂令牌。
export function useLoginPanelEvents(
  loginRef: RefObject<HTMLElement>,
  isAuthenticated: boolean,
  setIsAuthenticated: (value: boolean) => void,
  setErrorMessage: (message: string | null) => void,
) {
  useEffect(() => {
    const loginElement = loginRef.current;
    if (!loginElement) return;
    const handleLoginSubmit = (event: Event) => {
      const { token } = (event as CustomEvent<LoginSubmitDetail>).detail;
      setToken(token);
      verifyToken()
        .then(() => { setErrorMessage(null); setIsAuthenticated(true); })
        .catch(() => { clearToken(); setErrorMessage("访问令牌无效"); });
    };
    const handleTokenRotate = () => {
      const wcElement = loginElement as HTMLElement & { setNewToken?: (token: string) => void };
      const currentToken = getToken() || "";
      rotateToken(currentToken)
        .then(({ token }) => {
          setToken(token);
          wcElement.setNewToken?.(token);
          setErrorMessage("已生成新令牌，请妥善保存（旧令牌已失效）");
          setIsAuthenticated(true);
        })
        .catch(() => {
          setErrorMessage("生成失败：请先填入当前有效令牌");
        });
    };
    loginElement.addEventListener("login-submit", handleLoginSubmit);
    loginElement.addEventListener("token-rotate", handleTokenRotate);
    return () => {
      loginElement.removeEventListener("login-submit", handleLoginSubmit);
      loginElement.removeEventListener("token-rotate", handleTokenRotate);
    };
  }, [isAuthenticated, loginRef, setIsAuthenticated, setErrorMessage]);
}

// 新建 SSH 连接：把会话创建请求发给后端，成功后切到新会话。
export function useConnectionSubmit(
  setActiveTermId: (termId: string) => void,
  setShowConnectionDialog: (open: boolean) => void,
  setErrorMessage: (message: string | null) => void,
) {
  return useCallback((detail: ConnectionSubmitDetail) => {
    const request: TermCreateRequest = {
      term_id: detail.termId || crypto.randomUUID(),
      session: normalizeConnectionDetail(detail),
      columns: TERMINAL_COLUMNS,
      rows: TERMINAL_ROWS,
    };
    createTerminal(request)
      .then((response) => { setActiveTermId(response.term_id); setShowConnectionDialog(false); setErrorMessage(null); })
      .catch(() => setErrorMessage("创建终端失败，请检查连接参数"));
  }, [setActiveTermId, setShowConnectionDialog, setErrorMessage]);
}
