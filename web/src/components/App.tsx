import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DetailedHTMLProps,
  type HTMLAttributes,
  type RefObject,
} from "react";
import { createTerminal, getPreferences, getTerminals, rotateToken, verifyToken } from "../core/api";
import { applyPreferencesToRoot } from "../core/appearance";
import { clearToken, getToken, setToken } from "../core/auth";
import type { Preferences, SessionSpec, TermCreateRequest, StoredSession } from "../core/types";
import ConnectionDialog, { type ConnectionSubmitDetail } from "./ConnectionDialog";
import FilePanel from "./FilePanel";
import SettingsPanel from "./SettingsPanel";
import SystemPanel from "./SystemPanel";
import TerminalView from "./TerminalView";
import TracePanel from "./TracePanel";
import {
  ArrowRightIcon,
  CheckIcon,
  CloseIcon,
  FolderIcon,
  HistoryIcon,
  KeyboardIcon,
  PanelRightIcon,
  PlugIcon,
  PlusIcon,
  SearchIcon,
  ServerIcon,
  SettingsIcon,
  TerminalIcon,
  UserIcon,
} from "./Icons";

const TERMINAL_COLUMNS = 80;
const TERMINAL_ROWS = 24;
const DEFAULT_TERM = "xterm-256color";
const EMPTY_PRIVATE_KEY_PATH = "";
const NARROW_LAYOUT_BREAKPOINT = 900;
const SESSIONS_REFRESH_MS = 2000;
const RIGHT_PANE_WIDTH = 260;
// 侧栏展开/收起动效时长，与 tokens.css 的 --wssh-duration 对齐。
const PANE_TRANSITION_MS = 220;
// 左栏三视图：会话树 / 轨迹 / 文件管理，共用同一块区域，终端始终不动。
type LeftPaneView = "sessions" | "traces" | "files" | "settings";
// null 表示左栏收起；图标条点已选中项时进入该态。
type LeftView = LeftPaneView | null;
// 左栏宽度：默认 320px 够放文件名与轨迹两行卡片；可在 200–480px 间拖拽调整并记住。
const LEFT_PANE_DEFAULT_WIDTH = 320;
const MILLISECONDS_PER_MINUTE = 60 * 1000;
const MILLISECONDS_PER_HOUR = 60 * MILLISECONDS_PER_MINUTE;

// 用后端 created_at 计算会话已保活时长，作为产品签名的真实数据来源。
function formatUptime(createdAt: string | undefined): string {
  if (!createdAt) {
    return "刚刚";
  }
  const elapsed = Date.now() - Date.parse(createdAt);
  if (!Number.isFinite(elapsed) || elapsed < 0) {
    return "刚刚";
  }
  const totalMinutes = Math.floor(elapsed / MILLISECONDS_PER_MINUTE);
  if (totalMinutes < 1) {
    return "不到 1 分钟";
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) {
    return `${hours} 小时 ${minutes} 分`;
  }
  return `${totalMinutes} 分`;
}
const LEFT_PANE_MIN_WIDTH = 200;
const LEFT_PANE_MAX_WIDTH = 480;
const LEFT_PANE_WIDTH_STORAGE_KEY = "wsshgo_left_pane_width";
const ICON_RAIL_WIDTH = 52;
// 窄屏没有图标条，用文字按钮切换左栏视图时的显示名。
const LEFT_VIEW_LABELS: Record<LeftPaneView, string> = {
  sessions: "会话",
  traces: "轨迹",
  files: "文件",
  settings: "设置",
};
const LEFT_VIEW_ORDER: LeftPaneView[] = ["sessions", "traces", "files", "settings"];

type LoginSubmitDetail = { token: string };
type SessionEntry = StoredSession;

declare global {
  namespace JSX {
    interface IntrinsicElements {
      "wssh-login": DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement>;
    }
  }
}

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

function useIsNarrow(): boolean {
  const [isNarrow, setIsNarrow] = useState(() => window.innerWidth < NARROW_LAYOUT_BREAKPOINT);
  useEffect(() => {
    const handleResize = () => setIsNarrow(window.innerWidth < NARROW_LAYOUT_BREAKPOINT);
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);
  return isNarrow;
}

// 品牌标记：SVG 终端图标 + 名称，替代原 $_ 文本。
function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: "var(--wssh-space-3)" }}>
      <span
        style={{
          width: compact ? 30 : 36,
          height: compact ? 30 : 36,
          display: "grid",
          placeItems: "center",
          background: "var(--wssh-accent)",
          color: "var(--wssh-accent-ink)",
          borderRadius: "var(--wssh-radius-sm)",
        }}
      >
        <TerminalIcon size={compact ? 18 : 22} />
      </span>
      {!compact && <strong style={{ fontSize: "var(--wssh-text-lg)" }}>WsShGo</strong>}
    </span>
  );
}

