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
  }
  input:focus-visible {
    outline: 2px solid var(--login-accent);
    outline-offset: 1px;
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
  button:focus-visible {
    outline: 2px solid var(--login-fg);
    outline-offset: 2px;
  }
  .wssh-login-error {
    min-height: 1.25rem;
    margin: 0;
    color: var(--login-danger);
    font-size: 0.875rem;
  }
</style>
<form part="form">
  <label>
    用户名
    <input name="username" type="text" autocomplete="username" required aria-describedby="wssh-login-error" />
  </label>
  <label>
    密码
    <input name="password" type="password" autocomplete="current-password" required aria-describedby="wssh-login-error" />
  </label>
  <button type="submit">登录</button>
  <p id="wssh-login-error" class="wssh-login-error" role="alert"></p>
</form>
`;

const WSSH_LOGIN_EMPTY_ERROR = "";

class WsshLogin extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.shadowRoot.appendChild(WSSH_LOGIN_TEMPLATE.content.cloneNode(true));
    this.form = this.shadowRoot.querySelector("form");
    this.usernameInput = this.shadowRoot.querySelector('input[name="username"]');
    this.passwordInput = this.shadowRoot.querySelector('input[name="password"]');
    this.errorElement = this.shadowRoot.querySelector(".wssh-login-error");
    this.handleSubmit = this.handleSubmit.bind(this);
  }

  connectedCallback() {
    this.form.addEventListener("submit", this.handleSubmit);
  }

  disconnectedCallback() {
    this.form.removeEventListener("submit", this.handleSubmit);
  }

  handleSubmit(event) {
    event.preventDefault();
    const username = this.usernameInput.value.trim();
    const password = this.passwordInput.value;
    if (!username || !password) {
      this.setError("用户名和密码不能为空");
      return;
    }
    this.setError(WSSH_LOGIN_EMPTY_ERROR);
    this.dispatchEvent(new CustomEvent("login-submit", {
      detail: { username, password },
      bubbles: true,
      composed: true,
    }));
  }

  setError(message) {
    this.errorElement.textContent = message || WSSH_LOGIN_EMPTY_ERROR;
  }
}

if (!customElements.get("wssh-login")) {
  customElements.define("wssh-login", WsshLogin);
}
