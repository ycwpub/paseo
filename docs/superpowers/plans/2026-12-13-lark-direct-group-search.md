# 飞书群聊直接搜索实施计划

**Goal:** 群规则按名称查询不再等待完整会话列表；查询失败可重试，不返回伪装成空列表的失败结果。

**Architecture:** 复用只读 UNIVERSAL_SEARCH 11021，群实体为 2。现有 chats action 新增可选 query，由 larkPersonalGroupSearch 能力标记在客户端分流。完整目录读取保持原语义。

**Tech Stack:** TypeScript、protobufjs、Zod、Vitest browser。

用户已授权修复；在独立 worktree 内执行，不提交、不合并、不安装、不重启共享 daemon。

- [x] 协议回归：在 contact-search.test.ts 验证 `searchGroups(" 袁 ")` 请求实体 2、完整分页、同名不同 ID、过滤非群实体、失败和超时；numeric ID 请求 64，空响应必须失败。
- [x] wire 回归：在 user-identity.test.ts 验证 chats 的可选 query 不影响旧请求。新增能力字段必须 optional。
- [x] runtime 回归：在 runtime.test.ts 验证查询不会调用 listChats，同一查询并发复用、5 分钟过期、失败重试、连接替换拒绝迟到结果。
- [x] browser 回归：在 lark-task-identity.browser.test.tsx 验证新能力发送 `{ op: "chats", accountId, query }`，不启动后台任务；缓存搜索结果保持已选群标签及联系人，失败后允许重试。
- [x] 先运行协议定向测试观察缺少 searchGroups 的失败，然后实现 proto.ts/client.ts 群检索、runtime.ts 缓存、可选 wire 字段和 use-lark-task-directory.ts 能力分流。
- [x] 更新 lark-user-identity-rpc-client.ts：带 query 的 chats 和 user_search 使用 20 秒 RPC 截止，协议请求总预算 15 秒；旧完整目录仍 15 分钟。增加定时器回归。
- [x] `npm run build:client` 后运行相关 server/protocol/client 测试；browser 使用 `npx vitest run --config vitest.lark-identity.config.ts src/screens/settings/channels/lark-task-identity.browser.test.tsx --bail=1`。类型检查各改动 workspace，lint/format 使用根 npm scripts。105 项回归通过。
- [x] 用改后 protocol 只读实测“袁昌旺的”“梁蕊”；不启动 observer，不写凭证，不发消息，结束后比对个人状态文件未变。验收记录保存在 `/Users/bytedance/paseo/lark-directory-search-latency-verification-20261213.md`。群 ID 仍为空响应，已记录限制。