function BrandPane({ tagline, features, isNarrow }: { tagline: string; features: string[]; isNarrow: boolean }) {
  return (
    <div
      style={{
        padding: "var(--wssh-space-6)",
        background: "linear-gradient(160deg, var(--wssh-surface-2), var(--wssh-bg))",
        borderRight: isNarrow ? "none" : "1px solid var(--wssh-line)",
        borderBottom: isNarrow ? "1px solid var(--wssh-line)" : "none",
        display: "flex",
        flexDirection: "column",
        gap: "var(--wssh-space-4)",
      }}
    >
      <BrandMark />
      <p style={{ color: "var(--wssh-muted)", lineHeight: 1.65, fontSize: "var(--wssh-text-sm)", margin: 0 }}>{tagline}</p>
      {!isNarrow && (
        <div style={{ marginTop: "auto", display: "grid", gap: "var(--wssh-space-3)" }}>
          {features.map((feature) => (
            <div key={feature} style={{ display: "flex", alignItems: "center", gap: "var(--wssh-space-2)", fontSize: "var(--wssh-text-sm)", color: "var(--wssh-muted)" }}>
              <CheckIcon size={15} style={{ color: "var(--wssh-success)", flex: "none" }} />
              {feature}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function LoginView({ loginRef, errorMessage, isNarrow }: { loginRef: RefObject<HTMLElement>; errorMessage: string | null; isNarrow: boolean }) {
  return (
    <main
      style={{
        // 用 dvh 而非 vh：手机输入法弹出时 vh 不变会把登录表单顶飞，dvh 随可视区收缩。
        minHeight: "100dvh",
        display: "grid",
        placeItems: "center",
        padding: "var(--wssh-space-5)",
        background:
          "radial-gradient(1200px 600px at 15% 10%, color-mix(in oklch, var(--wssh-accent) 10%, transparent), transparent 60%), var(--wssh-bg)",
        color: "var(--wssh-fg)",
      }}
    >
      <section
        style={{
          width: "min(880px, 100%)",
          display: "grid",
          gridTemplateColumns: isNarrow ? "1fr" : "1fr 1fr",
          background: "var(--wssh-surface)",
          border: "1px solid var(--wssh-line)",
          borderRadius: "var(--wssh-radius)",
          boxShadow: "var(--wssh-shadow-card)",
          overflow: "hidden",
        }}
      >
        <BrandPane
          tagline="基于 SSH 的持久 Web 终端。关掉浏览器，任务照常运行；回来，输出还在。"
          features={["网关侧会话保活，不依赖目标机 tmux", "断线重连，完整回放历史输出", "MCP 可编程，AI 与人同看一块终端"]}
          isNarrow={isNarrow}
        />
        <div style={{ padding: "var(--wssh-space-6)", display: "grid", gap: "var(--wssh-space-4)", alignContent: "start" }}>
          <div>
            <h1 style={{ margin: 0, fontSize: "var(--wssh-text-xl)" }}>登录</h1>
            <p style={{ margin: "var(--wssh-space-2) 0 0", color: "var(--wssh-muted)", fontSize: "var(--wssh-text-sm)" }}>使用 WsShGo 账号继续</p>
          </div>
          <wssh-login ref={loginRef} />
          {errorMessage && <p style={{ color: "var(--wssh-danger)", margin: 0 }}>{errorMessage}</p>}
        </div>
      </section>
    </main>
  );
}

// 最左图标导航条（参考 OpsKat 的窄侧栏）：切换左栏视图 + 新建连接。
function IconRail({ leftView, onChangeLeftView, onOpenConnection }: {
  leftView: LeftView;
  onChangeLeftView: (view: LeftView) => void;
  onOpenConnection: () => void;
}) {
  return (
    <nav
      style={{
        width: ICON_RAIL_WIDTH,
        borderRight: "1px solid var(--wssh-line)",
        background: "var(--wssh-surface-2)",
        display: "grid",
        gridTemplateRows: "auto 1fr auto",
        // grid 的 justifyItems 管水平居中，alignItems 只管垂直；两者都要设图标才真正居中。
        justifyItems: "center",
        alignItems: "center",
        padding: "var(--wssh-space-3) 0",
      }}
    >
      <BrandMark compact />
      <div style={{ display: "grid", gap: "var(--wssh-space-2)", alignContent: "start" }}>
        <RailButton title="会话" active={leftView === "sessions"} onClick={() => onChangeLeftView(leftView === "sessions" ? null : "sessions")}>
          <TerminalIcon size={18} />
        </RailButton>
        <RailButton title="轨迹" active={leftView === "traces"} onClick={() => onChangeLeftView(leftView === "traces" ? null : "traces")}>
          <HistoryIcon size={18} />
        </RailButton>
        <RailButton title="文件管理" active={leftView === "files"} onClick={() => onChangeLeftView(leftView === "files" ? null : "files")}>
          <FolderIcon size={18} />
        </RailButton>
        <RailButton title="新建连接" onClick={onOpenConnection}>
          <PlugIcon size={18} />
        </RailButton>
      </div>
      <RailButton title="设置" active={leftView === "settings"} onClick={() => onChangeLeftView(leftView === "settings" ? null : "settings")}>
        <SettingsIcon size={18} />
      </RailButton>
    </nav>
  );
}

function RailButton({ title, active, onClick, children }: { title: string; active?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      style={{
        width: 38,
        height: 38,
        display: "grid",
        placeItems: "center",
        background: active ? "var(--wssh-accent-soft)" : "transparent",
        color: active ? "var(--wssh-accent)" : "var(--wssh-muted)",
        border: active ? "1px solid var(--wssh-accent)" : "1px solid transparent",
        borderRadius: "var(--wssh-radius-sm)",
        cursor: "pointer",
      }}
    >
      {children}
    </button>
  );
}

// 顶部全局栏：网络状态、右栏开关、轨迹与新增连接入口、用户。
function TopBar({ onOpenTraces, onOpenConnection, rightPanelOpen, onToggleRightPanel }: {
  onOpenTraces: () => void;
  onOpenConnection: () => void;
  rightPanelOpen: boolean;
  onToggleRightPanel: () => void;
}) {
  return (
    <header
      style={{
        display: "flex",
        alignItems: "center",
        gap: "var(--wssh-space-4)",
        padding: "var(--wssh-space-2) var(--wssh-space-5)",
        borderBottom: "1px solid var(--wssh-line)",
        background: "var(--wssh-surface)",
      }}
    >
      <span style={{ color: "var(--wssh-success)", fontSize: "var(--wssh-text-xs)", display: "inline-flex", alignItems: "center", gap: 6 }}>
        <span style={{ width: 7, height: 7, borderRadius: "50%", background: "var(--wssh-success)" }} /> 网络良好
      </span>
      <div style={{ marginLeft: "auto", display: "flex", gap: "var(--wssh-space-2)", alignItems: "center" }}>
        <button type="button" onClick={onOpenTraces} style={headerButtonStyle}>
          <HistoryIcon size={15} /> 轨迹
        </button>
        <button type="button" onClick={onOpenConnection} style={headerButtonStyle}>
          <PlusIcon size={15} /> 新增连接
        </button>
        <button
          type="button"
          title={rightPanelOpen ? "收起主机监控" : "展开主机监控"}
          aria-label={rightPanelOpen ? "收起主机监控" : "展开主机监控"}
          aria-pressed={rightPanelOpen}
          onClick={onToggleRightPanel}
          style={{
            ...headerButtonStyle,
            background: rightPanelOpen ? "var(--wssh-accent-soft)" : "transparent",
            color: rightPanelOpen ? "var(--wssh-accent)" : "var(--wssh-muted)",
            borderColor: rightPanelOpen ? "var(--wssh-accent)" : "var(--wssh-line)",
          }}
        >
          <PanelRightIcon size={15} />
        </button>
        <span style={{ color: "var(--wssh-muted)", display: "inline-flex", alignItems: "center", gap: 6, fontSize: "var(--wssh-text-sm)", marginLeft: "var(--wssh-space-2)" }}>
          <UserIcon size={16} /> 令牌访问
        </span>
      </div>
    </header>
  );
}

function BottomBar({ errorMessage }: { errorMessage: string | null }) {
  return (
    <footer
      style={{
        display: "flex",
        gap: "var(--wssh-space-5)",
        alignItems: "center",
        padding: "var(--wssh-space-1) var(--wssh-space-5)",
        borderTop: "1px solid var(--wssh-line)",
        background: "var(--wssh-surface)",
        color: "var(--wssh-muted)",
        fontSize: "var(--wssh-text-xs)",
      }}
    >
      <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}><KeyboardIcon size={13} /> 80×24 · UTF-8</span>
      <span>会话保活开启</span>
      <span>AI 可协作 (MCP)</span>
      {errorMessage && <span style={{ color: "var(--wssh-danger)" }}>{errorMessage}</span>}
    </footer>
  );
}

function EmptyState({ onOpenConnection, onOpenTraces, onOpenSession, sessions, isNarrow }: {
  onOpenConnection: () => void; onOpenTraces: () => void; onOpenSession: (termId: string) => void;
  sessions: SessionEntry[]; isNarrow: boolean;
}) {
  return (
    <div style={{ display: "grid", placeItems: "center", minHeight: 0, overflow: "auto", padding: "var(--wssh-space-4)", background: "var(--wssh-bg)" }}>
      <div style={{ display: "grid", gap: "var(--wssh-space-4)", justifyItems: "center", width: "min(760px, 100%)" }}>
        <div style={{ textAlign: "center" }}>
          <div style={{ display: "inline-flex", alignItems: "center", gap: "var(--wssh-space-3)", fontSize: "var(--wssh-text-xl)", fontWeight: 600 }}>
            <TerminalIcon size={30} /> 欢迎使用 WsShGo
          </div>
          <p style={{ color: "var(--wssh-muted)", margin: "var(--wssh-space-3) 0 0" }}>持久 Web 终端 · 关掉浏览器，任务照常运行</p>
        </div>
        {/* 唯一实心主动作：其余入口降级，避免等权卡片抢注意力。 */}
        <button type="button" onClick={onOpenConnection} style={{
          display: "inline-flex", alignItems: "center", gap: "var(--wssh-space-3)",
          background: "var(--wssh-accent)", color: "var(--wssh-accent-ink)",
          border: 0, borderRadius: "var(--wssh-radius)",
          padding: "var(--wssh-space-3) var(--wssh-space-5)",
          fontSize: "var(--wssh-text-md)", fontWeight: 600, cursor: "pointer",
        }}>
          <PlugIcon size={18} /> 新建 SSH 连接
        </button>
        <button type="button" onClick={onOpenTraces} style={{
          background: "none", border: 0, color: "var(--wssh-muted)",
          display: "inline-flex", alignItems: "center", gap: 6,
          fontSize: "var(--wssh-text-sm)", cursor: "pointer", padding: 4,
        }}>
          <HistoryIcon size={14} /> 查看操作轨迹 <ArrowRightIcon size={12} />
        </button>
        <div style={{ width: "100%", background: "var(--wssh-surface-2)", borderRadius: "var(--wssh-radius)", padding: "var(--wssh-space-4)", display: "grid", gap: "var(--wssh-space-2)" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--wssh-space-3)", flexWrap: "wrap" }}>
            <div style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-sm)", letterSpacing: "0.06em", display: "inline-flex", alignItems: "center", gap: 6 }}>
              <ServerIcon size={15} /> 已保存连接 ({sessions.length})
            </div>
            {/* 产品签名：用后端的真实创建时间表达「保活」这一核心能力。 */}
            {sessions.length > 0 && (
              <span style={{ color: "var(--wssh-success)", fontSize: "var(--wssh-text-xs)", display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--wssh-success)" }} />
                网关侧已持续保活 {formatUptime(sessions[0].created_at)}
              </span>
            )}
          </div>
          {sessions.length === 0 ? (
            <div style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)", padding: "var(--wssh-space-2)" }}>暂无连接</div>
          ) : (
            sessions.map((session) => (
              <div key={session.term_id} style={{ display: "flex", alignItems: "center", gap: "var(--wssh-space-3)", padding: "var(--wssh-space-2) var(--wssh-space-3)", background: "var(--wssh-surface-2)", borderRadius: "var(--wssh-radius-sm)" }}>
                <span style={{ width: 7, height: 7, borderRadius: "50%", background: "var(--wssh-success)", flex: "none" }} />
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ fontSize: "var(--wssh-text-sm)" }}>{session.term_id}</span>
                  <span style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)", marginLeft: "var(--wssh-space-2)" }}>{session.username}@{session.host}:{session.port}</span>
                </span>
                <button type="button" onClick={() => onOpenSession(session.term_id)} style={openButtonStyle}>打开会话 <ArrowRightIcon size={13} /></button>
              </div>
            ))
          )}
        </div>
        <SystemPanel compact isNarrow={isNarrow} />
      </div>
    </div>
  );
}

// 左侧会话树（参考 OpsKat 资产清单）。
function SessionSidebar({ sessions, activeTermId, onSelect, compact = false }: {
  sessions: SessionEntry[]; activeTermId: string | null; onSelect: (termId: string) => void; compact?: boolean;
}) {
  return (
    <aside style={{ height: "100%", overflow: "auto", padding: "var(--wssh-space-2)", display: compact ? "flex" : "block", gap: compact ? "var(--wssh-space-2)" : undefined }}>
      {!compact && (
        <div style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)", padding: "var(--wssh-space-2)", display: "flex", alignItems: "center", gap: 6 }}>
          <SearchIcon size={13} /> 会话 ({sessions.length})
        </div>
      )}
      {sessions.map((session) => (
        <button key={session.term_id} type="button" onClick={() => onSelect(session.term_id)} style={{
          display: "flex", alignItems: "center", gap: "var(--wssh-space-2)",
          width: compact ? "auto" : "100%", minWidth: compact ? 170 : undefined,
          textAlign: "left", background: activeTermId === session.term_id ? "var(--wssh-accent-soft)" : "transparent",
          border: activeTermId === session.term_id ? "1px solid var(--wssh-accent)" : "1px solid transparent",
          borderRadius: "var(--wssh-radius-sm)", padding: "var(--wssh-space-3)", cursor: "pointer", marginBottom: compact ? 0 : "var(--wssh-space-1)",
        }}>
          <ServerIcon size={16} style={{ color: activeTermId === session.term_id ? "var(--wssh-accent)" : "var(--wssh-muted)", flex: "none" }} />
          <span style={{ minWidth: 0, flex: 1 }}>
            <span style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "var(--wssh-text-sm)", whiteSpace: "nowrap" }}>
              <span style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--wssh-success)", flex: "none" }} />
              {session.username}@{session.host}
            </span>
            {!compact && <span style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)", display: "block", overflow: "hidden", textOverflow: "ellipsis" }}>{session.term_id}</span>}
          </span>
        </button>
      ))}
    </aside>
  );
}

