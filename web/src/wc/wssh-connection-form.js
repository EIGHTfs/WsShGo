const WSSH_CONNECTION_FORM_TEMPLATE = document.createElement("template");
WSSH_CONNECTION_FORM_TEMPLATE.innerHTML = `
<style>
  :host {
    /* fallback 值与 web/src/styles/tokens.css 同步：单独打开时用 PVE 默认值。 */
    --connection-accent: var(--wssh-accent, #1a6fb3);
    --connection-accent-ink: var(--wssh-accent-ink, #ffffff);
    --connection-bg: var(--wssh-surface, #121a2b);
    --connection-surface-2: var(--wssh-surface-2, #0e1626);
    --connection-line: var(--wssh-line, #22304a);
    --connection-fg: var(--wssh-fg, #e6edf7);
    --connection-muted: var(--wssh-muted, #8ea0bb);
    --connection-danger: var(--wssh-danger, #f05d5e);
    --connection-radius: var(--wssh-radius, 6px);
    --connection-space-2: var(--wssh-space-2, 8px);
    --connection-font: var(--wssh-font, "Inter", "PingFang SC", system-ui, sans-serif);
    display: block;
    font-family: var(--connection-font);
    color: var(--connection-fg);
  }
  form {
    display: grid;
    gap: var(--connection-space-2);
    padding: calc(var(--connection-space-2) * 2);
    background: var(--connection-bg);
    border-radius: var(--connection-radius);
  }
  label {
    display: grid;
    gap: var(--connection-space-2);
    font-size: 0.875rem;
    color: var(--connection-muted);
  }
  input {
    box-sizing: border-box;
    width: 100%;
    padding: var(--connection-space-2);
    border: 1px solid var(--connection-line);
    border-radius: var(--connection-radius);
    background: var(--connection-surface-2);
    color: var(--connection-fg);
    font: inherit;
  }
  input:focus-visible {
    outline: 2px solid var(--connection-accent);
    outline-offset: 1px;
  }
  button {
    padding: var(--connection-space-2);
    border: 0;
    border-radius: var(--connection-radius);
    background: var(--connection-accent);
    /* 按钮文字用 accent-ink（白），在 PVE 蓝底上对比度 5.29:1，达标。 */
    color: var(--connection-accent-ink);
    font: inherit;
    font-weight: 700;
    cursor: pointer;
  }
  button:focus-visible {
    outline: 2px solid var(--connection-fg);
    outline-offset: 2px;
  }
  .wssh-connection-error {
    min-height: 1.25rem;
    margin: 0;
    color: var(--connection-danger);
    font-size: 0.875rem;
  }
  .wssh-auth-row {
    display: flex;
    gap: var(--connection-space-2);
    align-items: center;
  }
  .wssh-auth-row label {
    display: flex;
    align-items: center;
    gap: 4px;
    cursor: pointer;
  }
  .wssh-auth-row input[type="radio"] {
    width: auto;
    padding: 0;
  }
  /* 认证方式切换：不显示的那一组设为 hidden，避免两套必填字段同时校验。 */
  [hidden] {
    display: none !important;
  }
</style>
<form part="form">
  <label>
    term_id
    <input name="term_id" type="text" required aria-describedby="wssh-connection-error" />
  </label>
  <label>
    主机
    <input name="host" type="text" required aria-describedby="wssh-connection-error" />
  </label>
  <label>
    用户名
    <input name="username" type="text" autocomplete="username" required aria-describedby="wssh-connection-error" />
  </label>
  <label>
    端口
    <input name="port" type="number" min="1" max="65535" value="22" required aria-describedby="wssh-connection-error" />
  </label>
  <div class="wssh-auth-row">
    <label><input type="radio" name="auth_type" value="private_key" checked /> 私钥</label>
    <label><input type="radio" name="auth_type" value="password" /> 密码</label>
  </div>
  <label data-auth-group="private_key">
    私钥路径
    <input name="private_key_path" type="text" aria-describedby="wssh-connection-error" />
  </label>
  <label data-auth-group="password" hidden>
    密码
    <input name="password" type="password" autocomplete="current-password" aria-describedby="wssh-connection-error" />
  </label>
  <button type="submit">连接</button>
  <p id="wssh-connection-error" class="wssh-connection-error" role="alert"></p>
</form>
`;

