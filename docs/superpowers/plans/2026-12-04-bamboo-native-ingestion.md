# Bamboo 原生消息入表与提示词排查 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 监听与扫描均使用 Paseo 飞书能力，将真实报警按 result_id 幂等插入归因表，随后使用替换变量后的插件提示词启动 AI。

**Architecture:** 消息采集和业务执行分层。复用 LarkAlertTroubleshooterRecordStore 的日报解析、建表、幂等写入及回读，队列只保存执行引用；公开 Bamboo runner 继续拥有业务认领、审核和关闭。旧的本地 single/batch 请求保持原始产物恢复，不重复扫描、认领或发布。

**Tech Stack:** TypeScript, Vitest, Paseo plugin manager, Lark SDK, installed life-settle-ai-assistant CLI.

### Task 1: 对齐真实报警转换

Files: `packages/server/src/server/plugin/bamboo-alert-record-contract.ts`,
`bamboo-attribution-record.ts`, `alert-troubleshooter-record-store.ts` and corresponding tests.

- [x] 对照上游 prepare-single-alert，先测试缺失/冲突的 result_id、任务时间与规则字段。
- [x] 原生入表前使用公开只读能力补齐权威元数据；解析器保留原始消息定位；任务日期不得使用扫描时刻代替。
- [x] 使用 targeted Vitest `--bail=1` 验证失败与通过，回读仍必须匹配 result_id。

### Task 2: 统一采集并保留执行引用

Files: `packages/server/src/server/plugin/bamboo-troubleshooter-manager.ts`,
`bamboo-workflow-record-store.ts` and corresponding tests.

- [x] 先测试开启排查时调用 listChatMessages 和真实 recordStore.upsertMessage，入表失败不创建 Agent。
- [x] 新扫描始终调用 collectScheduledBambooAlerts；轮询从真实未认领表记录生成队列引用。
- [x] 新引用仅保存 record_id/result_id/tableDate 与原工作目录；每次执行回读 Base，不缓存业务字段。
- [x] 保留已有 single/batch 与 legacy references 的恢复，旧认领无可信产物时仍 pending。

### Task 3: 提示词与闭环验证

Files: `packages/server/src/server/plugin/bamboo-public-closed-loop.ts`,
`bamboo-troubleshooter-manager.test.ts`, `bamboo-public-closed-loop.test.ts`,
`docs/product-extensions/bamboo-troubleshooting-alignment.md`.

- [x] 先测试插件与 Project 变量替换后进入实际 launchAgent/continueAgent，未知变量不启动 AI。
- [x] 将用户处理提示词放在父 Agent 提示词前部，附加公共 runner 的执行与恢复契约。
- [x] 测试实时/手动/定时扫描、去重、采集关闭排查、未认领轮询、重启引用与旧任务恢复。
- [x] 执行变更测试、类型检查、lint、格式及 server 构建，隔离验证运行时，不中断正在运行的业务任务。

## 验证证据

- 已验证变更对应的定向 Vitest；共享队列管理器 43、Bamboo 管理器 9、
  工作流存储 26、归因记录存储 23、公共闭环 67 项测试均通过，元数据及转换测试通过。
- 重放旧批量 work items 中的报警时复用原批量队列与工作目录，归属冲突保持 pending，
  不创建新的单条认领；独立新记录继续入队。
- `npm run typecheck:server`、server/CLI 构建、变更文件 lint 与格式检查通过；
  上游文件改动债务保持 282，未新增。
- 真实只读 `bamboo rules result` 验证 result_id `22666969`、rule_id `12250`、
  task_time `2026-12-02 10:06:37`；适配实际 HTTP 200 / code 1 / success 响应。
- 构建产物在独立 `PASEO_HOME` 启动，`/api/health` 返回 HTTP 200 / status ok，
  supervisor/worker 正常退出。独立目录未配置业务插件，此项仅证明 daemon 可启动。
- 新链路尚未执行真实 Base 写入和 AI 业务闭环，尚未安装新版桌面应用。

初始实现授权为“合理则落地”；用户后续已授权提交、合入 `feature_paseo` 并删除来源分支。
本次不包含推送或生产 daemon 重启。
