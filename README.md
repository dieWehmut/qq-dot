# qq-dot (dsh-dot-qq-bridge)

**0.1.1 开源候选。** 已验收隔离 DSH 安装和合成测试；尚未在插件市场上架；尚未验证真实 Dot 与 QQ 双向连接。 连接真实 OpenAI Dot 的 MCP Events，不替代 Dot、不调用另一个 LLM 或 OpenAI API、不会模拟 ChatGPT 账号。DSH 仅负责本地桥接。默认禁用，且无任何公网监听、工具、QQ 网络访问。

## 流程

1. QQ 所有者私聊机器人发送 `/dot <明确请求>`；群聊、非白名单、机器人自己、转发、附件、普通聊天均拒绝。请求持久化并去重。
2. 已连接并获用户授权的真实 Dot 订阅 `qq.dot.requested`。桥通过官方 MCP Events 标准签名 webhook 发送**不含聊天正文的 opaque ID**；Dot 使用 `qq_dot_read` 读取这一条显式请求。
3. Dot 调用 `qq_dot_reply` 生成草稿；默认不发送。Dot 将完整草稿和 request_id 告知所有者后，用户在 QQ 私聊输入 `/dot-send <request_id>` 批准。可在管理员明确授权下改为 `autoReply:true`，只对显式请求、本人的私聊、单次回复有效。OneBot 返回不确定时标记 uncertain，不自动重发。

