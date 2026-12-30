import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { Terminal } from "@xterm/xterm";

// 触摸按键栏：给平板/手机用的终端控制键（系统输入法没有 Esc/Ctrl/Tab/方向键）。
// 点按键直接 terminal.input() 发字节，不聚焦 xterm——否则每点一下都会弹系统键盘挡住终端。

const ESC = "\x1b";
const TAB = "\t";
const ENTER = "\r";
const BACKSPACE = "\x7f";

// 方向键的转义序列（xterm 默认 CSI 形式）。
const ARROW_UP = "\x1b[A";
const ARROW_DOWN = "\x1b[B";
const ARROW_RIGHT = "\x1b[C";
const ARROW_LEFT = "\x1b[D";

// Ctrl 组合：把字符转成控制码（C = 0x43 → 0x03）。
const CTRL_MASK = 0x1f;
// 复制/粘贴后的短暂提示时长。
const FEEDBACK_MS = 1500;

interface TouchKeyBarProps {
  terminalRef: RefObject<Terminal | null>;
}

// 普通键定义：label 显示文本，payload 发送字节。
const CONTROL_KEYS: Array<{ label: string; payload: string }> = [
  { label: "Esc", payload: ESC },
  { label: "Tab", payload: TAB },
];

const SHORTCUT_KEYS: Array<{ label: string; payload: string }> = [
  { label: "^C", payload: "\x03" },
  { label: "^D", payload: "\x04" },
  { label: "^Z", payload: "\x1a" },
  { label: "^L", payload: "\x0c" },
  { label: "|", payload: "|" },
  { label: "~", payload: "~" },
  { label: "/", payload: "/" },
  { label: "-", payload: "-" },
  { label: "_", payload: "_" },
  { label: "$", payload: "$" },
];

const ARROW_KEYS: Array<{ label: string; payload: string }> = [
  { label: "←", payload: ARROW_LEFT },
  { label: "↑", payload: ARROW_UP },
  { label: "↓", payload: ARROW_DOWN },
  { label: "→", payload: ARROW_RIGHT },
];

export default function TouchKeyBar({ terminalRef }: TouchKeyBarProps) {
  // 粘滞修饰键：点一下高亮，再点目标键组合发送后自动松开。
  const [stickyCtrl, setStickyCtrl] = useState(false);
  const [stickyAlt, setStickyAlt] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);

  // 提示消息短暂显示后自动消失。
  const showFeedback = useCallback((message: string) => {
    setFeedback(message);
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => setFeedback(null), FEEDBACK_MS);
  }, []);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  // 发送一个按键：先应用粘滞修饰键，再清空粘滞状态。
  const sendKey = useCallback(
    (payload: string) => {
      const terminal = terminalRef.current;
      if (!terminal) {
        return;
      }
      let finalPayload = payload;
      if (stickyCtrl && payload.length === 1) {
        finalPayload = String.fromCharCode(payload.toUpperCase().charCodeAt(0) & CTRL_MASK);
      }
      if (stickyAlt) {
        finalPayload = ESC + finalPayload;
      }
      terminal.input(finalPayload, true);
      setStickyCtrl(false);
      setStickyAlt(false);
    },
    [terminalRef, stickyCtrl, stickyAlt],
  );

  // 粘贴：读剪贴板文本写进终端（非安全上下文下剪贴板 API 可能不可用）。
  const handlePaste = useCallback(async () => {
    const terminal = terminalRef.current;
    if (!terminal) {
      return;
    }
    try {
      const text = await navigator.clipboard.readText();
      if (!text) {
        showFeedback("剪贴板为空");
        return;
      }
      terminal.input(text, true);
      showFeedback("已粘贴");
    } catch {
      showFeedback("无法读剪贴板");
    }
  }, [terminalRef, showFeedback]);

  // 复制：复制 xterm 当前选区（没选区时提示）。
  const handleCopy = useCallback(async () => {
    const terminal = terminalRef.current;
    if (!terminal) {
      return;
    }
    const selection = terminal.getSelection();
    if (!selection) {
      showFeedback("无选区");
      return;
    }
    try {
      await navigator.clipboard.writeText(selection);
      showFeedback("已复制");
    } catch {
      showFeedback("无法写剪贴板");
    }
  }, [terminalRef, showFeedback]);

  // 唤起系统软键盘：聚焦 xterm 的隐藏输入框。
  const handleFocusKeyboard = useCallback(() => {
    terminalRef.current?.focus();
  }, [terminalRef]);

  return (
    <div
      className="touch-keybar"
      style={{
        display: "grid",
        gap: 4,
        padding: "6px 8px",
        background: "var(--wssh-surface)",
        borderTop: "1px solid var(--wssh-line)",
      }}
    >
      {feedback && (
        <div style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)", padding: "0 2px" }}>{feedback}</div>
      )}
      {/* 第 1 行：Esc / Tab / 粘滞 Ctrl / 粘滞 Alt / 方向键 */}
      <div style={{ display: "flex", gap: 4, overflowX: "auto", touchAction: "pan-x" }}>
        {CONTROL_KEYS.map((key) => (
          <KeyButton key={key.label} label={key.label} onPress={() => sendKey(key.payload)} />
        ))}
        <KeyButton label="Ctrl" active={stickyCtrl} onPress={() => setStickyCtrl((value) => !value)} />
        <KeyButton label="Alt" active={stickyAlt} onPress={() => setStickyAlt((value) => !value)} />
        {ARROW_KEYS.map((key) => (
          <KeyButton key={key.label} label={key.label} onPress={() => sendKey(key.payload)} />
        ))}
      </div>
      {/* 第 2 行：常用控制键与符号（可横向滑动） */}
      <div style={{ display: "flex", gap: 4, overflowX: "auto", touchAction: "pan-x" }}>
        {SHORTCUT_KEYS.map((key) => (
          <KeyButton key={key.label} label={key.label} onPress={() => sendKey(key.payload)} />
        ))}
      </div>
      {/* 第 3 行：剪贴板与键盘 */}
      <div style={{ display: "flex", gap: 4, overflowX: "auto", touchAction: "pan-x" }}>
        <KeyButton label="粘贴" onPress={() => void handlePaste()} />
        <KeyButton label="复制" onPress={() => void handleCopy()} />
        <KeyButton label="⌨" onPress={handleFocusKeyboard} />
        <KeyButton label="Enter" onPress={() => sendKey(ENTER)} />
        <KeyButton label="⌫" onPress={() => sendKey(BACKSPACE)} />
      </div>
    </div>
  );
}

// KeyButton 是单个按键：最小 44px 触摸目标，按下不发虚、不触发双击缩放。
function KeyButton({ label, active = false, onPress }: { label: string; active?: boolean; onPress: () => void }) {
  return (
    <button
      type="button"
      // 用 pointerdown 而不是 click：按下即响应，且 preventDefault 阻止焦点离开终端。
      onPointerDown={(event) => {
        event.preventDefault();
        onPress();
      }}
      style={{
        flex: "none",
        minWidth: 44,
        height: 40,
        padding: "0 10px",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        background: active ? "var(--wssh-accent-soft)" : "var(--wssh-surface-2)",
        color: active ? "var(--wssh-accent)" : "var(--wssh-fg)",
        border: `1px solid ${active ? "var(--wssh-accent)" : "var(--wssh-line)"}`,
        borderRadius: "var(--wssh-radius-sm)",
        fontFamily: "var(--wssh-font-mono)",
        fontSize: "var(--wssh-text-sm)",
        cursor: "pointer",
        touchAction: "manipulation",
        userSelect: "none",
      }}
    >
      {label}
    </button>
  );
}