function TerminalTabs({ sessions, activeTermId, onSelect, preferences }: { sessions: SessionEntry[]; activeTermId: string | null; onSelect: (termId: string) => void; preferences: Preferences }) {
  const activeSession = sessions.find((item) => item.term_id === activeTermId) ?? null;
  return (
    <section style={{ display: "grid", gridTemplateRows: "auto 1fr", minWidth: 0, minHeight: 0 }}>
      <div style={{ display: "flex", gap: 2, borderBottom: "1px solid var(--wssh-line)", overflow: "auto", background: "var(--wssh-surface-2)" }}>
        {sessions.map((session) => (
          <button key={session.term_id} type="button" onClick={() => onSelect(session.term_id)} style={{
            display: "inline-flex", alignItems: "center", gap: 6,
            background: activeTermId === session.term_id ? "var(--wssh-surface)" : "transparent",
            border: 0, borderBottom: activeTermId === session.term_id ? "2px solid var(--wssh-accent)" : "2px solid transparent",
            color: activeTermId === session.term_id ? "var(--wssh-fg)" : "var(--wssh-muted)",
            padding: "var(--wssh-space-2) var(--wssh-space-4)", cursor: "pointer", whiteSpace: "nowrap", fontSize: "var(--wssh-text-sm)",
          }}>
            <TerminalIcon size={14} /> {session.username}@{session.host} · {session.term_id.slice(0, 8)}
          </button>
        ))}
        {/* 产品签名常驻工作台：把「浏览器断开任务照常运行」从底栏小字提到主视口。 */}
        {activeSession && (
          <div style={{
            marginLeft: "auto", alignSelf: "center", paddingRight: "var(--wssh-space-4)",
            display: "inline-flex", alignItems: "center", gap: 6, flex: "none",
            color: "var(--wssh-success)", fontSize: "var(--wssh-text-xs)",
          }}>
            <span style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--wssh-success)" }} />
            保活中 {formatUptime(activeSession.created_at)}
          </div>
        )}
      </div>
      <div style={{ minHeight: 0 }}><TerminalView termId={activeTermId} preferences={preferences} /></div>
    </section>
  );
}

