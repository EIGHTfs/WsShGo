import { useEffect, useRef, type DetailedHTMLProps, type HTMLAttributes } from "react";
import { CheckIcon, CloseIcon, TerminalIcon } from "./Icons";

// 自定义连接表单元素，声明后 TSX 才能使用。
declare global {
  namespace JSX {
    interface IntrinsicElements {
      "wssh-connection-form": DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement>;
    }
  }
}

// 连接表单详情：与 wssh-connection-form 派发的 detail 字段一致。
export interface ConnectionSubmitDetail {
  termId: string;
  host: string;
  username: string;
  port: number;
  authType: string;
  privateKeyPath: string;
  password: string;
}

// ConnectionDialog 用原生 WC 承载表单，外层只管遮罩、关闭与事件转发。
// 表单细节交给 WC 是为了跨框架复用；这里不重复实现字段校验。
export default function ConnectionDialog({
  open,
  onClose,
  onSubmit,
  errorMessage,
  isNarrow,
}: {
  open: boolean;
  onClose: () => void;
  onSubmit: (detail: ConnectionSubmitDetail) => void;
  errorMessage: string;
  isNarrow: boolean;
}) {
  const formRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open || !formRef.current) {
      return;
    }
    const element = formRef.current;
    const handleSubmit = (event: Event) => {
      const detail = (event as CustomEvent<ConnectionSubmitDetail>).detail;
      onSubmit(detail);
    };
    element.addEventListener("connection-submit", handleSubmit);
    return () => element.removeEventListener("connection-submit", handleSubmit);
  }, [open, onSubmit]);

  if (!open) {
    return null;
  }

  return (
    <div
      role="presentation"
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgb(0 0 0 / 0.6)",
        display: "grid",
        placeItems: "center",
        zIndex: 100,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="新增 SSH 连接"
        onClick={(event) => event.stopPropagation()}
        style={{
          position: "relative",
          width: "min(880px, calc(100vw - 32px))",
          display: isNarrow ? "grid" : "grid",
          gridTemplateColumns: isNarrow ? "1fr" : "1fr 1fr",
          background: "var(--wssh-surface)",
          border: "1px solid var(--wssh-line)",
          borderRadius: "var(--wssh-radius)",
          boxShadow: "var(--wssh-shadow-card)",
          overflow: "hidden",
        }}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭"
          style={{
            position: "absolute",
            top: "var(--wssh-space-3)",
            right: "var(--wssh-space-3)",
            zIndex: 1,
            background: "transparent",
            border: "1px solid var(--wssh-line)",
            borderRadius: "var(--wssh-radius-sm)",
            color: "var(--wssh-muted)",
            width: "32px",
            height: "32px",
          }}
        >
          <CloseIcon size={16} />
        </button>
        {/* 左品牌区：与设计稿一致，窄屏隐藏卖点列表 */}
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
          <div style={{ display: "flex", alignItems: "center", gap: "var(--wssh-space-3)", fontSize: "var(--wssh-text-lg)", fontWeight: 600 }}>
            <span style={{ width: "36px", height: "36px", display: "grid", placeItems: "center", background: "var(--wssh-accent)", color: "var(--wssh-accent-ink)", borderRadius: "var(--wssh-radius-sm)" }}>
              <TerminalIcon size={22} />
            </span>
            WsShGo
          </div>
          <p style={{ color: "var(--wssh-muted)", lineHeight: 1.65, fontSize: "var(--wssh-text-sm)", margin: 0 }}>
            新建一条持久 SSH 连接。会话由网关托管，与浏览器连接解耦。
          </p>
          {!isNarrow && (
            <div style={{ marginTop: "auto", display: "grid", gap: "var(--wssh-space-2)" }}>
              {["term_id 可在刷新后复用，回放全部输出", "支持密码与私钥两种认证", "AI 与人可用同一 term_id 协作"].map((feature) => (
                <div key={feature} style={{ display: "flex", alignItems: "center", gap: "var(--wssh-space-2)", fontSize: "var(--wssh-text-sm)", color: "var(--wssh-muted)" }}>
                  <CheckIcon size={15} style={{ color: "var(--wssh-success)", flex: "none" }} />
                  {feature}
                </div>
              ))}
            </div>
          )}
        </div>
        {/* 右表单区 */}
        <div style={{ padding: "var(--wssh-space-6)", display: "grid", gap: "var(--wssh-space-4)", alignContent: "start" }}>
          <div>
            <h2 style={{ margin: 0, fontSize: "var(--wssh-text-xl)" }}>新增连接</h2>
            <p style={{ margin: "var(--wssh-space-2) 0 0", color: "var(--wssh-muted)", fontSize: "var(--wssh-text-sm)" }}>
              保存连接信息并发起持久会话
            </p>
          </div>
          <wssh-connection-form ref={formRef} />
          {errorMessage && (
            <p style={{ color: "var(--wssh-danger)", fontSize: "var(--wssh-text-sm)", marginTop: "var(--wssh-space-3)" }}>
              {errorMessage}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