const WSSH_CONNECTION_DEFAULT_PORT = "22";
const WSSH_CONNECTION_MIN_PORT = 1;
const WSSH_CONNECTION_MAX_PORT = 65535;
const WSSH_CONNECTION_EMPTY_ERROR = "";

class WsshConnectionForm extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.shadowRoot.appendChild(WSSH_CONNECTION_FORM_TEMPLATE.content.cloneNode(true));
    this.form = this.shadowRoot.querySelector("form");
    this.termIdInput = this.shadowRoot.querySelector('input[name="term_id"]');
    this.hostInput = this.shadowRoot.querySelector('input[name="host"]');
    this.usernameInput = this.shadowRoot.querySelector('input[name="username"]');
    this.portInput = this.shadowRoot.querySelector('input[name="port"]');
    this.privateKeyPathInput = this.shadowRoot.querySelector('input[name="private_key_path"]');
    this.passwordInput = this.shadowRoot.querySelector('input[name="password"]');
    this.authTypeInputs = this.shadowRoot.querySelectorAll('input[name="auth_type"]');
    this.errorElement = this.shadowRoot.querySelector(".wssh-connection-error");
    this.handleSubmit = this.handleSubmit.bind(this);
    this.handleAuthChange = this.handleAuthChange.bind(this);
  }

  connectedCallback() {
    this.form.addEventListener("submit", this.handleSubmit);
    for (const input of this.authTypeInputs) {
      input.addEventListener("change", this.handleAuthChange);
    }
    this.handleAuthChange();
  }

  disconnectedCallback() {
    this.form.removeEventListener("submit", this.handleSubmit);
    for (const input of this.authTypeInputs) {
      input.removeEventListener("change", this.handleAuthChange);
    }
  }

  // 认证方式切换：显示对应字段组并切换 required。
  // 必须同步 required，否则隐藏字段的必填校验会阻止提交——这是"两套认证"最常见的坑。
  handleAuthChange() {
    const selected = this.shadowRoot.querySelector('input[name="auth_type"]:checked').value;
    const usePassword = selected === "password";
    for (const group of this.shadowRoot.querySelectorAll("[data-auth-group]")) {
      group.hidden = group.dataset.authGroup !== selected;
    }
    this.passwordInput.required = usePassword;
    this.privateKeyPathInput.required = !usePassword;
  }

  handleSubmit(event) {
    event.preventDefault();
    const termId = this.termIdInput.value.trim();
    const host = this.hostInput.value.trim();
    const username = this.usernameInput.value.trim();
    const portValue = this.portInput.value.trim() || WSSH_CONNECTION_DEFAULT_PORT;
    // 认证方式决定提交哪个凭据字段：私钥与密码二选一，不能同时都空。
    const authType = this.shadowRoot.querySelector('input[name="auth_type"]:checked').value;
    const privateKeyPath = authType === "private_key" ? this.privateKeyPathInput.value.trim() : "";
    const password = authType === "password" ? this.passwordInput.value : "";
    const validationError = this.validate(termId, host, username, portValue, authType, privateKeyPath, password);
    if (validationError) {
      this.setError(validationError);
      return;
    }
    this.setError(WSSH_CONNECTION_EMPTY_ERROR);
    this.dispatchEvent(new CustomEvent("connection-submit", {
      detail: {
        termId,
        host,
        username,
        port: Number(portValue),
        authType,
        privateKeyPath,
        password,
      },
      bubbles: true,
      composed: true,
    }));
  }

  validate(termId, host, username, portValue, authType, privateKeyPath, password) {
    if (!termId || !host || !username) {
      return "请填写所有必填字段";
    }
    if (authType === "private_key" && !privateKeyPath) {
      return "请填写私钥路径";
    }
    if (authType === "password" && !password) {
      return "请填写密码";
    }
    const port = Number(portValue);
    if (!Number.isInteger(port) || port < WSSH_CONNECTION_MIN_PORT || port > WSSH_CONNECTION_MAX_PORT) {
      return "端口必须是 1 到 65535 之间的整数";
    }
    return WSSH_CONNECTION_EMPTY_ERROR;
  }

  setError(message) {
    this.errorElement.textContent = message || WSSH_CONNECTION_EMPTY_ERROR;
  }
}

if (!customElements.get("wssh-connection-form")) {
  customElements.define("wssh-connection-form", WsshConnectionForm);
}
