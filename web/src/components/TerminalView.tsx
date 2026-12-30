import { useEffect, useRef, useState } from "react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon, type FitAddon as FitAddonType } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { getToken } from "../core/auth";
import { connectTerminalWS } from "../core/terminal";
import { resolveFontFamily } from "../core/appearance";
import type { Preferences } from "../core/types";
import TouchKeyBar from "./TouchKeyBar";

const TERMINAL_CURSOR_BLINK = true;
// 终端必须用等宽字体：读 --wssh-font（无衬线）会让 xterm 字符宽度算错、字被拉散。
const FONT_FAMILY_FALLBACK = '"JetBrains Mono", "Cascadia Code", Menlo, Consolas, monospace';
const TOKEN_FALLBACK = {
  bg: "#0d1117",
  fg: "#e6edf3",
  accent: "#58a6ff",
  muted: "#8b949e",
} as const;

// xterm 用 canvas 绘制，不能直接消费 var(--token) 表达式，必须先解析成具体色值
function readCssToken(name: string, fallback: string): string {
  const declaredValue = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  return declaredValue || fallback;
}

// 背景动画样式：轻量 CSS 动画，只作用于终端区，不用 canvas 粒子。
const BACKGROUND_ANIMATION_STYLE_ID = "wsshgo-terminal-bg-animations";
const BACKGROUND_ANIMATION_CSS = `
@keyframes wsshgo-gradient-flow {
  0% { background-position: 0% 50%; }
  50% { background-position: 100% 50%; }
  100% { background-position: 0% 50%; }
}
@keyframes wsshgo-grid-drift {
  0% { background-position: 0px 0px; }
  100% { background-position: 40px 40px; }
}
`;