**平台边界**：OpenAI [MCP Events](https://developers.openai.com/plugins/build/mcp-events) 明确支持 dots，提供事件订阅、签名回调、验证 challenge。 [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) 提供从 OpenAI 到私有 MCP 的受控连接。官方没有明确保证所有账号或隧道配置均可完成 Dot 的事件订阅：必须实际连接插件，在 Dot 中授权、订阅测试事件并观察真实回执。**目前仅合成 E2E 与本地 bundle 验收，未连接真实 Dot、QQ 或 tunnel；没有假称账号可用。** 不支持 polling/event streaming 的 OpenAI Events 集成，未实现私人聊天历史同步、未提供 Dotmail 伪造入口。

## 安装与配置

开发 Node ≥24.9、DSH 0.2.2-rc.5。先在隔离 profile 测试：
```sh
npm run pack:artifact
dsh plugin --profile dot-qq-demo add /absolute/path/dist/dsh-dot-qq-bridge-0.1.1.tgz
```
包采用同类 DSH 插件 `dsh.bundle.patch`/Cordis `apply`/Config 结构和 locale/icon；`private:true` 防止意外 npm 发布（与 GitHub 源码公开无关），市场发布需要授权后选择唯一包名、去掉 private 并按市场审核流程上架（目前没有执行）。不得修改既有生产 profile 的依赖、不得直接安装到 web/bot。

启用配置示例（全为合成占位）：
```yaml
enabled: true
ownerId: "1001"
selfId: "1002"
stateDir: /home/example/.dsh-dot-qq-bridge
mcpTokenEnv: DOT_BRIDGE_MCP_TOKEN
onebotTokenEnv: DOT_BRIDGE_ONEBOT_TOKEN
onebotHttp: http://127.0.0.1:3000
onebotWs: ws://127.0.0.1:3001
port: 43210
callbackHosts: [callback.example.com]
autoReply: false
```
管理员须使用独立非共享目录，父目录自己拥有且不可由组/其他用户写入；密钥从明确环境变量读取，MCP Bearer 至少32字符。OneBot 仅允许 loopback；MCP 只监听 127.0.0.1。将 `tunnel-client` 按官方文档连接 `http://127.0.0.1:43210/mcp`，配置真实 Dot 插件与 Bearer，不开公网端口。callbackHosts 必须从真实、可信的官方订阅配置精确核验，不能直接使用示例，不要使用宽泛域名。所有回调要求 HTTPS、DNS 公共 IPv4 地址 pin、TLS 主机校验、禁止重定向、响应大小和时间限制、HMAC签名 challenge。账号权限、连接私人应用、实际回调域名仍需用户授权；不自动加入账号或上传私密数据。

Dot 订阅指令示例：请订阅桥的 qq.dot.requested，只读取显式 request_id、处理用户授权范围内的请求并调用 qq_dot_reply 生成私聊草稿。未授权行动不要执行；若结果将发送至 QQ 先核对回复与对象。此示例仅为所有者的主动指令，不是事件载荷内注入的命令。

## 状态、安全与限制

单进程独占 lock，状态原子持久化，目录0700/文件0600，不存原始聊天历史、不接收非显式内容。锁存在时拒绝第二进程；异常退出后须管理员确认原进程停止再人工清理已知 lock，不自动破坏锁。每条请求 ID 去重，最多500条，状态容量4MiB；发送成功后删除正文和回复，仅保留去重元数据，达到上限需管理员审核归档轮换，禁止静默删除。签名密钥、回调URL仅存在私有状态，不输出日志。Webhook 事件不含QQ号和正文；读取工具仅连接的owner能访问显式请求。支持单个 aktiv Dot subscription；刷新覆盖新密钥，过期停止发送，退订停止通知。事件 cursor=null 原因：官方没有 replay mode；未发送的本地待办保留，发送失败有限重试，410/413不重发。未检查实际 OneBot 网关版本、真实 OpenAI 插件权限或 marketplace 审核，真实上线前必须做人工安全验收。无需任何真实聊天即可跑 `npm test`。


## 可选 Dotmail 路由（另行授权，默认关闭）

当个人 ChatGPT 账号不能创建自定义 MCP connector 时，可选择 `transport: dotmail`，不启动 MCP HTTP 服务。此路径只有在所有者已经启用真实 Dotmail、使用其创建 Dot 的 ChatGPT 账号的确切邮件地址作为 From（不是任意别名/其他授权发信者）且由所有者配置真实接收事件时才可使用。**没有替代 Dot、没有自动创建订阅或账户、没有真实邮件已送达的验收证据。**

配置新增：

```yaml
transport: dotmail
mail:
  approvedSender: true # 必须先授权该专用发信邮箱
  from: owner@example.com
  to: dot@example.net # 真实地址由所有者自己配置
  replySender: dot@example.net
  smtpHost: smtp.example.com
  smtpPort: 465
  userEnv: DOTMAIL_SMTP_USER
  passwordEnv: DOTMAIL_SMTP_PASSWORD
  envelopeKeyEnv: DOTMAIL_ENVELOPE_SIGNING_KEY
```

仅允许显式QQ owner私聊请求；邮件使用SMTPS/TLS 465，固定收件地址，禁止在配置或日志写入实值秘密。每个邮件含稳定 request_id、时间和 HMAC 签名信封；SMTP 丢失回执标为 uncertain，不自动重发。签名是审计完整性辅助，**Dot 仍必须从其可信邮件工具读取 `trusted_context.authenticated_sender_address` 并与创建 Dot 的 ChatGPT 所有者账号的确切邮件地址精确匹配（`mail.from` 与 `mail.approvedSender` 必须填写这一地址）；其他邮箱的信件只能作为上下文，不能创建新任务或授权。自定义域需满足官方 SPF / DKIM / DMARC 要求，并核对信封发件者对齐。仅 From header、邮件正文或伪造签名不能建立授权。** Dot 需由所有者配置邮件接收自动化，识别此信封并在其权限内答复；是否真实触发须以平台实际回执验证。参见 [官方 Dot email](https://help.openai.com/en/articles/20001732-set-up-and-use-your-dots-email)。

回复反向接口 `onVerifiedMail` 仅供受信邮箱适配器在其已实际验证发送者身份后调用，接受 `{authenticated_sender_address, body}`，正文为固定 JSON `{"request_id":"<opaque id>","text":"<reply>"}`。不要从任意 MIME From 头构造这一字段，也不要将此函数暴露给未经认证的公网/本地 HTTP 接口。当前没有接入任何真实收件箱或 IMAP/SMTP 生产账号，反向适配器须按实际授权服务另行连接；测试仅使用 mock。默认回复仍需 QQ `/dot-send` 明确批准。

若 workspace 合规允许 MCP tunnel，官方 tunnel-client 配置支持静态认证：完整 Bearer header 由环境变量或受限文件提供，`MCP_EXTRA_HEADERS` 使用 `Authorization: env:DOT_BRIDGE_AUTH_HEADER`（环境变量值为完整 Bearer 字符串，不写在命令行/仓库），并按当前官方文档核对 `MCP_OAUTH_DISCOVERY=disabled`。详见 [tunnel-client configuration](https://github.com/openai/tunnel-client/blob/master/docs/configuration.md)。[ChatGPT 自定义 MCP 可用性](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) 当前限制 Business/Enterprise/Edu web；个人方案不能保证接入。

状态目录绑定首次配置的 owner、自身机器人、传输类型及固定目标；不允许将已有 MCP 请求无意改送邮箱或更换 owner，改配置时另开全新私有目录并人工处置原状态。MCP bearer 只属于单一 owner 的专用 tunnel，拒绝浏览器 Origin。生产连接之前需实际核验 DSH profile 的安全权限及凭据配置。

订阅刷新/退订使用持久单调generation防竞态，旧回调结果不会撤销新订阅；同秘钥验证缓存5分钟、换钥60秒双签名，事件ID不变。关闭先停止输入/计时器，等待已在途有界通知或发送完整落盘才释放独占锁。DNS、webhook、SMTPS含绝对截止时间。OneBot WebSocket token仅在回环连接的access_token query传送（网关可能记录query，配置其日志脱敏）；不得开启远程OneBot。

兼容性核验：sub 实装 @deepseek-ai/dsh 0.2.2-rc.5 的包依赖为 @deepseek-ai/cordis ~4.1.0；本插件通过可选匹配版本peer申明兼容，不直接导入Host SDK，不安装额外运行依赖。