// LeftPane 按 leftView 渲染左栏内容：四个视图共用同一块区域，终端始终不动。
function LeftPane({ leftView, sessions, activeTermId, onSelect, preferences, onChangePreferences }: {
  leftView: LeftView;
  sessions: SessionEntry[];
  activeTermId: string | null;
  onSelect: (termId: string) => void;
  preferences: Preferences;
  onChangePreferences: (next: Preferences) => void;
}) {
  if (leftView === "traces") {
    return <TracePanel termId={activeTermId} />;
  }
  if (leftView === "files") {
    return <FilePanel termId={activeTermId} />;
  }
  if (leftView === "settings") {
    return <SettingsPanel preferences={preferences} onChange={onChangePreferences} />;
  }
  return <SessionSidebar sessions={sessions} activeTermId={activeTermId} onSelect={onSelect} />;
}

// useLeftPaneWidth 管理左栏宽度：拖拽调整并记住到 localStorage，刷新后保持。
function useLeftPaneWidth() {
  const [width, setWidth] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem(LEFT_PANE_WIDTH_STORAGE_KEY));
      if (Number.isFinite(saved) && saved >= LEFT_PANE_MIN_WIDTH && saved <= LEFT_PANE_MAX_WIDTH) {
        return saved;
      }
    } catch {
      // 存储不可用（隐私模式等）时退回默认宽度。
    }
    return LEFT_PANE_DEFAULT_WIDTH;
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(LEFT_PANE_WIDTH_STORAGE_KEY, String(width));
    } catch {
      // 同上，存不了不影响使用。
    }
  }, [width]);

  const startResize = useCallback((event: React.MouseEvent) => {
    event.preventDefault();
    const handleMouseMove = (moveEvent: MouseEvent) => {
      // 指针横坐标减去图标条宽度即左栏宽度，夹在允许范围内。
      const next = Math.min(LEFT_PANE_MAX_WIDTH, Math.max(LEFT_PANE_MIN_WIDTH, moveEvent.clientX - ICON_RAIL_WIDTH));
      setWidth(next);
    };
    const handleMouseUp = () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
  }, []);

  return { width, startResize };
}

