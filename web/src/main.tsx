import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./components/App";
import "./styles/tokens.css";
// 自定义元素必须先注册，App 里渲染的 <wssh-login>/<wssh-connection-form> 才有内容。
import "./wc/wssh-login.js";
import "./wc/wssh-connection-form.js";

const rootElement = document.getElementById("root");

// 挂载点缺失时让应用立即报错，避免静默渲染失败只留下空白页
if (!rootElement) {
  throw new Error("React 挂载点 #root 不存在");
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
