import { useCallback, useEffect, useRef, useState } from "react";
import {
  chmodPath,
  deletePath,
  downloadPath,
  getFileContent,
  getFiles,
  makeDirectory,
  renamePath,
  saveFileContent,
  touchFile,
  uploadArchive,
  uploadFiles,
} from "../core/api";
import type { DirectoryListing, FileEntry, TextFileResult } from "../core/types";
import { ArrowUpIcon, CloseIcon, DownloadIcon, FileIcon, FolderIcon, PencilIcon, RefreshIcon, TrashIcon, UploadIcon } from "./Icons";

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

// joinPath 拼接目录路径，根目录不产生双斜杠。
function joinPath(base: string, name: string): string {
  if (name.startsWith("/")) {
    return name;
  }
  return base === ROOT_PATH ? `/${name}` : `${base}/${name}`;
}

// 当前打开的弹层：新建目录/文件、重命名、删除确认、文本预览。
type DialogState =
  | { kind: "mkdir" }
  | { kind: "touch" }
  | { kind: "rename"; entry: FileEntry }
  | { kind: "delete"; entry: FileEntry }
  | { kind: "preview"; entry: FileEntry; loading: boolean; result: TextFileResult | null; error: string | null };

// 文件管理左栏面板：浏览 + 下载、新建、重命名、删除、读取文本。
export default function FilePanel({ termId }: { termId: string | null }) {
  const [listing, setListing] = useState<DirectoryListing | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [nameInput, setNameInput] = useState("");
  // 文本编辑与权限弹层状态。
  const [editContent, setEditContent] = useState("");
  const [chmodMode, setChmodMode] = useState("");
  const [chmodRecursive, setChmodRecursive] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const archiveInputRef = useRef<HTMLInputElement | null>(null);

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

  const currentPath = listing?.path ?? ROOT_PATH;

  const runAction = useCallback(async (work: () => Promise<void>) => {
    setBusy(true);
    setActionError(null);
    try {
      await work();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }, []);

  // 打开名称输入框（新建目录/文件、重命名）。
  const openNameDialog = (kind: "mkdir" | "touch" | "rename", entry?: FileEntry) => {
    setActionError(null);
    if (kind === "rename" && entry) {
      setNameInput(entry.name);
      setDialog({ kind: "rename", entry });
      return;
    }
    setNameInput("");
    if (kind === "touch") {
      setDialog({ kind: "touch" });
      return;
    }
    setDialog({ kind: "mkdir" });
  };

  const confirmNameDialog = () => {
    if (!termId || !dialog) {
      return;
    }
    const name = nameInput.trim();
    if (!name) {
      setActionError("名称不能为空");
      return;
    }
    const targetPath = joinPath(currentPath, name);
    void runAction(async () => {
      if (dialog.kind === "mkdir") {
        await makeDirectory(termId, targetPath);
      } else if (dialog.kind === "touch") {
        await touchFile(termId, targetPath);
      } else if (dialog.kind === "rename") {
        await renamePath(termId, joinPath(currentPath, dialog.entry.name), targetPath);
      }
      setDialog(null);
      loadPath(currentPath);
    });
  };

  const confirmDelete = () => {
    if (!termId || !dialog || dialog.kind !== "delete") {
      return;
    }
    const targetPath = joinPath(currentPath, dialog.entry.name);
    void runAction(async () => {
      await deletePath(termId, targetPath);
      setDialog(null);
      loadPath(currentPath);
    });
  };

  const handleDownload = (entry: FileEntry) => {
    if (!termId) {
      return;
    }
    void runAction(async () => {
      await downloadPath(termId, joinPath(currentPath, entry.name));
    });
  };

  // 打开文本预览：先展示加载中，再填入后端返回的结果（超限/二进制由后端标记）。
  const openPreview = (entry: FileEntry) => {
    if (!termId) {
      return;
    }
    setDialog({ kind: "preview", entry, loading: true, result: null, error: null });
    setEditContent("");
    setChmodMode("");
    setChmodRecursive(false);
    getFileContent(termId, joinPath(currentPath, entry.name))
      .then((result) => {
        setEditContent(result.content ?? "");
        setDialog((previous) => (previous && previous.kind === "preview" ? { ...previous, loading: false, result } : previous));
      })
      .catch((error: unknown) => {
        setDialog((previous) =>
          previous && previous.kind === "preview"
            ? { ...previous, loading: false, error: error instanceof Error ? error.message : String(error) }
            : previous,
        );
      });
  };

  // 保存文本内容到目标文件。
  const handleSaveContent = () => {
    if (!termId || !dialog || dialog.kind !== "preview") {
      return;
    }
    const targetPath = joinPath(currentPath, dialog.entry.name);
    void runAction(async () => {
      await saveFileContent(termId, targetPath, editContent);
      loadPath(currentPath);
    });
  };

  // 应用权限修改。
  const handleChmod = () => {
    if (!termId || !dialog || dialog.kind !== "preview") {
      return;
    }
    const targetPath = joinPath(currentPath, dialog.entry.name);
    void runAction(async () => {
      await chmodPath(termId, targetPath, chmodMode.trim(), chmodRecursive);
      loadPath(currentPath);
    });
  };

  // 上传普通文件到当前目录。
  const handleUploadFiles = (fileList: FileList | null) => {
    if (!termId || !fileList || fileList.length === 0) {
      return;
    }
    const files = Array.from(fileList);
    void runAction(async () => {
      const result = await uploadFiles(termId, currentPath, files);
      if (result.failed > 0) {
        setActionError(`上传失败 ${result.failed} 个: ${result.errors.join("; ")}`);
      }
      loadPath(currentPath);
    });
    if (uploadInputRef.current) {
      uploadInputRef.current.value = "";
    }
  };

  // 上传归档并解压到当前目录。
  const handleUploadArchive = (fileList: FileList | null) => {
    if (!termId || !fileList || fileList.length === 0) {
      return;
    }
    const archive = fileList[0];
    void runAction(async () => {
      await uploadArchive(termId, currentPath, archive);
      loadPath(currentPath);
    });
    if (archiveInputRef.current) {
      archiveInputRef.current.value = "";
    }
  };

  if (!termId) {
    return (
      <div style={{ padding: "var(--wssh-space-4)", color: "var(--wssh-muted)", fontSize: "var(--wssh-text-sm)" }}>
        请先选择或新建一个会话
      </div>
    );
  }

  const canGoUp = currentPath !== ROOT_PATH;

  return (
    <div style={{ display: "grid", gridTemplateRows: "auto auto auto 1fr auto", height: "100%", minHeight: 0 }}>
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
        style={{
          display: "flex",
          alignItems: "center",
          gap: "var(--wssh-space-1)",
          padding: "var(--wssh-space-1) var(--wssh-space-3)",
          borderBottom: "1px solid var(--wssh-line)",
        }}
      >
        <button type="button" title="新建目录" aria-label="新建目录" onClick={() => openNameDialog("mkdir")} style={miniTextButtonStyle}>
          目录+
        </button>
        <button type="button" title="新建文件" aria-label="新建文件" onClick={() => openNameDialog("touch")} style={miniTextButtonStyle}>
          文件+
        </button>
        <button type="button" title="上传文件到当前目录" aria-label="上传文件" onClick={() => uploadInputRef.current?.click()} style={miniTextButtonStyle}>
          上传
        </button>
        <button type="button" title="上传归档并解压（tar.gz / zip）" aria-label="上传归档并解压" onClick={() => archiveInputRef.current?.click()} style={miniTextButtonStyle}>
          解压
        </button>
        <input
          ref={uploadInputRef}
          type="file"
          multiple
          style={{ display: "none" }}
          onChange={(event) => handleUploadFiles(event.target.files)}
        />
        <input
          ref={archiveInputRef}
          type="file"
          accept=".tar.gz,.tgz,.zip"
          style={{ display: "none" }}
          onChange={(event) => handleUploadArchive(event.target.files)}
        />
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
          <FileRow
            key={entry.name}
            entry={entry}
            disabled={busy}
            onOpenDirectory={(name) => loadPath(joinPath(currentPath, name))}
            onPreview={openPreview}
            onDownload={handleDownload}
            onRename={(item) => openNameDialog("rename", item)}
            onDelete={(item) => setDialog({ kind: "delete", entry: item })}
          />
        ))}
      </div>

      <div
        style={{
          padding: "var(--wssh-space-2) var(--wssh-space-3)",
          borderTop: "1px solid var(--wssh-line)",
          color: actionError ? "var(--wssh-danger)" : "var(--wssh-muted)",
          fontSize: "var(--wssh-text-xs)",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
        title={actionError ?? undefined}
      >
        {actionError ?? "点击文件名预览 · 目录点击进入"}
      </div>

      {dialog && (
        <FileDialogShell
          title={
            dialog.kind === "mkdir"
              ? "新建目录"
              : dialog.kind === "touch"
                ? "新建文件"
                : dialog.kind === "rename"
                  ? "重命名"
                  : dialog.kind === "delete"
                    ? "确认删除"
                    : dialog.entry.name
          }
          onClose={() => {
            setDialog(null);
            setActionError(null);
          }}
        >
          {(dialog.kind === "mkdir" || dialog.kind === "touch" || dialog.kind === "rename") && (
            <div style={{ display: "grid", gap: "var(--wssh-space-2)" }}>
              <input
                autoFocus
                value={nameInput}
                onChange={(event) => setNameInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    confirmNameDialog();
                  }
                  if (event.key === "Escape") {
                    setDialog(null);
                  }
                }}
                placeholder={dialog.kind === "rename" ? "新名称" : "名称"}
                style={textInputStyle}
              />
              <div style={{ display: "flex", gap: "var(--wssh-space-2)", justifyContent: "flex-end" }}>
                <button type="button" onClick={() => setDialog(null)} style={miniTextButtonStyle}>
                  取消
                </button>
                <button type="button" disabled={busy} onClick={confirmNameDialog} style={primaryButtonStyle(busy)}>
                  确定
                </button>
              </div>
            </div>
          )}

          {dialog.kind === "delete" && (
            <div style={{ display: "grid", gap: "var(--wssh-space-2)" }}>
              <div style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)", wordBreak: "break-all" }}>
                删除 {joinPath(currentPath, dialog.entry.name)}？目录会连同里面内容一起删除。
              </div>
              <div style={{ display: "flex", gap: "var(--wssh-space-2)", justifyContent: "flex-end" }}>
                <button type="button" onClick={() => setDialog(null)} style={miniTextButtonStyle}>
                  取消
                </button>
                <button type="button" disabled={busy} onClick={confirmDelete} style={dangerButtonStyle(busy)}>
                  删除
                </button>
              </div>
            </div>
          )}

          {dialog.kind === "preview" && (
            <div style={{ display: "grid", gap: "var(--wssh-space-2)" }}>
              <div
                style={{
                  color: "var(--wssh-muted)",
                  fontSize: "var(--wssh-text-xs)",
                  fontFamily: "var(--wssh-font-mono)",
                  wordBreak: "break-all",
                }}
              >
                {dialog.entry.mode} · {dialog.entry.owner} · {dialog.entry.modified}
                {dialog.result ? ` · ${formatFileSize(dialog.result.size_bytes)}` : ""}
              </div>
              {dialog.loading && <div style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)" }}>读取中…</div>}
              {dialog.error && <div style={{ color: "var(--wssh-danger)", fontSize: "var(--wssh-text-xs)" }}>{dialog.error}</div>}
              {dialog.result && dialog.result.too_large && (
                <div style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)" }}>
                  文件过大（{formatFileSize(dialog.result.size_bytes)}），不在此预览，请下载查看。
                </div>
              )}
              {dialog.result && dialog.result.binary && (
                <div style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)" }}>
                  二进制文件（{formatFileSize(dialog.result.size_bytes)}），不在此预览，请下载查看。
                </div>
              )}
              {dialog.result && !dialog.result.too_large && !dialog.result.binary && (
                <>
                  <textarea
                    value={editContent}
                    onChange={(event) => setEditContent(event.target.value)}
                    spellCheck={false}
                    rows={14}
                    style={{
                      width: "100%",
                      minHeight: "160px",
                      maxHeight: "50vh",
                      overflow: "auto",
                      resize: "vertical",
                      padding: "var(--wssh-space-2)",
                      background: "var(--wssh-surface-2)",
                      color: "var(--wssh-fg)",
                      border: "1px solid var(--wssh-line)",
                      borderRadius: "var(--wssh-radius-sm)",
                      fontFamily: "var(--wssh-font-mono)",
                      fontSize: "var(--wssh-text-xs)",
                      whiteSpace: "pre",
                    }}
                  />
                  <div style={{ display: "flex", justifyContent: "flex-end" }}>
                    <button type="button" disabled={busy} onClick={handleSaveContent} style={primaryButtonStyle(busy)}>
                      保存
                    </button>
                  </div>
                </>
              )}
              <div style={{ display: "flex", alignItems: "center", gap: "var(--wssh-space-2)" }}>
                <input
                  value={chmodMode}
                  onChange={(event) => setChmodMode(event.target.value)}
                  placeholder="权限如 644"
                  style={{ ...textInputStyle, width: 96, padding: "var(--wssh-space-1)" }}
                />
                <label style={{ display: "flex", alignItems: "center", gap: 4, color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)", cursor: "pointer" }}>
                  <input type="checkbox" checked={chmodRecursive} onChange={(event) => setChmodRecursive(event.target.checked)} />
                  递归
                </label>
                <button
                  type="button"
                  disabled={busy || chmodMode.trim() === ""}
                  onClick={handleChmod}
                  style={miniTextButtonStyle}
                >
                  改权限
                </button>
              </div>
            </div>
          )}
        </FileDialogShell>
      )}
    </div>
  );
}

