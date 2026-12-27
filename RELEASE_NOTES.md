# Release Notes

持久 Web 终端：浏览器关闭后 SSH 会话继续运行，重连回放输出，AI 与人操作同一终端。单二进制已嵌入前端，无需安装 Go/Node。

## 下载

资产列表由本次 Release 实际上传的文件自动生成，按后缀与文件名中的架构标识归类：

- `.spk`：群晖套件，在套件中心安装后点「打开」即自动携带令牌登录（文件名中的架构段对应群晖 CPU 架构）
- `.tar.gz`：Linux 静态二进制压缩包，解压后运行其中的 `wsshgo-linux-<arch>` 文件

## 启动

```bash
WSSHGO_LISTEN=":8088" WSSHGO_TOKEN_SECRET="<FIXED_SECRET>" ./wsshgo-linux-<arch>
```

打开 `http://<主机IP>:8088/`，在登录页填入访问令牌。首次启动自动生成复杂令牌并打印到启动日志，页面「生成复杂令牌」可凭当前令牌一键轮换。
