# 飞书群聊直接搜索实施计划

**Goal:** 群规则按名称查询不再等待完整会话列表；查询失败可重试，不返回伪装成空列表的失败结果。

**Architecture:** 复用只读 UNIVERSAL_SEARCH 11021，`usearch.SearchEntityType.GROUP_CHAT` 为 3，BOT 为 2。不能与 `entities.ChatType.GROUP` 或旧 `searches.EntityType.CHAT` 的数值 2 混用。现有 chats action 新增可选 query，由 larkPersonalGroupSearch 能力标记在客户端分流。完整目录读取保持原语义。

**Tech Stack:** TypeScript、protobufjs、Zod、Vitest browser。

前轮延迟修复已合入并安装。本次实体更正在 `/private/tmp/paseo-lark-group-search-entity-20261213`、分支 `fix/lark-group-search-entity-20261213` 执行，基线 `52aa6d441f`。用户已授权修复；本次不提交、不合并、不安装、不重启共享 daemon。

- [x] 协议回归：在 contact-search.test.ts 验证 `searchGroups(" 袁 ")` 请求实体 3、完整分页、同名不同 ID、过滤用户、机器人与非数字 ID、失败和超时；numeric ID 请求 64，空响应必须失败。增加目标群名称与数字 ID 的回归，先确认旧请求实体 2 失败，再修正请求与响应过滤。
- [x] wire 回归：在 user-identity.test.ts 验证 chats 的可选 query 不影响旧请求。新增能力字段必须 optional。
- [x] runtime 回归：在 runtime.test.ts 验证查询不会调用 listChats，同一查询并发复用、5 分钟过期、失败重试、连接替换拒绝迟到结果。
- [x] browser 回归：在 lark-task-identity.browser.test.tsx 验证新能力发送 `{ op: "chats", accountId, query }`，不启动后台任务；缓存搜索结果保持已选群标签及联系人，失败后允许重试。
- [x] 先运行协议定向测试观察缺少 searchGroups 的失败，然后实现 proto.ts/client.ts 群检索、runtime.ts 缓存、可选 wire 字段和 use-lark-task-directory.ts 能力分流。
- [x] 更新 lark-user-identity-rpc-client.ts：带 query 的 chats 和 user_search 使用 20 秒 RPC 截止，协议请求总预算 15 秒；旧完整目录仍 15 分钟。增加定时器回归。
- [x] `npm run build:client` 后运行相关 server/protocol/client 测试；browser 使用 `npx vitest run --config vitest.lark-identity.config.ts src/screens/settings/channels/lark-task-identity.browser.test.tsx --bail=1`。类型检查各改动 workspace，lint/format 使用根 npm scripts。105 项回归通过。
- [x] 用改后 protocol 只读实测“袁昌旺的机器人矩阵”“袁昌旺的”和目标群 ID `7663111815336873258`，均命中。前轮的 13 个结果是机器人，不能作为群聊验收依据；前轮用机器人 ID 调用群详情的空响应也不能证明真实群 ID 查询失败。不启动 observer，不写凭证，不发消息，结束后比对个人状态文件未变。更正验收记录保存在 `/Users/bytedance/paseo/lark-group-search-entity-verification-20261213.md`。