// FileDialogShell 是文件管理的弹层外壳：固定定位半透明遮罩 + 居中卡片。
function FileDialogShell({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div
      role="presentation"
      onClick={onClose}
      style={{ position: "fixed", inset: 0, zIndex: 60, background: "rgba(5, 10, 20, 0.6)", display: "grid", placeItems: "center", padding: "var(--wssh-space-4)" }}
    >
      <div
        role="dialog"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
        style={{
          width: "min(520px, 92vw)",
          maxHeight: "86vh",
          overflow: "auto",
          background: "var(--wssh-surface)",
          border: "1px solid var(--wssh-line)",
          borderRadius: "var(--wssh-radius)",
          padding: "var(--wssh-space-3)",
          display: "grid",
          gap: "var(--wssh-space-2)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "var(--wssh-space-2)" }}>
          <strong style={{ fontSize: "var(--wssh-text-sm)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{title}</strong>
          <button type="button" aria-label="关闭" title="关闭" onClick={onClose} style={{ ...iconButtonStyle(true), marginLeft: "auto" }}>
            <CloseIcon size={14} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

// FileRow 是单个目录项：目录可点击进入，文件可点击预览；右侧有下载/重命名/删除按钮。
function FileRow({
  entry,
  disabled,
  onOpenDirectory,
  onPreview,
  onDownload,
  onRename,
  onDelete,
}: {
  entry: FileEntry;
  disabled: boolean;
  onOpenDirectory: (name: string) => void;
  onPreview: (entry: FileEntry) => void;
  onDownload: (entry: FileEntry) => void;
  onRename: (entry: FileEntry) => void;
  onDelete: (entry: FileEntry) => void;
}) {
  const isDirectory = entry.type === "dir";
  const rowStyle: React.CSSProperties = {
    display: "flex",
    alignItems: "center",
    gap: "var(--wssh-space-2)",
    width: "100%",
    padding: "var(--wssh-space-1) var(--wssh-space-2)",
    background: "transparent",
    border: 0,
    borderRadius: "var(--wssh-radius-sm)",
    color: "var(--wssh-fg)",
    font: "inherit",
    fontSize: "var(--wssh-text-sm)",
    textAlign: "left",
  };
  const titleAttr = `${entry.mode} · ${entry.owner} · ${entry.modified}`;
  const nameButtonStyle: React.CSSProperties = {
    flex: 1,
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    gap: "var(--wssh-space-2)",
    background: "transparent",
    border: 0,
    color: "inherit",
    font: "inherit",
    textAlign: "left",
    cursor: "pointer",
    padding: 0,
  };
  return (
    <div style={rowStyle} title={titleAttr}>
      <button
        type="button"
        style={nameButtonStyle}
        disabled={disabled}
        onClick={() => (isDirectory ? onOpenDirectory(entry.name) : onPreview(entry))}
      >
        <span style={{ color: isDirectory ? "var(--wssh-accent)" : "var(--wssh-muted)", flex: "none", display: "grid" }}>
          {isDirectory ? <FolderIcon size={15} /> : <FileIcon size={15} />}
        </span>
        <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{entry.name}</span>
        {!isDirectory && (
          <span style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)", flex: "none" }}>{formatFileSize(entry.size_bytes)}</span>
        )}
      </button>
      <button type="button" title="下载" aria-label="下载" disabled={disabled} onClick={() => onDownload(entry)} style={iconButtonStyle(!disabled)}>
        <DownloadIcon size={14} />
      </button>
      <button type="button" title="重命名" aria-label="重命名" disabled={disabled} onClick={() => onRename(entry)} style={iconButtonStyle(!disabled)}>
        <PencilIcon size={14} />
      </button>
      <button type="button" title="删除" aria-label="删除" disabled={disabled} onClick={() => onDelete(entry)} style={iconButtonStyle(!disabled)}>
        <TrashIcon size={14} />
      </button>
    </div>
  );
}

// iconButtonStyle 按可用状态给图标按钮样式；禁用时降低对比度且不可点。
function iconButtonStyle(isEnabled: boolean): React.CSSProperties {
  return {
    display: "grid",
    placeItems: "center",
    width: 24,
    height: 24,
    background: "transparent",
    border: "1px solid var(--wssh-line)",
    borderRadius: "var(--wssh-radius-sm)",
    color: isEnabled ? "var(--wssh-muted)" : "var(--wssh-line)",
    cursor: isEnabled ? "pointer" : "not-allowed",
    flex: "none",
  };
}

const miniTextButtonStyle: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  background: "transparent",
  color: "var(--wssh-muted)",
  border: "1px solid var(--wssh-line)",
  borderRadius: "var(--wssh-radius-sm)",
  padding: "2px 6px",
  cursor: "pointer",
  font: "inherit",
  fontSize: "var(--wssh-text-xs)",
};

const textInputStyle: React.CSSProperties = {
  width: "100%",
  padding: "var(--wssh-space-2)",
  background: "var(--wssh-surface-2)",
  color: "var(--wssh-fg)",
  border: "1px solid var(--wssh-line)",
  borderRadius: "var(--wssh-radius-sm)",
  fontFamily: "var(--wssh-font-mono)",
  fontSize: "var(--wssh-text-sm)",
};

function primaryButtonStyle(isDisabled: boolean): React.CSSProperties {
  return {
    background: isDisabled ? "var(--wssh-line)" : "var(--wssh-accent)",
    color: "var(--wssh-accent-ink)",
    border: "1px solid transparent",
    borderRadius: "var(--wssh-radius-sm)",
    padding: "var(--wssh-space-1) var(--wssh-space-3)",
    cursor: isDisabled ? "not-allowed" : "pointer",
    font: "inherit",
    fontSize: "var(--wssh-text-xs)",
  };
}

function dangerButtonStyle(isDisabled: boolean): React.CSSProperties {
  return {
    background: isDisabled ? "var(--wssh-line)" : "var(--wssh-danger)",
    color: "var(--wssh-accent-ink)",
    border: "1px solid transparent",
    borderRadius: "var(--wssh-radius-sm)",
    padding: "var(--wssh-space-1) var(--wssh-space-3)",
    cursor: isDisabled ? "not-allowed" : "pointer",
    font: "inherit",
    fontSize: "var(--wssh-text-xs)",
  };
}
