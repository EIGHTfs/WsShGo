import { useCallback, useEffect, useState } from "react";
import { getFiles } from "../core/api";
import type { DirectoryListing, FileEntry } from "../core/types";
import { ArrowUpIcon, FileIcon, FolderIcon, RefreshIcon } from "./Icons";

// 文件大小单位与换算基数：1024 进制，与 df/ls 的 -B1 字节输出对应。
const FILE_SIZE_UNITS = ["B", "KB", "MB", "GB", "TB"];
const BYTES_PER_UNIT = 1024;
const ROOT_PATH = "/";

function formatFileSize(bytes: number): string {
  if (bytes < BYTES_PER_UNIT) {
    return `${bytes} B`;
  }
  let value = bytes;
  let unitIndex = 0;
  while (value >= BYTES_PER_UNIT && unitIndex < FILE_SIZE_UNITS.length - 1) {
    value /= BYTES_PER_UNIT;
    unitIndex += 1;
  }
  return `${value.toFixed(1)} ${FILE_SIZE_UNITS[unitIndex]}`;
}

// 文件管理左栏面板：只读浏览目标主机目录。
// 下载/上传后续在同一模块内扩展，这里保持纯浏览，不提供任何写操作入口。
export default function FilePanel({ termId }: { termId: string | null }) {
  const [listing, setListing] = useState<DirectoryListing | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadPath = useCallback(
    (targetPath: string) => {
      if (!termId) {
        return;
      }
      setIsLoading(true);
      getFiles(termId, targetPath)
        .then((value) => {
          setListing(value);
          setErrorMessage(null);
        })
        .catch(() => {
          // 目录不可读时保留上一次列表，只提示错误，避免面板闪空。
          setErrorMessage("读取目录失败（可能不存在或无权访问）");
        })
        .finally(() => setIsLoading(false));
    },
    [termId],
  );

  // 会话切换时回到根目录重新加载。
  useEffect(() => {
    setListing(null);
    loadPath(ROOT_PATH);
  }, [loadPath]);

  if (!termId) {
    return (
      <div style={{ padding: "var(--wssh-space-4)", color: "var(--wssh-muted)", fontSize: "var(--wssh-text-sm)" }}>
        请先选择或新建一个会话
      </div>
    );
  }

  const currentPath = listing?.path ?? ROOT_PATH;
  const canGoUp = currentPath !== ROOT_PATH;

  return (
    <div style={{ display: "grid", gridTemplateRows: "auto auto 1fr auto", height: "100%", minHeight: 0 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "var(--wssh-space-2)",
          padding: "var(--wssh-space-2) var(--wssh-space-3)",
          borderBottom: "1px solid var(--wssh-line)",
        }}
      >
        <strong style={{ fontSize: "var(--wssh-text-sm)" }}>文件管理</strong>
        <div style={{ marginLeft: "auto", display: "flex", gap: "var(--wssh-space-1)" }}>
          <button
            type="button"
            title="返回上级目录"
            aria-label="返回上级目录"
            disabled={!canGoUp}
            onClick={() => listing && loadPath(listing.parent)}
            style={iconButtonStyle(canGoUp)}
          >
            <ArrowUpIcon size={15} />
          </button>
          <button
            type="button"
            title="刷新当前目录"
            aria-label="刷新当前目录"
            onClick={() => loadPath(currentPath)}
            style={iconButtonStyle(true)}
          >
            <RefreshIcon size={15} />
          </button>
        </div>
      </div>

      <div
        title={currentPath}
        style={{
          padding: "var(--wssh-space-2) var(--wssh-space-3)",
          color: "var(--wssh-muted)",
          fontSize: "var(--wssh-text-xs)",
          fontFamily: "var(--wssh-font-mono)",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          borderBottom: "1px solid var(--wssh-line)",
        }}
      >
        {currentPath}
      </div>

      <div style={{ overflow: "auto", minHeight: 0, padding: "var(--wssh-space-1)" }}>
        {isLoading && !listing && (
          <div style={{ padding: "var(--wssh-space-4)", color: "var(--wssh-muted)", fontSize: "var(--wssh-text-sm)" }}>
            读取中…
          </div>
        )}
        {errorMessage && (
          <div style={{ padding: "var(--wssh-space-3)", color: "var(--wssh-danger)", fontSize: "var(--wssh-text-xs)" }}>
            {errorMessage}
          </div>
        )}
        {listing && listing.entries.length === 0 && !isLoading && (
          <div style={{ padding: "var(--wssh-space-4)", color: "var(--wssh-muted)", fontSize: "var(--wssh-text-sm)" }}>
            空目录
          </div>
        )}
        {listing?.entries.map((entry) => (
          <FileRow key={entry.name} entry={entry} onOpenDirectory={(name) => loadPath(joinPath(currentPath, name))} />
        ))}
      </div>

      <div
        style={{
          padding: "var(--wssh-space-2) var(--wssh-space-3)",
          borderTop: "1px solid var(--wssh-line)",
          color: "var(--wssh-muted)",
          fontSize: "var(--wssh-text-xs)",
        }}
      >
        只读浏览 · 点击目录进入
      </div>
    </div>
  );
}

// joinPath 拼接目录路径，根目录不产生双斜杠。
function joinPath(base: string, name: string): string {
  return base === ROOT_PATH ? `/${name}` : `${base}/${name}`;
}

// FileRow 是单个目录项：目录可点击进入，文件仅展示（只读浏览阶段不提供下载）。
function FileRow({ entry, onOpenDirectory }: { entry: FileEntry; onOpenDirectory: (name: string) => void }) {
  const isDirectory = entry.type === "dir";
  const rowStyle: React.CSSProperties = {
    display: "flex",
    alignItems: "center",
    gap: "var(--wssh-space-2)",
    width: "100%",
    padding: "var(--wssh-space-2)",
    background: "transparent",
    border: 0,
    borderRadius: "var(--wssh-radius-sm)",
    color: "var(--wssh-fg)",
    font: "inherit",
    fontSize: "var(--wssh-text-sm)",
    textAlign: "left",
    cursor: isDirectory ? "pointer" : "default",
  };
  const content = (
    <>
      <span style={{ color: isDirectory ? "var(--wssh-accent)" : "var(--wssh-muted)", flex: "none", display: "grid" }}>
        {isDirectory ? <FolderIcon size={15} /> : <FileIcon size={15} />}
      </span>
      <span title={entry.name} style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {entry.name}
      </span>
      {!isDirectory && (
        <span style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)", flex: "none" }}>
          {formatFileSize(entry.size_bytes)}
        </span>
      )}
    </>
  );
  if (!isDirectory) {
    return (
      <div style={rowStyle} title={`${entry.mode} · ${entry.owner} · ${entry.modified}`}>
        {content}
      </div>
    );
  }
  return (
    <button type="button" style={rowStyle} onClick={() => onOpenDirectory(entry.name)} title={`${entry.mode} · ${entry.owner} · ${entry.modified}`}>
      {content}
    </button>
  );
}

// iconButtonStyle 按可用状态给图标按钮样式；禁用时降低对比度且不可点。
function iconButtonStyle(isEnabled: boolean): React.CSSProperties {
  return {
    display: "grid",
    placeItems: "center",
    width: 26,
    height: 26,
    background: "transparent",
    border: "1px solid var(--wssh-line)",
    borderRadius: "var(--wssh-radius-sm)",
    color: isEnabled ? "var(--wssh-muted)" : "var(--wssh-line)",
    cursor: isEnabled ? "pointer" : "not-allowed",
  };
}
