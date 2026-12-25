import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon, type FitAddon as FitAddonType } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { getToken } from "../core/auth";
import { connectTerminalWS } from "../core/terminal";
import { resolveFontFamily } from "../core/appearance";
import type { Preferences } from "../core/types";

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

function readTerminalTheme() {
  return {
    // 背景透明：让整页背景层（纯色/图片/CSS 动画）透出来，xterm 只画字与光标。
    background: "transparent",
    foreground: readCssToken("--wssh-fg", TOKEN_FALLBACK.fg),
    cursor: readCssToken("--wssh-accent", TOKEN_FALLBACK.accent),
    selectionBackground: readCssToken("--wssh-muted", TOKEN_FALLBACK.muted),
  };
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

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !termId) {
      return;
    }

    const token = getToken();
    if (!token) {
      return;
    }

    const terminal = new Terminal({
      fontFamily: resolveFontFamily(preferences.font_family),
      fontSize: preferences.font_size,
      lineHeight: preferences.line_height,
      cursorBlink: TERMINAL_CURSOR_BLINK,
      theme: readTerminalTheme(),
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

  return (
    <div
      ref={containerRef}
      className="terminal-view"
      // overflow:hidden 是 xterm 官方要求：长命令行 white-space:pre 不换行，
      // 不裁剪会溢出容器、覆盖右侧系统面板。
      // 终端容器透明：让整页背景层（纯色/图片/CSS 动画）透出，xterm 自身已设 transparent。
      style={{ width: "100%", height: "100%", overflow: "hidden", background: "transparent" }}
    />
  );
}
