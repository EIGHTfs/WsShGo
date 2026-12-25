import { useCallback, useEffect, useState } from "react";
import type { TraceRecord } from "../core/types";
import { getTraces } from "../core/api";
import { RefreshIcon } from "./Icons";

// 左栏空间有限，只保留「时间线」与「设置」两个页签；详情在时间线内点开。
const TRACE_TABS = ["时间线", "设置"] as const;
type TraceTab = (typeof TRACE_TABS)[number];

// 轨迹输出区限高，避免长输出把左栏撑到整页超高。
const TRACE_OUTPUT_MAX_HEIGHT = "240px";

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

// Timeline 是左栏紧凑时间线：每条两行（时间+来源 / 命令），点击看详情。
function Timeline({ records, onSelect }: { records: TraceRecord[]; onSelect: (record: TraceRecord) => void }) {
  if (records.length === 0) {
    return (
      <div style={{ color: "var(--wssh-muted)", padding: "var(--wssh-space-4)", fontSize: "var(--wssh-text-sm)" }}>
        暂无轨迹记录
      </div>
    );
  }
  return (
    <div style={{ display: "grid", gap: "var(--wssh-space-1)", padding: "var(--wssh-space-1)" }}>
      {records.map((record) => (
        <button
          key={record.trace_id}
          type="button"
          onClick={() => onSelect(record)}
          style={{
            display: "grid",
            gap: "2px",
            textAlign: "left",
            background: "var(--wssh-surface-2)",
            border: "1px solid var(--wssh-line)",
            borderRadius: "var(--wssh-radius-sm)",
            padding: "var(--wssh-space-2)",
            cursor: "pointer",
            color: "var(--wssh-fg)",
            font: "inherit",
          }}
        >
          <span style={{ display: "flex", alignItems: "center", gap: "var(--wssh-space-2)", fontSize: "var(--wssh-text-xs)" }}>
            <span style={{ color: "var(--wssh-muted)" }}>
              {new Date(record.ended_at).toLocaleTimeString("zh-CN", { hour12: false })}
            </span>
            <span style={{ color: actorColor(record.actor) }}>
              {record.rejected ? "拦截" : actorLabel(record.actor)}
            </span>
            <span style={{ marginLeft: "auto", color: "var(--wssh-muted)" }}>{record.duration_ms}ms</span>
          </span>
          <span
            style={{
              fontSize: "var(--wssh-text-sm)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              fontFamily: "var(--wssh-font-mono)",
            }}
          >
            {record.rejected ? "✕ " : ""}
            {record.command}
          </span>
        </button>
      ))}
    </div>
  );
}

