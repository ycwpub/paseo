# 会话上下文与交互增强

这组扩展覆盖飞书机器人上下文、授权恢复、文档预览、等待状态、Profile 默认值和调用账本。

## 飞书上下文

每次消息触发 Agent 时，Paseo 将接收机器人、应用、群、话题、根消息和原始转发来源写入本轮上下文。自动读取最近的话题消息，包括机器人回复；读取失败会在上下文中明确标注。

Agent 可使用自动安装的 `lark-conversation-history` Skill 补查信息。所有命令都使用本轮的 invocation ID，校验 Agent 身份，并通过绑定的机器人读取：

```sh
paseo lark history index --invocation <id> --home <home> --json
paseo lark history message <message-id> --invocation <id> --home <home> --json
paseo lark history quote --invocation <id> --home <home> --json
paseo lark history attachment <message-id> <key> --invocation <id> --home <home> --json
```

索引默认 30 条、最多 100 条，支持游标翻页；完整消息上限 256 KiB，附件上限 20 MiB。上下文记录保存 24 小时、最多 512 条。该入口只读取当前会话，不能发送消息或切换机器人。

## 飞书交互与投递

待处理的权限请求和问题通过卡片展示。卡片响应绑定机器人、群、用户、Agent 和请求，过期请求及重复点击不会再次执行。支持 CardKit 流式回答，缺少能力时回退到普通卡片更新。

投递使用稳定 UUID，并保存投递收据。撤回与发送同时发生时，通过原始消息和收据处理后续投递与撤回，避免重复发送或恢复已撤回的内容。飞书 SDK 日志通过专门适配层输出，避免直接写入会话和暴露请求凭据。

## 文档与 HTML 反馈

文件面板和文档附件支持 PDF 预览。Office 文档在 daemon 所在机器通过 LibreOffice 转换成 PDF；依赖不可用时显示原因并保留下载入口。支持范围、依赖和限制见[本地文件预览](./local-file-preview.md)。

HTML 预览可以选取页面元素，将文件路径、选择器和选中文字加入当前会话的输入草稿。反馈只接收当前预览实例的消息，切换文件后旧实例失效。

## 等待状态与 Profile 默认值

会话显示当前等待原因和该原因已持续的时间；原因变化后重新计时。Profile 默认策略支持固定选择或记住上次选择，按 daemon 保存，创建 Agent 时尊重显式指定的选项。

## 调用账本与限额

daemon 在调用 provider 前检查限额，并记录 Agent、provider、会话、workspace 及本轮飞书机器人和用户归属。额度按调用次数计算；已调用 provider 的失败或取消计入次数，调用 provider 前取消会释放预留额度。账本记录实际用量，不推算金额。

```sh
paseo tool usage ls
paseo tool usage limit --scope bot --subject <bot-id> --max-calls 100 --window-seconds 86400
paseo tool usage unlimit --scope bot --subject <bot-id>
```

支持 `agent`、`session`、`bot`、`user`、`workspace` 五种限额。命令默认输出 JSON，使用与 daemon 相同的 `--home`；账本采用原子写入和进程间锁，最多保留 5000 条审计记录及 256 项规则。

## bytedcli 飞书授权恢复

授权启动使用推荐权限，并解析 CLI 返回的 `verification_url`。个人授权子进程清除机器人及外部 CLI 凭据注入，避免误用机器人身份或被 CLI 拒绝。界面区分需要用户授权和命令执行失败，展示有效的授权入口。
