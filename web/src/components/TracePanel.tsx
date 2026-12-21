import { useEffect, useState } from "react";
import type { TraceRecord } from "../core/types";
import { getTraces } from "../core/api";

// 轨迹四屏：时间线 / 详情 / 归档 / 设置。
// actor 的视觉锚点贯穿各屏：人=● 蓝、AI=○ 紫、拦截=✕ 红。
const TRACE_TABS = ["时间线", "归档", "设置"] as const;
type TraceTab = (typeof TRACE_TABS)[number];

function actorColor(actor: string): string {
  if (actor === "human") {
    return "var(--wssh-accent)";
  }
  if (actor.startsWith("ai")) {
    return "#a371f7";
  }
  return "var(--wssh-muted)";
}

function actorLabel(actor: string): string {
  if (actor === "human") {
    return "人";
  }
  if (actor.startsWith("ai")) {
    return "AI";
  }
  return actor;
}

// 时间线：每条命令一行，条宽表示耗时，颜色区分来源。
function Timeline({ records, onSelect }: { records: TraceRecord[]; onSelect: (record: TraceRecord) => void }) {
  const maxDuration = Math.max(1, ...records.map((value) => value.duration_ms));
  if (records.length === 0) {
    return <div style={{ color: "var(--wssh-muted)", padding: "var(--wssh-space-6)", textAlign: "center" }}>暂无轨迹记录</div>;
  }
  return (
    <div style={{ display: "grid", gap: "var(--wssh-space-2)", padding: "var(--wssh-space-4)" }}>
      {records.map((record) => {
        const barWidth = Math.max(4, (record.duration_ms / maxDuration) * 160);
        return (
          <button
            key={record.trace_id}
            type="button"
            onClick={() => onSelect(record)}
            style={{
              display: "grid",
              gridTemplateColumns: "80px 1fr 180px 64px",
              alignItems: "center",
              gap: "var(--wssh-space-3)",
              textAlign: "left",
              background: "var(--wssh-surface-2)",
              border: "1px solid var(--wssh-line)",
              borderRadius: "var(--wssh-radius-sm)",
              padding: "var(--wssh-space-3)",
              cursor: "pointer",
            }}
          >
            <span style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)" }}>
              {new Date(record.ended_at).toLocaleTimeString("zh-CN", { hour12: false })}
            </span>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {record.rejected ? "✕ " : ""}
              {record.command}
            </span>
            <span style={{ height: "6px", background: "var(--wssh-surface)", borderRadius: "3px" }}>
              <span style={{ display: "block", width: `${barWidth}px`, maxWidth: "100%", height: "100%", background: actorColor(record.actor), borderRadius: "3px" }} />
            </span>
            <span style={{ color: actorColor(record.actor), fontSize: "var(--wssh-text-xs)", textAlign: "right" }}>
              {record.rejected ? "拦截" : actorLabel(record.actor)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

// 详情：单条命令的输入输出、退出码、哈希链。
function Detail({ record, onBack }: { record: TraceRecord; onBack: () => void }) {
  return (
    <div style={{ padding: "var(--wssh-space-5)", display: "grid", gap: "var(--wssh-space-4)" }}>
      <button type="button" onClick={onBack} style={{ background: "transparent", border: 0, color: "var(--wssh-accent)", cursor: "pointer", justifySelf: "start" }}>
        ← 返回时间线
      </button>
      <div style={{ fontSize: "var(--wssh-text-lg)", fontWeight: 600 }}>{record.command}</div>
      <div style={{ display: "flex", gap: "var(--wssh-space-5)", color: "var(--wssh-muted)", fontSize: "var(--wssh-text-sm)" }}>
        <span>来源 {actorLabel(record.actor)}</span>
        <span>耗时 {record.duration_ms}ms</span>
        <span>退出码 {record.exit_code}</span>
        <span>目录 {record.cwd || "-"}</span>
      </div>
      {record.rejected && (
        <div style={{ color: "var(--wssh-danger)", fontSize: "var(--wssh-text-sm)" }}>已拦截：{record.block_rule}</div>
      )}
      <pre
        style={{
          margin: 0,
          padding: "var(--wssh-space-4)",
          background: "var(--wssh-surface-2)",
          border: "1px solid var(--wssh-line)",
          borderRadius: "var(--wssh-radius-sm)",
          fontFamily: "var(--wssh-font-mono)",
          fontSize: "var(--wssh-text-sm)",
          overflow: "auto",
          maxHeight: "50vh",
          whiteSpace: "pre-wrap",
        }}
      >
        {record.stdout || "(无输出)"}
      </pre>
      <div style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)" }}>
        哈希链 {record.chain_hash.slice(0, 12)}… · 序号 #{record.seq}
      </div>
    </div>
  );
}

// 设置：说明性面板，采样/脱敏/保留周期由后端配置文件控制，这里只读展示规则位置。
function SettingsPanel() {
  return (
    <div style={{ padding: "var(--wssh-space-5)", display: "grid", gap: "var(--wssh-space-4)", color: "var(--wssh-muted)" }}>
      <div style={{ color: "var(--wssh-fg)", fontSize: "var(--wssh-text-lg)" }}>录制设置</div>
      <div>采样策略　全量记录（命令 + 输出）</div>
      <div>脱敏规则　密码 / Token / 邮箱 / 私钥（写入前自动应用）</div>
      <div>哈希链　　启用，每条记录串接不可篡改</div>
      <div>拦截规则　guard-rules.json（服务端配置文件，重启生效）</div>
      <div style={{ fontSize: "var(--wssh-text-xs)" }}>
        说明：录制在写入前脱敏，敏感字节不落盘；脱敏降低风险但不等于零风险，敏感环境应关闭录制。
      </div>
    </div>
  );
}

// TracePanel 是轨迹入口的主组件，从远端拉取记录并在四屏间切换。
export default function TracePanel({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<TraceTab>("时间线");
  const [records, setRecords] = useState<TraceRecord[]>([]);
  const [selected, setSelected] = useState<TraceRecord | null>(null);

  useEffect(() => {
    getTraces("", "")
      .then(setRecords)
      .catch(() => setRecords([]));
  }, []);

  return (
    <div style={{ position: "fixed", inset: 0, background: "var(--wssh-bg)", zIndex: 90, display: "grid", gridTemplateRows: "auto 1fr" }}>
      <div style={{ display: "flex", alignItems: "center", gap: "var(--wssh-space-3)", padding: "var(--wssh-space-4)", borderBottom: "1px solid var(--wssh-line)" }}>
        <button type="button" onClick={onClose} style={{ background: "transparent", border: 0, color: "var(--wssh-accent)", cursor: "pointer" }}>
          ← 返回
        </button>
        <strong style={{ marginRight: "var(--wssh-space-5)" }}>SSH 轨迹</strong>
        {TRACE_TABS.map((item) => (
          <button
            key={item}
            type="button"
            onClick={() => {
              setTab(item);
              setSelected(null);
            }}
            style={{
              background: tab === item ? "var(--wssh-accent)" : "transparent",
              color: tab === item ? "var(--wssh-accent-ink)" : "var(--wssh-muted)",
              border: "1px solid var(--wssh-line)",
              borderRadius: "var(--wssh-radius-sm)",
              padding: "var(--wssh-space-2) var(--wssh-space-4)",
              cursor: "pointer",
            }}
          >
            {item}
          </button>
        ))}
      </div>
      <div style={{ overflow: "auto" }}>
        {tab === "时间线" && (selected ? <Detail record={selected} onBack={() => setSelected(null)} /> : <Timeline records={records} onSelect={setSelected} />)}
        {tab === "归档" && <Timeline records={records} onSelect={setSelected} />}
        {tab === "设置" && <SettingsPanel />}
      </div>
    </div>
  );
}