// Detail 是单条轨迹详情：输入输出、退出码、哈希链；输出区限高滚动。
function Detail({ record, onBack }: { record: TraceRecord; onBack: () => void }) {
  return (
    <div style={{ padding: "var(--wssh-space-3)", display: "grid", gap: "var(--wssh-space-3)" }}>
      <button
        type="button"
        onClick={onBack}
        style={{ background: "transparent", border: 0, color: "var(--wssh-accent)", cursor: "pointer", justifySelf: "start", font: "inherit", fontSize: "var(--wssh-text-sm)" }}
      >
        ← 返回时间线
      </button>
      <div style={{ fontSize: "var(--wssh-text-sm)", fontWeight: 600, fontFamily: "var(--wssh-font-mono)", wordBreak: "break-all" }}>
        {record.command}
      </div>
      <div style={{ display: "grid", gap: "2px", color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)" }}>
        <span>来源 {actorLabel(record.actor)}</span>
        <span>耗时 {record.duration_ms}ms</span>
        <span>退出码 {record.exit_code}</span>
        <span>目录 {record.cwd || "-"}</span>
      </div>
      {record.rejected && (
        <div style={{ color: "var(--wssh-danger)", fontSize: "var(--wssh-text-xs)" }}>已拦截：{record.block_rule}</div>
      )}
      <pre
        style={{
          margin: 0,
          padding: "var(--wssh-space-2)",
          background: "var(--wssh-surface-2)",
          borderRadius: "var(--wssh-radius-sm)",
          fontFamily: "var(--wssh-font-mono)",
          fontSize: "var(--wssh-text-xs)",
          overflow: "auto",
          maxHeight: TRACE_OUTPUT_MAX_HEIGHT,
          whiteSpace: "pre-wrap",
          wordBreak: "break-all",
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

// SettingsPanel 是说明性面板：采样/脱敏/保留周期由后端配置文件控制，这里只读展示规则位置。
function SettingsPanel() {
  return (
    <div style={{ padding: "var(--wssh-space-3)", display: "grid", gap: "var(--wssh-space-2)", color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)" }}>
      <div style={{ color: "var(--wssh-fg)", fontSize: "var(--wssh-text-sm)" }}>录制设置</div>
      <div>采样策略　全量记录（命令 + 输出）</div>
      <div>脱敏规则　密码 / Token / 邮箱 / 私钥（写入前自动应用）</div>
      <div>哈希链　　启用，每条记录串接不可篡改</div>
      <div>拦截规则　guard-rules.json（服务端配置文件，重启生效）</div>
      <div>说明：录制在写入前脱敏，敏感字节不落盘；脱敏降低风险但不等于零风险，敏感环境应关闭录制。</div>
    </div>
  );
}

// TracePanel 是左栏轨迹面板：拉取当前会话的记录，在时间线与详情间切换。
// 传 termId 时只看该会话的轨迹；不传则看全部（网关视角）。
export default function TracePanel({ termId }: { termId?: string | null }) {
  const [tab, setTab] = useState<TraceTab>("时间线");
  const [records, setRecords] = useState<TraceRecord[]>([]);
  const [selected, setSelected] = useState<TraceRecord | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const loadRecords = useCallback(() => {
    setIsLoading(true);
    getTraces(termId ?? "", "")
      .then((value) => {
        setRecords(value);
        setSelected(null);
      })
      .catch(() => setRecords([]))
      .finally(() => setIsLoading(false));
  }, [termId]);

  useEffect(() => {
    loadRecords();
  }, [loadRecords]);

  return (
    <div style={{ display: "grid", gridTemplateRows: "auto 1fr", height: "100%", minHeight: 0 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "var(--wssh-space-1)",
          padding: "var(--wssh-space-2) var(--wssh-space-3)",
          borderBottom: "1px solid var(--wssh-line)",
        }}
      >
        <strong style={{ fontSize: "var(--wssh-text-sm)", marginRight: "auto" }}>SSH 轨迹</strong>
        {TRACE_TABS.map((item) => (
          <button
            key={item}
            type="button"
            onClick={() => {
              setTab(item);
              setSelected(null);
            }}
            style={{
              background: tab === item ? "var(--wssh-accent-soft)" : "transparent",
              color: tab === item ? "var(--wssh-accent)" : "var(--wssh-muted)",
              border: "1px solid var(--wssh-line)",
              borderRadius: "var(--wssh-radius-sm)",
              padding: "2px var(--wssh-space-2)",
              cursor: "pointer",
              font: "inherit",
              fontSize: "var(--wssh-text-xs)",
            }}
          >
            {item}
          </button>
        ))}
        <button
          type="button"
          title="刷新轨迹"
          aria-label="刷新轨迹"
          onClick={loadRecords}
          style={{
            display: "grid",
            placeItems: "center",
            width: 26,
            height: 26,
            background: "transparent",
            border: "1px solid var(--wssh-line)",
            borderRadius: "var(--wssh-radius-sm)",
            color: "var(--wssh-muted)",
            cursor: "pointer",
          }}
        >
          <RefreshIcon size={14} />
        </button>
      </div>
      <div style={{ overflow: "auto", minHeight: 0 }}>
        {tab === "时间线" &&
          (selected ? (
            <Detail record={selected} onBack={() => setSelected(null)} />
          ) : (
            <>
              {isLoading && records.length === 0 && (
                <div style={{ padding: "var(--wssh-space-4)", color: "var(--wssh-muted)", fontSize: "var(--wssh-text-sm)" }}>
                  读取中…
                </div>
              )}
              <Timeline records={records} onSelect={setSelected} />
            </>
          ))}
        {tab === "设置" && <SettingsPanel />}
      </div>
    </div>
  );
}
