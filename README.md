# WsShGo

基于 SSH 的持久 Web 终端：浏览器断开后会话继续运行，重连回放输出，AI 与人可操作同一终端。

当前版本 `v0.1.2`。

## 界面

![空状态](https://raw.githubusercontent.com/EIGHTfs/WsShGo/main/docs/screenshots/empty-state.png)

![终端会话](https://raw.githubusercontent.com/EIGHTfs/WsShGo/main/docs/screenshots/terminal.png)

## 功能

| 功能 | 做什么 | 入口 |
|---|---|---|
| 持久 SSH 会话 | 网关侧保活，断线不中断、重连回放 | 新增连接 / `wssh_create_session` |
| Web 终端 | 多会话标签、xterm 着色、响应式布局 | 终端页 |
| 目标主机监控 | 显示连接主机的 CPU/内存/逐块磁盘/负载 | 右侧栏 `/api/system/stats?term_id=` |
| 会话列表 | 服务端持久化，跨浏览器共享 | 左栏 / `/api/terms` |
| 文件管理 | 只读浏览目标主机目录（面包屑/返回上级） | 左栏 / `/api/files?term_id=&path=` |
| SSH 轨迹 | 命令与输出落盘、脱敏、哈希链 | 左栏 / `wssh_read_trace` |
| 危险命令拦截 | 按配置文件拦截命令并记轨迹 | `guard-rules.json` |
| 外观设置 | 字体（含上传）、动态/静态背景、模糊/透明度、字号/行高 | 左栏「设置」/ `/api/prefs` |
| MCP 协作 | AI 与人操作同一终端、共享输出 | `/mcp` |
| 群晖套件打包 | 生成含图标/简介/打开按钮的 SPK | `bash tools/build-spk.sh` |

## 环境要求

| 运行时 | 平台 |
|---|---|
| Release 单二进制（前端已嵌入，无需 Go/Node） | Linux amd64 / arm64 |

## 用法

### 启动

从 [Releases](https://github.com/EIGHTfs/WsShGo/releases) 下载对应架构的 `wsshgo-linux-<arch>.tar.gz`，解压后：

```bash
WSSHGO_LISTEN=":8088" WSSHGO_TOKEN_SECRET="<FIXED_SECRET>" ./wsshgo-linux-amd64
```

打开 `http://<主机IP>:8088/`，在登录页填入访问令牌。首次启动会自动生成复杂令牌并打印到启动日志；页面上的「生成复杂令牌」按钮可凭当前令牌一键轮换（旧令牌立即失效）。

群晖 SPK 套件版本下，从 DSM 桌面或套件中心点「打开」会自动携带当前令牌登录，无需手动粘贴；普通二进制部署仍需在登录页填入令牌。

### 前端构建

```bash
cd web && sh build.sh
```

### MCP 工具

配置 MCP 客户端：`transport=streamable-http`，`url=http://<主机IP>:8088/mcp`。

| 工具 | 签名 | 参数说明 |
|---|---|---|
| 建会话 | `wssh_create_session(term_id, host, username, port?, private_key_path?, password?)` | 前三项必填；`port` 默认 22；认证方式二选一 |
| 发输入 | `wssh_send_input(term_id, data)` | 均必填；`data` 含 `\r` 执行命令 |
| 读输出 | `wssh_read_output(term_id)` | `term_id` 必填 |
| 列会话 | `wssh_list_sessions()` | 无参 |
| 删会话 | `wssh_close_session(term_id)` | `term_id` 必填 |
| 查轨迹 | `wssh_read_trace(term_id?, actor?)` | 均可空：空=全部；`actor` 取 `human` / `ai:mcp` |

## API

| 端点 | 用途 |
|---|---|
| `GET /api/auth/verify` | 校验访问令牌（带 Authorization） |
| `POST /api/auth/rotate` | 生成新令牌替换旧令牌（带当前 Authorization） |
| `POST /api/term` | 建持久终端 |
| `GET /api/terms` | 列已保存会话 |
| `GET /api/term/ws?token=&term_id=` | 终端 WebSocket（回放+双向字节） |
| `GET /api/system/stats?term_id=` | 系统信息：`term_id` 空=网关本机，非空=目标主机 |
| `GET /api/files?term_id=&path=` | 列目标主机目录：`term_id` 必填，`path` 缺省为 `/` |
| `GET /api/traces?term_id=&actor=&limit=` | 查轨迹 |
| `GET/PUT /api/prefs` | 读取/保存外观偏好（后端 JSON 权威） |
| `POST /api/upload/font` | 上传字体（woff2/woff/ttf/otf，≤8MB） |
| `POST /api/upload/background` | 上传背景图（png/jpg/webp/gif，≤8MB） |
| `POST /mcp` | MCP streamable-http 端点 |

```bash
curl -s -X POST http://<主机IP>:8088/api/auth/rotate -H 'Authorization: Bearer <当前令牌>'
# {"token":"<64位十六进制新令牌>"}
```

```bash
curl -s -H 'Authorization: Bearer <token>' 'http://<主机IP>:8088/api/system/stats?term_id=<TERM_ID>'
# {"cpu_percent":22.0,"cpu_cores":4,"memory_percent":88.0,...}
```

## 配置

| 变量 | 默认 | 说明 |
|---|---|---|
| `WSSHGO_LISTEN` | `:8088` | 监听地址（前端与 API 同源） |
| `WSSHGO_TOKEN` | 首次启动生成并落盘 | 单用户访问令牌；不设则自动生成复杂令牌，页面也可一键轮换 |
| `WSSHGO_TOKEN_SECRET` | 随机 | 会话密码加密密钥，部署需固定 |
| `WSSHGO_DATA_DIR` | `./data` | 数据目录（会话、轨迹、拦截规则） |
| `WSSHGO_KEY_DIRS` | 空 | 私钥搜索目录，冒号分隔 |
| `WSSHGO_WEB_DIR` | `./web/dist` | 前端构建产物目录 |
| `WSSHGO_TRUST_LOOPBACK` | 关 | 设为 `1` 时本机回环（127.0.0.1）免令牌，供本机 MCP 与自检 |
| `WSSHGO_PORTAL_AUTO_LOGIN` | 关 | 设为 `1` 时门户入口自动带令牌（SPK 启动脚本自动开启） |

## 文档索引

- [SSH 轨迹设计](https://raw.githubusercontent.com/EIGHTfs/WsShGo/main/docs/SSH%E8%BD%A8%E8%BF%B9%E8%AE%BE%E8%AE%A1%E6%96%B9%E6%A1%88.md)
- [危险命令拦截设计](https://raw.githubusercontent.com/EIGHTfs/WsShGo/main/docs/%E5%8D%B1%E9%99%A9%E5%91%BD%E4%BB%A4%E6%8B%A6%E6%88%AA%E8%AE%BE%E8%AE%A1.md)
- [前端设计方案](https://raw.githubusercontent.com/EIGHTfs/WsShGo/main/docs/%E5%89%8D%E7%AB%AF%E8%AE%BE%E8%AE%A1%E6%96%B9%E6%A1%88.md)
