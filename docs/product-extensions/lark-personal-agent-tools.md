# 飞书网页版个人身份 Agent 工具

普通 Paseo Agent 和外部 Agent 可以使用 Paseo 已登录的飞书网页版个人账号发送文本、提及用户及回复话题。发送主体是所选个人账号。无需先运行飞书指令或创建替身任务。

## Paseo Agent

开启主机的 Agent 工具与 orchestration 工具组后，六个工具出现在普通 Agent 的工具目录：

| 工具                     | 用途                           |
| ------------------------ | ------------------------------ |
| `lark_personal_accounts` | 查询已登录账号、版本及连接状态 |
| `lark_personal_chats`    | 读取或搜索已有会话             |
| `lark_personal_contacts` | 搜索联系人                     |
| `lark_personal_send`     | 发送文本，可带提及             |
| `lark_personal_reply`    | 回复指定源消息，保留话题位置   |
| `lark_personal_receipt`  | 查询本调用身份的回执           |

Agent 先查账号，再用明确的 accountId 和 accountVersion 查询会话。发送目标使用个人账号目录中的数字 chatId；联系人 userId 也必须是个人身份数字 ID，不能传机器人 `oc_`/`ou_` ID。发送消息需要用户授权具体目标与内容。

查询会话参数为 `{accountId,accountVersion,query?}`；联系人参数为 `{accountId,accountVersion,queries:[名称]}`。结果包含账号 ID 和版本。

发送参数为 `{accountId,accountVersion,chatId,text,requestId,mentions?}`；回复还需要 `messageId`。提及格式为 `{userId,content,offset?}`，正文须包含对应 `@展示名`，offset 是 UTF-16 下标。源消息必须属于目标会话且未删除。话题群使用 reply 指定源消息，避免把正文落入错误话题。

## 外部 Agent 与 CLI

安装该版本并启动 daemon 后，默认生成：

- `~/.paseo/channels/lark-personal-tools/client.mjs`：自包含 CLI/stdio MCP 客户端。
- `endpoint.json`：当前 daemon 的回环地址。
- `token.json`：独立外部访问凭证；文件权限为 0600。
- `receipts.json`：持久化投递回执。

配置了自定义 Paseo home 时，在该目录的 `channels/lark-personal-tools` 下查找。飞书登录凭证仍由 Paseo 保存，外部 Agent 无需读取飞书 cookie。

查询账号与工具列表：

```bash
node "$HOME/.paseo/channels/lark-personal-tools/client.mjs" accounts
node "$HOME/.paseo/channels/lark-personal-tools/client.mjs" list
```

以下 JSON 是参数示例；替换 accountId、版本和目标为查询结果后再调用，不要直接向示例 ID 发送：

```json
{
  "accountId": "account-id-from-accounts",
  "accountVersion": 1,
  "chatId": "123456789",
  "text": "@张三 请查看进度",
  "mentions": [{ "userId": "987654321", "content": "张三" }],
  "requestId": "project-progress-20261217-001"
}
```

CLI 命令为 `node client.mjs send '<JSON 参数>'`，输出结构化回执。回复用 `reply`，回执查询用 `receipt`，后者参数仅包含 accountId、accountVersion、requestId。

外部 Agent 的 MCP 配置（将路径替换为实际绝对路径）：

```json
{
  "mcpServers": {
    "paseo_lark_personal": {
      "command": "node",
      "args": ["/Users/your-name/.paseo/channels/lark-personal-tools/client.mjs", "--stdio"]
    }
  }
}
```

外部客户端自动读取本地独立凭证；Paseo 原生 Agent 则使用已有 `PASEO_AGENT_ID` / `PASEO_AGENT_IDENTITY`，不需要飞书任务绑定。不要自行覆盖原生身份变量或把凭证写进提示词、日志与远端配置。

撤销旧外部凭证并生成新凭证：

```bash
node "$HOME/.paseo/channels/lark-personal-tools/client.mjs" --rotate-token
```

旧凭证立即失效，轮换保留外部调用身份及已有回执。服务只接受回环地址的已认证请求；浏览器 Origin 请求被拒绝。主机关闭 Agent 工具、orchestration 或启用受管网络代理时，本入口拒绝调用。

## 回执与重试

同一调用身份、账号版本和 requestId 只执行一次。并发重复调用等待同一次投递；改变目标、正文、源消息或提及时，原 requestId 返回冲突。

| 状态      | 含义与处理                                       |
| --------- | ------------------------------------------------ |
| `sending` | 正在提交，查询或等待原请求                       |
| `sent`    | 收到协议 ACK，返回 messageId；不代表对方已阅读   |
| `failed`  | 提交前校验失败，未发出；修复后使用新的 requestId |
| `unknown` | 提交后的结果不确定；在飞书核对，不自动重发       |

daemon 重启把遗留 sending 标为 unknown。保留 `receipts.json`，删除账本会丢失去重依据。已确认发送但最终回执写盘失败时，当前进程保留 ACK 并返回保存失败说明；重启仍依赖原 sending 记录禁止重发。账本达到 10000 条后拒绝新发送，保留旧回执查询。

账号退出、版本或连接变化会使旧发送参数失效。重新查账号与目标，核对旧回执后再决定下一条消息。第一版仅发送到已有且可验证的会话，联系人查询不自动创建私聊；不包含图片、文件上传与撤回。