// ANSI 16 色键名：仅在「覆盖 ANSI 彩色」开启时统一成文字颜色，默认不动，保留 ls/vim 的语义配色。
const ANSI_THEME_KEYS = [
  "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow",
  "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;

function buildTerminalTheme(preferences: Preferences): ITheme {
  const foreground = preferences.text_color || readCssToken("--wssh-fg", TOKEN_FALLBACK.fg);
  const theme: ITheme = {
    // 必须配合 allowTransparency:true，xterm 才会把背景画成透明，
    // 让终端容器内的背景层透出来；否则 xterm 仍会用不透明底色盖住背景。
    background: "rgba(0, 0, 0, 0)",
    foreground,
    cursor: readCssToken("--wssh-accent", TOKEN_FALLBACK.accent),
    selectionBackground: readCssToken("--wssh-muted", TOKEN_FALLBACK.muted),
  };
  if (preferences.text_color && preferences.text_color_override_ansi) {
    for (const key of ANSI_THEME_KEYS) {
      theme[key] = foreground;
    }
  }
  return theme;
}

// TerminalBackground 只铺在终端容器内部，模糊/透明度/暗色蒙版各自独立分层，
// 不混进 xterm 画布，也不污染设置面板和右侧监控栏。
function TerminalBackground({ preferences }: { preferences: Preferences }) {
  const mode = preferences.background_mode;
  let backgroundStyle: React.CSSProperties = { background: "var(--wssh-bg)" };
  if (mode === "image" && preferences.background_image) {
    backgroundStyle = {
      backgroundImage: `url("${encodeURI(preferences.background_image)}")`,
      backgroundSize: "cover",
      backgroundPosition: "center",
    };
  } else if (mode === "animated-gradient") {
    backgroundStyle = {
      backgroundImage: "linear-gradient(120deg, #0b1220, #12355b, #1a6fb3, #0b1220)",
      backgroundSize: "300% 300%",
      animation: "wsshgo-gradient-flow 18s ease infinite",
    };
  } else if (mode === "animated-grid") {
    backgroundStyle = {
      backgroundColor: "var(--wssh-bg)",
      backgroundImage: "linear-gradient(rgba(79,156,249,0.12) 1px, transparent 1px), linear-gradient(90deg, rgba(79,156,249,0.12) 1px, transparent 1px)",
      backgroundSize: "40px 40px",
      animation: "wsshgo-grid-drift 4s linear infinite",
    };
  }
  return (
    <div
      aria-hidden="true"
      style={{
        position: "absolute",
        inset: 0,
        pointerEvents: "none",
        ...backgroundStyle,
        filter: preferences.background_blur > 0 ? `blur(${preferences.background_blur}px)` : undefined,
        opacity: preferences.background_opacity,
      }}
    >
      {/* 暗色蒙版独立一层，避免图片/动画过亮影响终端文字可读性。 */}
      {preferences.background_overlay > 0 && (
        <div style={{ position: "absolute", inset: 0, background: `rgba(11, 18, 32, ${preferences.background_overlay})` }} />
      )}
    </div>
  );
}

// 触摸设备判断：pointer: coarse（手机/平板）。桌面保持隐藏触摸按键栏。
function useIsTouchDevice(): boolean {
  const [isTouchDevice, setIsTouchDevice] = useState(() => window.matchMedia("(pointer: coarse)").matches);
  useEffect(() => {
    const query = window.matchMedia("(pointer: coarse)");
    const handleChange = () => setIsTouchDevice(query.matches);
    query.addEventListener("change", handleChange);
    return () => query.removeEventListener("change", handleChange);
  }, []);
  return isTouchDevice;
}

export type TerminalViewProps = {
  termId: string | null;
  preferences: Preferences;
};

export default function TerminalView({ termId, preferences }: TerminalViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  // 持有实例引用，偏好滑块变化时无需重建 WS 就能实时更新 xterm 选项。
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddonType | null>(null);
  const isTouchDevice = useIsTouchDevice();

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !termId) {
      return;
    }

    // 令牌可为空：服务端开启本机回环免令牌时，没有令牌也能连上终端。
    const token = getToken() ?? "";

    const terminal = new Terminal({
      fontFamily: resolveFontFamily(preferences.font_family),
      fontSize: preferences.font_size,
      lineHeight: preferences.line_height,
      cursorBlink: TERMINAL_CURSOR_BLINK,
      // xterm 5.5 只有开启 allowTransparency 才会把 canvas 背景画成透明。
      allowTransparency: true,
      theme: buildTerminalTheme(preferences),
    });
    terminalRef.current = terminal;
    const fitAddon = new FitAddon();
    fitAddonRef.current = fitAddon;
    terminal.loadAddon(fitAddon);
    terminal.open(container);
    // 不能在 open() 后同步 fit()：此刻 CSS grid 的 1fr 列尚未完成最终收缩，
    // 容器被临时算宽，xterm 会按过宽尺寸算出过多 cols，绘制溢出容器盖住右侧面板；
    // 点击触发重排后才恢复，正是这个时序问题的表现。
    // 改为等布局稳定 + 监听容器真实尺寸变化，任一变化都重算 fit。
    let disposed = false;
    let fitScheduled = false;
    const scheduleFit = () => {
      if (disposed || fitScheduled) {
        return;
      }
      fitScheduled = true;
      window.requestAnimationFrame(() => {
        fitScheduled = false;
        if (disposed) {
          return;
        }
        try {
          fitAddon.fit();
        } catch {
          // 容器在卸载瞬间可能为 0 尺寸，fit 抛错可安全忽略。
        }
      });
    };
    // 首帧布局完成后 fit 一次；CSS 字体加载会改变字符宽度，就绪后再 fit 一次。
    scheduleFit();
    if (document.fonts?.ready) {
      document.fonts.ready.then(scheduleFit).catch(() => {});
    }
    const containerObserver = new ResizeObserver(scheduleFit);
    containerObserver.observe(container);

    // StrictMode 下 effect 会先清理再重建，active 阻断旧实例清理后的迟到回调
    let active = true;
    const connection = connectTerminalWS({
      token,
      termId,
      onData: (buffer: ArrayBuffer) => {
        if (active) {
          // core 推来的是 ArrayBuffer，xterm.write 需要 Uint8Array，这里做一次零拷贝视图转换。
          terminal.write(new Uint8Array(buffer));
        }
      },
      onClose: () => {
        active = false;
      },
    });
    const dataSubscription = terminal.onData((data: string) => {
      if (active) {
        connection.send(data);
      }
    });

    const handleResize = () => {
      fitAddon.fit();
    };
    window.addEventListener("resize", handleResize);

    return () => {
      active = false;
      disposed = true;
      containerObserver.disconnect();
      window.removeEventListener("resize", handleResize);
      dataSubscription.dispose();
      connection.close();
      terminal.dispose();
      terminalRef.current = null;
      fitAddonRef.current = null;
    };
  }, [termId]);

  if (!termId) {
    return (
      <div
        className="terminal-view terminal-view--empty"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          height: "100%",
          background: "var(--wssh-bg)",
          color: "var(--wssh-muted)",
        }}
      >
        选择或新建会话以打开终端
      </div>
    );
  }

  // 动态背景的 CSS 动画只注入一次，作用于终端区内的背景层。
  useEffect(() => {
    if (document.getElementById(BACKGROUND_ANIMATION_STYLE_ID)) {
      return;
    }
    const styleElement = document.createElement("style");
    styleElement.id = BACKGROUND_ANIMATION_STYLE_ID;
    styleElement.textContent = BACKGROUND_ANIMATION_CSS;
    document.head.appendChild(styleElement);
  }, []);

  // 设置面板调节字体/字号/行高时实时更新 xterm，无需重连会话；字体变宽后重算 fit。
  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) {
      return;
    }
    terminal.options.fontFamily = resolveFontFamily(preferences.font_family);
    terminal.options.fontSize = preferences.font_size;
    terminal.options.lineHeight = preferences.line_height;
    try {
      fitAddonRef.current?.fit();
    } catch {
      // 容器尺寸为 0 时忽略。
    }
  }, [preferences.font_family, preferences.font_size, preferences.line_height]);

  // 文字颜色与「覆盖 ANSI 彩色」变化时直接改 xterm 主题，重绘已打开的终端实例。
  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) {
      return;
    }
    terminal.options.theme = buildTerminalTheme(preferences);
  }, [preferences.text_color, preferences.text_color_override_ansi]);

  // 触摸按键栏：auto 只在触摸设备显示；on/off 由设置强制。
  const showKeyBar = preferences.touch_keybar_mode === "on"
    || (preferences.touch_keybar_mode !== "off" && isTouchDevice);

  return (
    <div
      className="terminal-view"
      style={{
        display: "grid",
        gridTemplateRows: showKeyBar ? "1fr auto" : "1fr",
        width: "100%",
        height: "100%",
        minHeight: 0,
        background: "var(--wssh-bg)",
      }}
    >
      <div style={{ position: "relative", minHeight: 0, overflow: "hidden" }}>
        <TerminalBackground preferences={preferences} />
        <div
          ref={containerRef}
          // overflow:hidden 是 xterm 官方要求：长命令行 white-space:pre 不换行，
          // 不裁剪会溢出容器、覆盖右侧系统面板。
          // 内层容器透明，让 TerminalBackground 透出；xterm canvas 已开 allowTransparency。
          style={{ position: "absolute", inset: 0, overflow: "hidden", background: "transparent" }}
        />
      </div>
      {showKeyBar && <TouchKeyBar terminalRef={terminalRef} />}
    </div>
  );
}
