# 飞书定时提醒身份对齐实施计划

**Goal:** 定时提醒支持机器人和已登录用户身份，沿用身份目录及个人协议连接。

**Architecture:** 提醒协议兼容旧机器人字段；独立身份适配器负责绑定、历史读取与带回执发送。提醒服务持久化运行绑定和发送状态，防止重启、编辑及停止竞争导致错发。编辑器按身份保存目录选择。

**Tech Stack:** TypeScript、Zod、React Native、Vitest。

用户已批准在独立 worktree 实施；在本会话直接执行，不提交、合并或重启共享 daemon。

- [x] 协议与迁移：修改 reminder-types.ts、reminder-rpc-schemas.test.ts、lark-reminder-store.ts。保留 botId 兼容入口，新增 user/accountId、identityBindings、identity、delivery。用用户创建/重载和旧机器人迁移测试验证。
- [x] 身份适配器：新增 lark-reminder-identity.ts，复用 runtime.requireConnection、recentHistory、sendText 与机器人 sendTextWithResult；数字个人会话和用户 ID 验证，发送前后核对版本与凭证。
- [x] 执行：修改 lark-reminder-service.ts，保存 sending/unknown/sent；仅有效回执计数，未知投递停止；每次异步边界检查配置代次和运行状态。个人观察接线不消费其他任务消息。
- [x] 界面：复用身份选择器与 useLarkTaskDirectory；独立目录草稿、名称回退、无机器人创建、旧宿主能力提示与错误反馈。
- [x] 验证：定向协议、服务、界面测试；类型、lint、格式检查；记录真实飞书投递未经验收。

验证结果：协议 5 项、机器人提醒 10 项、用户身份与恢复 16 项、编辑器 15 项、Chromium 4 项，共 50 项通过。Chromium 使用真实提醒表单、身份选择器和目录 hook，替换宿主请求与主题绑定；包含 390px 窄屏和列表名称解析。全仓类型、lint、格式检查通过。独立分支上的预算/overlay 脚本按既有规则跳过，未修改分类器或测试总入口。

实施备注：个人运行时已经由 channel service 持有，因此仅注入提醒适配器，bootstrap 无需改动。发送与历史读取限时 60 秒；发送超时或重启发现未完成发送时保留未知状态，需核对后重新启用。真实飞书投递尚未验收；本次未提交、合并、安装或重启共享 daemon。

关键回归断言：

```ts
expect(request.sender).toEqual({ type: "user", accountId: "account-1" });
expect(reloaded.list()[0]?.sender.type).toBe("user");
expect(service.list()[0]).toMatchObject({ status: "error", sendCount: 0 });
expect(send).not.toHaveBeenCalled();
```

执行命令：

```sh
npx vitest run packages/protocol/src/channel/lark/reminder-rpc-schemas.test.ts packages/server/src/server/channels/lark/lark-reminder-service.test.ts packages/server/src/server/channels/lark/lark-reminder-identity.test.ts packages/app/src/screens/settings/channels/lark-reminder-section.test.tsx
(cd packages/app && npx vitest run --config vitest.lark-reminder.config.ts)
npm run build:protocol:clean
npm run build:client
npm run typecheck
npm run lint
npm run format:check
```
