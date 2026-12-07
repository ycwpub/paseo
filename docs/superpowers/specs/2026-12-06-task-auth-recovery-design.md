# 任务授权诊断、原任务恢复和业务进度

基线：本地 `feature_paseo@0eabba37a173a500ac5f83d93e88323e39a43ae6`。
用户已条件授权：合理建议直接采纳，不合理拒绝，不确定事项确认。

## 采纳与边界

1. 采纳任务级飞书接入诊断和实际业务资源只读校验。区分任务实际绑定、
   当前 Project 配置、宿主个人授权；不把一个通道的授权成功当作另一个通道成功。
2. 采纳同身份凭证更新和原 Agent 继续执行。保留 Agent、Workspace、provider
   persistence、认领和证据。身份变化必须显式提示，不静默替换 Bot/App/OAuth 用户。
3. 采纳已有检查点和回执的业务进度展示。复用共享队列及 Runner，缺失信息显示
   “未知/待核验”；不从 Agent 回答推断发布、审核、通知或最终验收成功。
4. 用户已确认 `/root/review_22802561_final` 来自 TRAE 会话的 `spawn_agent`。
   其宿主标识、查询和回执应由 TRAE 提供；Paseo 不伪造这些外部子 Agent，
   不把路径变成 Paseo UUID，不把工具目录限制宣称为 Shell 权限隔离。

## 基线调查证据（实现前）

- Bamboo continuation 给未加载父 Agent 传入 `options.env`，但 AgentManager
  的 resume 使用 `record.launchEnv`；已有父 Agent 的 continuation 完全跳过 env 更新。
- 任务页的授权动作引用当前 Project Bot/App，可能与原任务绑定不同。
- 已有原任务 continuation、原范围和原回执恢复；界面三项原 ID 保留测试通过。
- 已有 `report.businessClose`、`notificationClose`、`auditFiles`，
  任务页目前仅打印 JSON；队列终态不能独立证明所有业务步骤通过。
- `resume-auto-orchestration` 会写 `auto-orchestrator-state.json`；
  只读诊断不得执行该命令，只读读取已有状态。
- Provider 子 Agent 已有独立持久索引、父子关系和时间线 RPC。TRAE 会话子 Agent
  属于另一个宿主，当前没有经过验证的对应关系。

## 实现方式

### 原 Agent 环境

为 resume/reload 的宿主调用增加明确的临时 env 覆盖，合并旧非敏感启动配置后
用于 provider launch。临时凭证不得因 resume/reload 新增持久化，也不得进入
公开 DTO、日志、Secret 指纹或幂等键。

原父 Agent 已加载时，在现有生命周期串行区安全重开同一个 provider 会话，
复用 persistence handle；没有可信 handle、仍有其他在途任务、身份不一致、
释放失败或恢复失败时保留原记录并返回可恢复 pending，不创建替身父会话。
没有 env 更新的既有 continuation 继续保持原行为。

### 任务接入诊断

使用独立白名单 DTO，服务端仅输出 Bot/App、认证通道、Profile、配置来源、
非敏感 revision、已知身份/有效期、绑定差异和最近校验结果。未知信息明确未知。
凭证 revision 不改变任务/认领/通知幂等键，不根据 Secret 计算可公开指纹。

在任务页增加“校验当前任务接入”，走关联原任务的受控资源读取，复用任务执行
通道的凭证解析和网络管控。限定原任务已记录的资源；不调用 prepare、认领、
发布、关闭、通知或重试队列。身份校验、资源读取、scope 和网络失败分别报告。
普通授权 Token 缓存的本地续期不属于业务写入，不新增禁止正常缓存的限制。
原任务旧绑定未知时只诊断，不猜测身份，也不引导授权当前配置中的其他应用。

### 业务进度

共享只读投影输出六阶段：取证、发布回读、审核、业务回写、通知、最终核验。
阶段状态、当前阻断、下一动作和证据引用必须来自原目录已有结构化回执。
校验文件范围和任务关联；不采信任意路径、任意 JSON 或仅文件存在。
复用原任务和稳定目录，不新增并行业务状态机，不复制上游 Runner。

UI 分开展示 Agent 执行状态与业务验收状态。通知失败可以独立显示未完成；
不擅自重定义原有逐条业务结果和批量 drain 的成功语义。
旧记录无阶段字段仍可读；新能力在客户端入口一次性检测。

## 验证与交付

定向验证覆盖 live/stored/archived 原父 Agent、新 env 到达真实 provider launch
边界、旧 timeline/config/认领保留、同身份轮换、身份变化阻断、并发与失败清理；
诊断无秘密、实际只读入口、六阶段缺失/损坏回执、Agent 结束但业务未验收。
执行整仓类型检查、lint、格式检查、Server/CLI 构建及 384 共享文件预算。
若涉及跨包旧声明，先构建再判断类型错误。

最终报告保存到 `/Users/bytedance/paseo`，逐项记录已采纳、拒绝、外部宿主缺口
和真实验证结果。测试只使用隔离环境；不提交、合入、推送、发布、安装或重启
主 daemon，除非用户随后授权。