// NarrowViewSwitch 是窄屏下的视图切换条：窄屏没有图标条，用文字按钮代替。
function NarrowViewSwitch({ leftView, onChangeLeftView }: { leftView: LeftView; onChangeLeftView: (view: LeftView) => void }) {
  return (
    <div style={{ display: "flex", gap: "var(--wssh-space-2)", padding: "var(--wssh-space-2)", borderBottom: "1px solid var(--wssh-line)" }}>
      {LEFT_VIEW_ORDER.map((view) => (
        <button
          key={view}
          type="button"
          onClick={() => onChangeLeftView(leftView === view ? null : view)}
          style={{
            background: leftView === view ? "var(--wssh-accent-soft)" : "transparent",
            color: leftView === view ? "var(--wssh-accent)" : "var(--wssh-muted)",
            border: "1px solid var(--wssh-line)",
            borderRadius: "var(--wssh-radius-sm)",
            padding: "var(--wssh-space-1) var(--wssh-space-3)",
            cursor: "pointer",
            font: "inherit",
            fontSize: "var(--wssh-text-sm)",
          }}
        >
          {LEFT_VIEW_LABELS[view]}
        </button>
      ))}
    </div>
  );
}

// WorkspaceView 是会话页主区：宽屏四栏（图标条/左栏/终端/主机信息），窄屏按视图切换。
function WorkspaceView({ sessions, activeTermId, onSelect, isNarrow, leftView, onChangeLeftView, leftWidth, onStartResize, onOpenConnection, preferences, onChangePreferences, rightPanelOpen }: {
  sessions: SessionEntry[]; activeTermId: string | null; onSelect: (termId: string) => void; isNarrow: boolean;
  leftView: LeftView; onChangeLeftView: (view: LeftView) => void;
  leftWidth: number; onStartResize: (event: React.MouseEvent) => void;
  onOpenConnection: () => void;
  preferences: Preferences; onChangePreferences: (next: Preferences) => void;
  rightPanelOpen: boolean;
}) {
  if (isNarrow) {
    // 窄屏终端始终占主视口；会话条在上方，轨迹/文件/设置以覆盖层叠在终端上，绝不并排挤宽。
    return (
      <div style={{ position: "relative", display: "grid", gridTemplateRows: "auto auto 1fr", minHeight: 0 }}>
        <NarrowViewSwitch leftView={leftView} onChangeLeftView={onChangeLeftView} />
        <div style={{ overflowX: "auto", borderBottom: "1px solid var(--wssh-line)", padding: "var(--wssh-space-2)" }}>
          <SessionSidebar sessions={sessions} activeTermId={activeTermId} onSelect={onSelect} compact />
        </div>
        <TerminalTabs sessions={sessions} activeTermId={activeTermId} onSelect={onSelect} preferences={preferences} />
        {leftView !== null && leftView !== "sessions" ? (
          <div style={{ position: "fixed", inset: 0, zIndex: 30, background: "var(--wssh-bg)", display: "grid", gridTemplateRows: "auto 1fr" }}>
            <div style={{ display: "flex", alignItems: "center", padding: "var(--wssh-space-2) var(--wssh-space-3)", borderBottom: "1px solid var(--wssh-line)" }}>
              <strong style={{ fontSize: "var(--wssh-text-sm)" }}>{LEFT_VIEW_LABELS[leftView]}</strong>
              <button type="button" onClick={() => onChangeLeftView("sessions")} style={{ ...headerButtonStyle, marginLeft: "auto" }}>关闭</button>
            </div>
            <div style={{ minHeight: 0 }}>
              <LeftPane leftView={leftView} sessions={sessions} activeTermId={activeTermId} onSelect={onSelect}
                preferences={preferences} onChangePreferences={onChangePreferences} />
            </div>
          </div>
        ) : null}
      </div>
    );
  }
  const leftOpen = leftView !== null;
  const effectiveLeftWidth = leftOpen ? leftWidth : 0;
  const effectiveRightWidth = rightPanelOpen ? RIGHT_PANE_WIDTH : 0;
  return (
    <div
      style={{
        display: "grid",
        // grid-template-columns 支持 transition：收起/展开时列宽平滑变化，终端区自动补位。
        gridTemplateColumns: `${ICON_RAIL_WIDTH}px ${effectiveLeftWidth}px 1fr ${effectiveRightWidth}px`,
        transition: `grid-template-columns ${PANE_TRANSITION_MS}ms ease-out`,
        minHeight: 0,
      }}
    >
      <IconRail leftView={leftView} onChangeLeftView={onChangeLeftView} onOpenConnection={onOpenConnection} />
      <div style={{ position: "relative", minWidth: 0, minHeight: 0, overflow: "hidden", borderRight: leftOpen ? "1px solid var(--wssh-line)" : "none" }}>
        {leftOpen ? (
          <>
            <LeftPane leftView={leftView} sessions={sessions} activeTermId={activeTermId} onSelect={onSelect}
              preferences={preferences} onChangePreferences={onChangePreferences} />
            {/* 拖拽手柄：压在左栏右边缘，命中区 5px 宽但视觉上不占位。 */}
            <div
              onMouseDown={onStartResize}
              title="拖拽调整左栏宽度"
              style={{ position: "absolute", top: 0, right: -2, width: 5, height: "100%", cursor: "col-resize" }}
            />
          </>
        ) : null}
      </div>
      <TerminalTabs sessions={sessions} activeTermId={activeTermId} onSelect={onSelect} preferences={preferences} />
      <aside style={{ borderLeft: rightPanelOpen ? "1px solid var(--wssh-line)" : "none", height: "100%", overflow: "hidden" }}>
        {rightPanelOpen ? <SystemPanel termId={activeTermId ?? undefined} /> : null}
      </aside>
    </div>
  );
}

