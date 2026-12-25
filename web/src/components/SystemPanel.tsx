import { useEffect, useState } from "react";
import type { SystemStats } from "../core/types";
import { getSystemStats } from "../core/api";

// 具名常量：状态刷新间隔与字节换算，集中定义避免散落魔数。
// 目标机采集要新建 SSH 连接，开销比读本机 /proc 大，所以用较长间隔。
const STATS_REFRESH_MS = 5000;
const BYTES_PER_GIGABYTE = 1024 * 1024 * 1024;
// 磁盘列表区最大高度：约容纳 3 条盘（每条约 54px + 间距）。
// 多盘 NAS 有十几块盘，不限高会把右侧栏撑到整页超高；超出部分在区域内滚动。
const DISK_LIST_MAX_HEIGHT = "200px";

// 把字节数格式化成 GB 文本，供内存/磁盘容量显示。
function formatGigabytes(byteCount: number): string {
  return `${(byteCount / BYTES_PER_GIGABYTE).toFixed(1)} GB`;
}

// 进度条：PVE 风格细条，颜色按占用率分级（绿/黄/红）。
function MeterBar({ percent }: { percent: number }) {
  const level = percent >= 85 ? "var(--wssh-danger)" : percent >= 65 ? "var(--wssh-warning)" : "var(--wssh-accent)";
  return (
    <div
      style={{
        height: "6px",
        borderRadius: "var(--wssh-radius-sm)",
        background: "var(--wssh-surface-2)",
        overflow: "hidden",
      }}
    >
      <div style={{ width: `${Math.min(percent, 100)}%`, height: "100%", background: level }} />
    </div>
  );
}

// SystemPanel 显示网关本机 CPU/内存/磁盘/负载。
// compact=true 时用于空状态的横向宽条，false 时用于会话页右侧竖栏。
// termId 为空取网关本机，有值取目标主机——同一个组件、同一个 API，靠参数分流。
export default function SystemPanel({ compact = false, isNarrow = false, termId }: { compact?: boolean; isNarrow?: boolean; termId?: string }) {
  const [stats, setStats] = useState<SystemStats | null>(null);

  useEffect(() => {
    let active = true;
    let inFlight = false;
    // 切换会话时清掉旧会话的数据，避免短暂显示上一次的状态。
    setStats(null);
    const load = () => {
      if (inFlight) {
        return;
      }
      inFlight = true;
      getSystemStats(termId)
        .then((value) => {
          if (active) {
            setStats(value);
          }
        })
        .catch(() => {
          // 采集失败时保留上一次数据，不打断界面。
        })
        .finally(() => {
          inFlight = false;
        });
    };
    load();
    const timer = window.setInterval(load, STATS_REFRESH_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [termId]);

  if (!stats) {
    return <div style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-sm)" }}>正在读取系统状态…</div>;
  }

  // CPU/内存走通用指标条；磁盘在竖栏里是逐块列表，compact 仍用单块摘要。
  const metricRows = [
    { label: "CPU", value: `${stats.cpu_percent.toFixed(0)}%`, sub: `${stats.cpu_cores} 核`, percent: stats.cpu_percent },
    {
      label: "内存",
      value: `${stats.memory_percent.toFixed(0)}%`,
      sub: `${formatGigabytes(stats.memory_used_bytes)} / ${formatGigabytes(stats.memory_total_bytes)}`,
      percent: stats.memory_percent,
    },
  ];
  const diskSummaryRow = {
    label: "磁盘",
    value: `${stats.disk_percent.toFixed(0)}%`,
    sub: `${formatGigabytes(stats.disk_used_bytes)} / ${formatGigabytes(stats.disk_total_bytes)}`,
    percent: stats.disk_percent,
  };
  // 后端按设备去重并按容量降序；旧数据没有 disks 时退回单块摘要。
  const disks = stats.disks && stats.disks.length > 0
    ? stats.disks
    : [{
        device: stats.disk_path,
        mount_point: stats.disk_path,
        total_bytes: stats.disk_total_bytes,
        used_bytes: stats.disk_used_bytes,
        percent: stats.disk_percent,
      }];

  if (compact) {
    return (
      <div
        style={{
          display: "grid",
          gridTemplateColumns: isNarrow ? "1fr" : "repeat(3, 1fr)",
          gap: "var(--wssh-space-4)",
          border: "1px solid var(--wssh-line)",
          borderRadius: "var(--wssh-radius)",
          background: "var(--wssh-surface)",
          padding: "var(--wssh-space-4)",
          width: "min(720px, 100%)",
        }}
      >
        {[...metricRows, diskSummaryRow].map((row) => (
          <div key={row.label} style={{ display: "grid", gap: "var(--wssh-space-2)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "var(--wssh-text-sm)" }}>
              <span style={{ color: "var(--wssh-muted)" }}>{row.label}</span>
              <span style={{ color: "var(--wssh-fg)" }}>{row.value}</span>
            </div>
            <MeterBar percent={row.percent} />
            <div style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)" }}>{row.sub}</div>
          </div>
        ))}
        <div style={{ gridColumn: "1 / -1", color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)" }}>
          负载 {stats.load_average.map((value) => value.toFixed(2)).join("  ")}
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gap: "var(--wssh-space-4)", padding: "var(--wssh-space-4)" }}>
      <div style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-sm)", letterSpacing: "0.08em" }}>
        {termId ? "目标主机" : "系统状态"}
      </div>
      {metricRows.map((row) => (
        <div key={row.label} style={{ display: "grid", gap: "var(--wssh-space-2)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: "var(--wssh-text-sm)" }}>
            <span style={{ color: "var(--wssh-muted)" }}>{row.label}</span>
            <span>{row.value}</span>
          </div>
          <MeterBar percent={row.percent} />
          <div style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)" }}>{row.sub}</div>
        </div>
      ))}
      <div style={{ display: "grid", gap: "var(--wssh-space-2)" }}>
        <div style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-sm)", letterSpacing: "0.08em" }}>
          磁盘 ({disks.length})
        </div>
        {/* 固定高度滚动区：多盘 NAS 十几块盘不限高会把右侧栏撑到整页超高。 */}
        <div
          style={{
            maxHeight: DISK_LIST_MAX_HEIGHT,
            overflowY: "auto",
            display: "grid",
            gap: "var(--wssh-space-3)",
            // 滚动条占位，避免内容贴边被裁。
            paddingRight: "var(--wssh-space-1)",
          }}
        >
          {disks.map((disk) => (
            <div key={disk.device} style={{ display: "grid", gap: "var(--wssh-space-2)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: "var(--wssh-space-2)", fontSize: "var(--wssh-text-sm)" }}>
                <span
                  title={disk.mount_point}
                  style={{ color: "var(--wssh-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                >
                  {disk.mount_point}
                </span>
                <span style={{ flex: "none" }}>{disk.percent.toFixed(0)}%</span>
              </div>
              <MeterBar percent={disk.percent} />
              <div style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)" }}>
                {formatGigabytes(disk.used_bytes)} / {formatGigabytes(disk.total_bytes)}
              </div>
            </div>
          ))}
        </div>
      </div>
      <div style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)" }}>
        负载 {stats.load_average.map((value) => value.toFixed(2)).join("  ")}
      </div>
    </div>
  );
}
