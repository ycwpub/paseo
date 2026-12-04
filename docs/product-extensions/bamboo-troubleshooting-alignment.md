# Bamboo 对账排查分层

Paseo 负责监听、群消息扫描、归因记录入表、持久队列和 Agent 生命周期。
安装的 `life-settle-ai-assistant` 公共 Runner 负责业务认领、排查准备、发布回读、
独立审核、关闭通知及原始产物恢复。LLM 编排保留在 Agent 会话中。

## 入口

| 触发方式          | 采集与入表                                      | AI 执行                                                    |
| ----------------- | ----------------------------------------------- | ---------------------------------------------------------- |
| 实时报警          | Paseo 飞书事件监听 → 原生归因记录存储           | 单条父 Agent 使用 `bamboo guide alarm-troubleshoot-closed` |
| 定时 / 手动群扫描 | Paseo `listChatMessages` → 同一原生归因记录存储 | 每条真实 Base 记录进入单条持久队列                         |
| 未认领记录轮询    | 查询配置日期范围内的真实归因表                  | 单条队列，继承同一执行引用                                 |
| 手动 result_id    | 保留公共单条入口                                | 明确选中的 result_id 可在自动排查关闭时执行                |
| 旧批量 / 中断任务 | 保留原请求、扫描审计、工作目录和 work items     | 消费原始 `resume-auto-orchestration`；不重新认领           |

`alarm-troubleshoot-closed`、`alarms-troubleshoot-closed` 是 guide 名称。
新消息采集不再调用 `groups-scan-and-troubleshoot`，也不生成新的目录批量任务。
旧批量任务仍使用安装的批量 guide 恢复原来的执行范围。

## 采集契约

- 监听和群扫描共用 `LarkAlertTroubleshooterRecordStore.upsertMessage`。
  先核对消息和 Bamboo URL 的 result_id，并使用公共只读能力获取结果元数据。
  对齐现有单条转换口径：核验规则 ID，标题优先使用原始报警卡片、缺失时从结果补齐，
  任务时间优先使用真实结果的检查时间；任务时间决定日报日期。
  元数据缺失或冲突时记录具体失败，不使用扫描时刻填充业务时间。
- 原生表存储负责日报解析和创建、字段规范、`unique_id=result_id` 去重、
  标准 UUID v4 `client_token`、新增后的真实回读验证。回读通过后才持久化执行引用、
  入队和启动 AI；失败不会启动该记录的 Agent。
- 群扫描保留完整配置窗口及重叠补偿，不根据最新已入表消息缩短窗口。
  分群读取失败不阻断其他群，消息转换失败不阻断其他消息。
  扫描审计保留在工作目录 `.tmp`，可用于恢复失败消息。
- 群读取使用配置的 bot；只有明确的 `230002` 才允许使用同一 App 的受管用户身份回退。
  身份和权限失败必须保留真实错误及恢复路径。
- 监听、定时扫描、自动排查三个开关独立。关闭自动排查仍采集入表；
  开启后处理持久队列。手动选择 result_id 保持显式执行能力。

## 提示词与执行引用

- 插件 `promptTemplate` 通过共享模板渲染器替换内置变量和 Project 变量。
  例如 `{{record_id}}` 使用真实 Base ID，`{{result_id}}` 使用真实报警 ID，
  `{{owner_name}}` 可来自 Project 的 `ownerName`。未知变量在 Agent 创建前报错。
- 替换后的处理提示词位于父 Agent 的实际首条/续跑提示词前部，随后附加公共 guide、
  精确结果范围、SOP、原产物路径、恢复与完成条件。提示词中不保存凭证。
- `workflow-requests.json` 中新消息只保存 Base 身份和执行引用，不保存业务字段快照，
  不承担第二套 Base 状态机。执行前回读真实 Base；重启后复用原工作目录和产物路径。
- 公共 Runner 仍是业务认领及结果写入的唯一所有者，Paseo 的队列生命周期回调不再
  提前写入 `processing`。每个新任务仅处理指定结果，不执行群扫描或目录 drain。

## 恢复与完成条件

- 不删除或迁移旧 `bamboo-request:*`、`bamboo-directory:*`、legacy references。
  已有认领继续使用原 work items、prepare 文件、父 Agent 与工作目录。
  旧批量 work items 中的报警再次入表时复用原批量执行引用，归属冲突保持 pending。
  不根据最新时间猜选旧 attempt；缺失或歧义的可信引用保持 pending。
- 暂停、失败和 pending 任务必须显式继续，轮询不得新建父任务绕过门禁。
  同一记录重新投递不重复执行；任务配置变更不改写已有原始产物引用。
- 父 Agent 退出或文本宣称完成不足以关闭任务。宿主运行确定性的公共 Runner 核验，
  并检查物理 `single-summary.json`；旧批量需要原 drain 与 `run-report.json` 的完成条件。
  缺失、冲突、伪造 ready、审核/回读阻断或通知失败保持具体失败原因。
- 使用配置的机器人和 Project 网络执行环境。独立 investigator/reviewer 的实际创建
  和审核回执决定隔离模式；提示词限制只能说明 `instruction_only`。
  自动归档仍在整次队列执行终态后处理，不改变任务结果或自动重试限制。

## 验收路径

1. Project → Bamboo 对账自动排查，配置机器人、群、归因目录、SOP 和处理提示词；
   填入 `result={{result_id}} record={{record_id}}`，开启监听和排查。
   投递一个新的真实报警：先看到归因表记录，随后任务显示该真实记录 ID，父 Agent
   首条提示词必须包含替换后的 ID，且只认领指定结果。
2. 使用手动扫描的回溯/排除窗口。审计必须包含准确群与窗口；
   监听和扫描重复命中同一 result_id 时，表记录和执行任务各只有一条。
3. 关闭自动排查，监听及扫描仍入表，任务保持 queued，不启动 Agent。
   手动选定另一 result_id 仍可执行；分别关闭监听与定时扫描验证互不替代。
4. 将提示词改成未知变量，或使元数据查询/入表回读失败；
   对应任务保留具体错误，该记录不得启动 Agent，其他有效记录继续处理。
5. 暂停已准备的任务并继续，再在测试 daemon 重启后继续：
   task、Base record、工作目录和原始认领文件保持一致，已完成发布/通知不重放。
   旧批量/legacy 文件缺失或冲突时保持 pending，不创建替代认领。
6. 检查最终物理审核、关闭、通知和宿主验证产物，确认完成状态与真实结果一致。

单元与本地 CLI fixture 测试只验证程序契约，不代表业务资源实测或新版桌面应用已安装。
Argos 保持其独立[契约](./argos-troubleshooting-alignment.md)。