export default function App() {
  const [isAuthenticated, setIsAuthenticated] = useState(() => getToken() !== null);
  const [sessions, setSessions] = useState<SessionEntry[]>([]);
  const [activeTermId, setActiveTermId] = useState<string | null>(null);
  const [showConnectionDialog, setShowConnectionDialog] = useState(false);
  const [leftView, setLeftView] = useState<LeftView>("sessions");
  // 右栏开关状态本地记忆；数据与指标仍全部来自后端 API。
  const [rightPanelOpen, setRightPanelOpen] = useState(() => localStorage.getItem("wsshgo_right_pane_open") !== "0");
  // 仅用于空状态（无会话、没有左栏）时全屏展示轨迹。
  const [showTraces, setShowTraces] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const loginRef = useRef<HTMLElement>(null);
  const isNarrow = useIsNarrow();
  const { width: leftWidth, startResize } = useLeftPaneWidth();
  // 外观偏好来自后端 JSON；调节时先更新本地预览，SettingsPanel 防抖写回后端。
  const [preferences, setPreferences] = useState<Preferences | null>(null);

  // 登录后拉取偏好并写入 CSS 变量；未登录时不请求以免 401。
  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }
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

  // 启动时校验已保存的令牌；轮换后旧令牌失效时自动回到登录页。
  useEffect(() => {
    if (!isAuthenticated) return;
    verifyToken().catch(() => {
      clearToken();
      setIsAuthenticated(false);
    });
  }, [isAuthenticated]);

  // 会话列表全部来自后端 API；前端只消费。轮询感知 MCP/其它浏览器建的会话。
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
  }, [isAuthenticated]);

  const handleConnectionSubmit = useCallback((detail: ConnectionSubmitDetail) => {
    const request: TermCreateRequest = {
      term_id: detail.termId || crypto.randomUUID(),
      session: normalizeConnectionDetail(detail),
      columns: TERMINAL_COLUMNS,
      rows: TERMINAL_ROWS,
    };
    createTerminal(request)
      .then((response) => { setActiveTermId(response.term_id); setShowConnectionDialog(false); setErrorMessage(null); })
      .catch(() => setErrorMessage("创建终端失败，请检查连接参数"));
  }, []);

  if (!isAuthenticated) return <LoginView loginRef={loginRef} errorMessage={errorMessage} isNarrow={isNarrow} />;
  // 空状态没有左栏，轨迹只能全屏展示；有点击会话时轨迹在左栏内切换。
  if (showTraces) {
    return (
      <main style={{ display: "grid", gridTemplateRows: "auto 1fr", height: "100dvh", background: "var(--wssh-bg)", color: "var(--wssh-fg)" }}>
        <div style={{ display: "flex", alignItems: "center", padding: "var(--wssh-space-3)", borderBottom: "1px solid var(--wssh-line)" }}>
          <strong style={{ fontSize: "var(--wssh-text-sm)" }}>SSH 轨迹（全部会话）</strong>
          <button type="button" onClick={() => setShowTraces(false)} style={{ ...headerButtonStyle, marginLeft: "auto" }}>
            关闭
          </button>
        </div>
        <div style={{ minHeight: 0 }}>
          <TracePanel termId={null} />
        </div>
      </main>
    );
  }

  // 顶栏「轨迹」入口：有会话时切左栏视图，无会话时全屏展示。
  const openTraces = () => {
    if (sessions.length > 0) {
      setLeftView("traces");
    } else {
      setShowTraces(true);
    }
  };

  const activePreferences = preferences ?? {
    font_family: "JetBrains Mono", font_size: 14, line_height: 1.2,
    background_mode: "solid", background_image: "", background_blur: 0,
    background_opacity: 1.0, background_overlay: 0,
  };

  return (
    <>
      <main style={{ display: "grid", gridTemplateRows: "auto 1fr auto", height: "100dvh", background: "var(--wssh-bg)", color: "var(--wssh-fg)" }}>
        <TopBar onOpenTraces={openTraces} onOpenConnection={() => setShowConnectionDialog(true)}
          rightPanelOpen={rightPanelOpen}
          onToggleRightPanel={() => setRightPanelOpen((open) => {
            localStorage.setItem("wsshgo_right_pane_open", open ? "0" : "1");
            return !open;
          })} />
        {sessions.length > 0 ? (
          <WorkspaceView sessions={sessions} activeTermId={activeTermId} onSelect={setActiveTermId} isNarrow={isNarrow}
            leftView={leftView} onChangeLeftView={setLeftView} leftWidth={leftWidth} onStartResize={startResize}
            onOpenConnection={() => setShowConnectionDialog(true)} preferences={activePreferences}
            onChangePreferences={handlePreferencesChange} rightPanelOpen={rightPanelOpen} />
        ) : (
          <EmptyState onOpenConnection={() => setShowConnectionDialog(true)} onOpenTraces={() => setShowTraces(true)}
            onOpenSession={setActiveTermId} sessions={sessions} isNarrow={isNarrow} />
        )}
        <BottomBar errorMessage={errorMessage} />
        <ConnectionDialog open={showConnectionDialog} onClose={() => setShowConnectionDialog(false)}
          onSubmit={handleConnectionSubmit} errorMessage={errorMessage ?? ""} isNarrow={isNarrow} />
      </main>
    </>
  );
}

const headerButtonStyle: React.CSSProperties = {
  display: "inline-flex", alignItems: "center", gap: 6,
  background: "transparent", color: "var(--wssh-muted)",
  border: "1px solid var(--wssh-line)", borderRadius: "var(--wssh-radius-sm)",
  padding: "var(--wssh-space-1) var(--wssh-space-3)", cursor: "pointer", fontSize: "var(--wssh-text-sm)",
};

const openButtonStyle: React.CSSProperties = {
  display: "inline-flex", alignItems: "center", gap: 4, background: "transparent", color: "var(--wssh-accent)",
  border: "1px solid var(--wssh-line)", borderRadius: "var(--wssh-radius-sm)",
  padding: "var(--wssh-space-1) var(--wssh-space-3)", cursor: "pointer", fontSize: "var(--wssh-text-xs)", whiteSpace: "nowrap",
};
