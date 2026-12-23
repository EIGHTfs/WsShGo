const WSSH_LOGIN_TEMPLATE = document.createElement("template");
WSSH_LOGIN_TEMPLATE.innerHTML = `
<style>
  :host {
    /* fallback 值与 web/src/styles/tokens.css 同步：单独打开时用 PVE 默认值，不依赖外部样式表。 */
    --login-accent: var(--wssh-accent, #1a6fb3);
    --login-accent-ink: var(--wssh-accent-ink, #ffffff);
    --login-bg: var(--wssh-surface, #121a2b);
    --login-surface-2: var(--wssh-surface-2, #0e1626);
    --login-line: var(--wssh-line, #22304a);
    --login-highlight: var(--wssh-highlight, #4f9cf9);
    --login-fg: var(--wssh-fg, #e6edf7);
    --login-muted: var(--wssh-muted, #8ea0bb);
    --login-danger: var(--wssh-danger, #f05d5e);
    --login-radius: var(--wssh-radius, 6px);
    --login-space-2: var(--wssh-space-2, 8px);
    --login-font: var(--wssh-font, "Inter", "PingFang SC", system-ui, sans-serif);
    display: block;
    font-family: var(--login-font);
    color: var(--login-fg);
  }
  form {
    display: grid;
    gap: var(--login-space-2);
    padding: calc(var(--login-space-2) * 2);
    background: var(--login-bg);
    border-radius: var(--login-radius);
  }
  label {
    display: grid;
    gap: var(--login-space-2);
    font-size: 0.875rem;
    color: var(--login-muted);
  }
  input {
    box-sizing: border-box;
    width: 100%;
    padding: var(--login-space-2);
    border: 1px solid var(--login-line);
    border-radius: var(--login-radius);
    background: var(--login-surface-2);
    color: var(--login-fg);
    font: inherit;
    font-family: var(--wssh-font-mono, monospace);
  }
  input:focus-visible, button:focus-visible {
    outline: 2px solid var(--login-accent);
    outline-offset: 2px;
  }
  .wssh-login-actions {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: var(--login-space-2);
  }
  button {
    padding: var(--login-space-2);
    border: 0;
    border-radius: var(--login-radius);
    background: var(--login-accent);
    /* 按钮文字用 accent-ink（白），在 PVE 蓝底上对比度 5.29:1，达标。 */
    color: var(--login-accent-ink);
    font: inherit;
    font-weight: 700;
    cursor: pointer;
  }
  button.secondary {
    background: transparent;
    color: var(--login-muted);
    border: 1px solid var(--login-line);
    font-weight: 400;
  }
  .wssh-login-error {
    min-height: 1.25rem;
    margin: 0;
    color: var(--login-danger);
    font-size: 0.875rem;
  }
  .wssh-login-hint {
    margin: 0;
    color: var(--login-muted);
    font-size: 0.75rem;
  }
</style>
<form part="form">
  <label>
    访问令牌
    <input name="token" type="password" autocomplete="off" placeholder="粘贴访问令牌" aria-describedby="wssh-login-error" />
  </label>
  <div class="wssh-login-actions">
    <button type="submit">进入</button>
    <button type="button" class="secondary" data-action="rotate">生成复杂令牌</button>
  </div>
  <p id="wssh-login-error" class="wssh-login-error" role="alert"></p>
  <p class="wssh-login-hint">单用户令牌鉴权；点击「生成复杂令牌」将替换旧令牌。</p>
</form>
`;

const WSSH_LOGIN_EMPTY_ERROR = "";

class WsshLogin extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.shadowRoot.appendChild(WSSH_LOGIN_TEMPLATE.content.cloneNode(true));
    this.form = this.shadowRoot.querySelector("form");
    this.tokenInput = this.shadowRoot.querySelector('input[name="token"]');
    this.rotateButton = this.shadowRoot.querySelector('button[data-action="rotate"]');
    this.errorElement = this.shadowRoot.querySelector(".wssh-login-error");
    this.handleSubmit = this.handleSubmit.bind(this);
    this.handleRotate = this.handleRotate.bind(this);
  }

  connectedCallback() {
    this.form.addEventListener("submit", this.handleSubmit);
    this.rotateButton.addEventListener("click", this.handleRotate);
  }

  disconnectedCallback() {
    this.form.removeEventListener("submit", this.handleSubmit);
    this.rotateButton.removeEventListener("click", this.handleRotate);
  }

  // 纯消费者：只派发意图，不发起请求；由外层调用 core API 并回填结果。
  handleSubmit(event) {
    event.preventDefault();
    const token = this.tokenInput.value.trim();
    if (!token) {
      this.setError("请输入访问令牌");
      return;
    }
    this.setError(WSSH_LOGIN_EMPTY_ERROR);
    this.dispatchEvent(new CustomEvent("login-submit", {
      detail: { token },
      bubbles: true,
      composed: true,
    }));
  }

  // 生成复杂令牌：只能凭当前有效令牌替换，因此外层会先用当前令牌校验/轮换。
  handleRotate() {
    this.dispatchEvent(new CustomEvent("token-rotate", {
      detail: {},
      bubbles: true,
      composed: true,
    }));
  }

  // 外层轮换成功后回填新令牌到输入框，便于用户复制保存。
  setNewToken(token) {
    this.tokenInput.value = token;
    this.setError(WSSH_LOGIN_EMPTY_ERROR);
  }

  setError(message) {
    this.errorElement.textContent = message || WSSH_LOGIN_EMPTY_ERROR;
  }
}

if (!customElements.get("wssh-login")) {
  customElements.define("wssh-login", WsshLogin);
}
