# 任务授权与闭环进度 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development task-by-task. 用户已授权直接落实合理建议；无需重复征求执行许可。本轮不提交代码。

**Goal:** 补齐任务实际授权诊断、同身份原 Agent 恢复和基于真实回执的业务进度。

**Architecture:** 复用现有授权解析器、Agent 生命周期串行区、持久化队列和公开 Runner。
新增白名单诊断与只读进度投影，不增加第二套业务状态机；TRAE 子 Agent 接口另交宿主。

**Tech Stack:** TypeScript、Zod、Vitest、React Native/Expo、既有 Node 进程执行器。

**当前状态：** Task1、Task2、Task3 独立规格与质量均通过。首轮最终集成 FAIL1
已最小修复：原 `table` 输入与手动续跑的当前 `manual` 触发分别验证，
任务身份、原产物 attempt 及规范输入哈希校验保留。Argos 和内部 Bamboo
真实物理队列 RED/GREEN、最新所属 187 项回归通过；两侧真实浏览器 r8
通过（2 项，51.5 秒），含刷新重开及原 Workspace 文件实际打开。
补修后整仓 Server/CLI 构建、类型、格式、lint、diff 与 384/384 预算通过；
117/117 新冻结与门禁后源码一致。最终独立集成复审
`/tmp/paseo-owner-final-trigger-integration-result.md` PASS，无必需问题。
所有历史 FAIL 与原冻结保留，下文各轮待办描述仅为历史。
真实 Provider 的 live/stored 场景收到新环境，新增凭证通道场景按预期拒绝恢复；
外部 App/用户通道不一致被识别，原资源权限、发布/通知与真实业务闭环未验证。
第 4 项已明确交 TRAE 宿主，统一接入尚未实现。本轮未提交、合入、部署或重启主 daemon。

---

## Task 1：修复原父 Agent 的执行环境

**Files:**

- Modify: `packages/server/src/server/agent/agent-manager.ts`
- Modify: `packages/server/src/server/plugin/bamboo-agent-continuation.ts`
- Test: `packages/server/src/server/plugin/bamboo-agent-continuation.test.ts`
- Create/Test: `packages/server/src/server/agent/agent-resume-environment.test.ts`

- [x] 在现有真实 AgentManager + FakeAgentClient fixture 中增加原启动 env 不为空的
      stored/live/archived 场景。断言 `client.resumeSession` launch context 获取新
      `FEISHU_BOT_APP_SECRET`、原 App/Profile 不变、Agent/Workspace/persistence/timeline 不变。
      断言持久记录不新增临时 Secret，失败不调用 `createSession`。
- [x] 先执行定向测试并保存预期失败。命令：
      `npm exec --workspace=@getpaseo/server -- vitest run src/server/plugin/bamboo-agent-continuation.test.ts --bail=1`。
- [x] 在 `ResumeAgentOptions` 和 reload 的内部 options 增加可选临时 `env`。
      env 只用于 session config/launch context，不替换持久 `record.launchEnv`。
      示例合并边界：
  ```ts
  const runtimeEnv = options?.env ? { ...record?.launchEnv, ...options.env } : record?.launchEnv;
  ```
- [x] continuation 有新 env 且原父 Agent 已加载时，在原生命周期方法里重开原
      persistence 会话。身份变化、缺 handle、在途工作或关闭失败均阻断；
      env 未提供时保留现有不重载行为。不要直接修改 `process.env`。
- [x] 运行两个指定测试文件、检查失败清理和无新增秘密，记录绿测试结果。

原修复的定向证据保留。后续 4 项边界及 3 项恢复遗漏已修复并冻结，三项最新
规格复审 PASS，无必需问题；独立质量审查 FAIL，新增三项失败路径缺口已确认，
只做最小修复与受影响用例，不重启已接受的全面审查。最新受影响用例 12 项通过、
53 项未选中，不重跑未变化的绿测试。
真实 Codex/shell 的 live、stored 场景收到新环境；runtime OAuth 通道注入场景
按预期拒绝恢复，没有实际 Shell 收到新环境的证据。原身份与物理记录保留。
合成 bot 场景的测试子进程隔离了真实宿主 OAuth 通道，
模型响应为本地夹具，不能作为外部飞书授权证据。
证据：`/tmp/task1-final-followup-fix-result.md`、
`/tmp/task1-final-followup-spec-result.md`、
`/tmp/paseo-owner-real-provider-recovery-isolated-channels.json`。
质量审查：`/tmp/task1-final-quality-result.md`；三项为旧临时 runtime 的失败刷新
准入、shutdown 的未注册候选清理、条件写入拒绝后的队列推进。修复回执为
`/tmp/task1-quality-fix-result.md`，三项修复已冻结；新增四项直接回归通过，
定向 lint、server 类型检查、格式和 384/384 预算通过。最新规格复审
`/tmp/task1-quality-fix-spec-result.md`：I2/I3 通过，I1 的原任务加载器前置校验
失败仍绕过临时会话失效标记。已核对并只修该边界，新增直接回归 1 项通过、
69 项未选中；只修改 manager 和 continuation 测试，source19 的其他 17 项不变。
回执 `/tmp/task1-i1-loader-fix-result.md`，冻结 manifest
`/tmp/task1-i1-loader-fix-sha256.log`。独立规格复审
`/tmp/task1-i1-loader-spec-result.md` PASS，19/19 核对一致；质量复审
`/tmp/task1-i1-loader-quality-result.md` FAIL，仅 Q1：旧 expectedRun A 的拒绝可能
误使刚成功重开的 C 失效。I2/I3 质量通过。源码确认后仅修失效归属并补一项直接
并发回归已完成，回执 `/tmp/task1-i1-stale-owner-fix-result.md`。新增用例 RED 后
GREEN 通过 1 项、70 项未选中，source19 的其他 17 项不变，384/384 预算通过。
原绑定 A 的过期重试拒绝后，临时会话 C 的实际 Bamboo 续跑和普通运行均正常；
原记录缓存及物理字节不变。独立规格复审
`/tmp/task1-i1-stale-owner-spec-result.md` PASS，19/19 核对一致；质量复审
`/tmp/task1-i1-stale-owner-quality-result.md` PASS，无必需问题。任务 1 已完成独立复核，
任务 2 首轮冻结实现已完成独立规格审查，七项必需缺口正在最小修正，
不重启已接受全面审查或重跑未变化绿测试。

## Task 2：任务接入诊断和同身份 revision

**Files:**

- Create/Test: `packages/server/src/server/plugin/alert-task-auth-diagnostics.ts` 与 `.test.ts`
- Create/Test: `packages/protocol/src/plugin/alert-task-inspection.ts` 与 `.test.ts`
- Modify: `packages/server/src/server/plugin/bamboo-bot-credential-store.ts`
- Modify: `packages/server/src/server/plugin/bamboo-bot-credential-resolver.ts`
- Modify: `packages/server/src/server/plugin/alert-troubleshooter-manager.ts`
- Modify: `packages/server/src/server/plugin/alert-troubleshooter-queue-store.ts`
- Modify: `packages/server/src/server/plugin/plugin-service.ts`
- Modify: `packages/server/src/server/plugin/plugin-session.ts`
- Modify: `packages/server/src/server/bootstrap.ts`
- Modify: `packages/protocol/src/plugin/alert-troubleshooter-types.ts`
- Modify: `packages/protocol/src/plugin/alert-troubleshooter-rpc-schemas.ts`
- Modify: `packages/protocol/src/messages.ts`
- Modify: `packages/client/src/daemon-resource-rpc-client.ts`
- Modify: `packages/client/src/daemon-client-core.ts`
- Create/Test: `packages/app/src/plugins/alert-troubleshooter/alert-task-auth-card.tsx` 与 `.test.tsx`
- Modify: `packages/app/src/plugins/alert-troubleshooter/alert-troubleshooter-task-list-page.tsx`

- [x] 写失败测试，构造原绑定 A、当前配置 B 和两个 Profile，断言诊断报告差异，
      且 JSON 不包含 Secret/Token、未知有效期显示未知，不触发 enqueue/prepare/publish。
- [x] 白名单数据结构独立于 env：
  ```ts
  interface TaskAuthIdentity {
    appId: string | null;
    botId: string | null;
    channel: "bot" | "user" | "unknown";
    bytedcliProfile: string | null;
    larkCliProfile: string | null;
    actorId: string | null;
    source: string;
    revision: string | null;
    expiresAt: string | null;
  }
  ```
- [x] 凭证版本使用独立非敏感 revision；同身份轮换更新，未变化配置保留。
      不使用 Secret hash。旧记录读取时无 revision 仍明确未知。
- [x] 在任务实际创建边界保存白名单原绑定，正常执行可附加其实际产物关联。
      恢复不重写原绑定；旧任务不从当前 Project 猜测原身份。
      只读诊断基于原绑定和原资源，不返回原 env，不保存检验或触发队列恢复。
- [x] 新增 dotted `plugin.alert_troubleshooter.task.inspect.request/response`；
      参数为 pluginId/appId/projectId/taskId 和是否进行实际资源只读校验。
      通过既有 plugin identity/operation permission 保护，能力在 UI 入口检测一次。
- [x] 实际校验复用 Task env 解析与受管进程/network executor，对已绑定原资源
      做限定读取；返回 identity/resource/scope/network 四类结果。
      没有原资源或可信绑定时报告不可校验，不借当前配置补造。
- [x] UI 显示任务绑定、当前配置、来源、Profile、revision、有效期/未知及检验结果；
      授权动作使用任务绑定。实际业务资源不可用的缺口明确记录，不编造成功。
- [x] 执行上述新增测试以及凭证 store/resolver、plugin-session 和任务页定向测试。

Task2 实现回执 `/tmp/task2-final-receipt.md`，源码冻结
`/tmp/task2-frozen-source-sha256.log`（38 项），Task1 source19 保持 19/19 不变。
33 项不同定向测试、相关构建、四包类型检查和定向 lint 通过；独立规格审查尚未结束，
之后再进行独立质量审查，当前清单未勾选为最终验收完成。
真实外部新任务的两侧身份差异诊断通过：
`/tmp/paseo-owner-external-task-inspection.json`；原资源绑定包括受支持 larkoffice Wiki，
实际 CLI 返回另一 App 的用户通道，正确停止资源读取。两侧队列内容、mtime、
主 daemon PID `90119` 和业务/机器人配置保持不变。原资源权限尚未验证。
首轮产品域名缺口和第二轮本地配置夹具缺口的完整失败日志均保留；只修正了验收夹具
对 data 的合并方式，没有为复验修改产品代码。验收后冻结文件核对 38/38 一致。

首轮独立规格 `/tmp/task2-spec-result.md` FAIL，F1–F7 均按实际源码确认：
失败回写身份检查、未知原资源回退、Argos 实际原 Agent/产物恢复、初次 Argos
Agent 环境、有效 lark-cli Profile 捕获、原 URL 语法边界和未知 CLI 错误码。
七项修正已交付，回执 `/tmp/task2-spec-fix-receipt.md`，冻结
`/tmp/task2-spec-fix-sha256.log`（44 项）；Task1 source19 未漂移。
修正定向测试、构建、整仓类型检查、定向 lint 与 384/384 预算通过。
独立规格复审 `/tmp/task2-seven-fixes-spec-result.md` FAIL，F1–F6 及实际原产物
恢复通过。剩余三处边界已核对源码并交最小修复：未知 AuthError 子类型、
损坏清单的解析原文、暂停旧任务的身份/原资源回写检查。最新回执
`/tmp/task2-r123-fix-receipt.md`，冻结 `/tmp/task2-r123-sha256.log`（46 项，
含原 44 项及两个未改依赖）；六个 owning 文件修改，其余 38 项及 Task1 19/19 一致。
新增 26 项受影响回归通过，定向 lint、server 类型检查与构建、384/384 预算通过。
独立规格复审 `/tmp/task2-r123-spec-result.md` FAIL：R1/R2 通过，仅 R3 最后
队列读取期间 Project 接入切换仍可能到达暂停回写端口。新独立回归复现。
正在最小修 manager/owning test、必要 queue guard；下一回执
`/tmp/task2-pause-final-await-fix-receipt.md`，未重启此前通过项或已绿浏览器/CLI。
原首轮及本轮 FAIL 保留；规格通过前不启动质量审查或进入 Task3。
本次 final-await 实验候选的新增受影响回归通过 10 项，36 项未选中。
同步文件读取方案未通过 `paseo(no-sync-io)`，已撤回产品修改；当前原竞态仍为 RED。
实验构建与预算通过不能证明当前源码已修复，旧 GREEN 保留为撤回候选的历史证据。
后续最小异步修复已完成并冻结：复用 PluginService 配置更新的实际串行区和
queue 的异步原 attempt 归属校验，外部 sink 完成等待放到两者释放之后。
回执 `/tmp/task2-pause-final-await-fix-receipt.md`，冻结
`/tmp/task2-pause-final-await-fix-sha256.log`，67/67 一致。15 项受影响回归通过，
定向 lint、server 类型检查与构建、384/384 预算通过；其他 baseline41 与
Task1 source19 不变。不绕过 lint、不增加第二套配置管理机制。
独立规格复核 `/tmp/task2-pause-final-await-spec-result.md` FAIL，仅一项 Important：
同 Bot ID 的真实 channel 凭证可独立切换 App，Project data/revision 不变，
旧身份校验后仍能到达一次 `markPaused`。Project/队列竞态与重入等原修复被接受。
该真实来源缺口已最小修复并冻结，回执
`/tmp/task2-existing-credential-fix-receipt.md`：实际 existing Bot 的同步 App/revision
证明、自定义凭证所属条目有效性证明均在最终 sink 启动前校验，无异步归属缺口。
16 项新增真实来源回归及 4 项受影响接线回归通过；未重跑未变绿测试。
定向 lint、server 类型检查、构建、格式和 384/384 预算通过，Task1 source19 未变，
最终冻结 96/96 一致。独立规格 `/tmp/task2-existing-credential-spec-result.md` PASS，
无必需问题；最新冻结、Task1 19/19 和预算均经独立核验。独立质量
`/tmp/task2-quality-result.md` PASS，无 Critical/Important/Minor 问题；
冻结 96/96、Task1 19/19 再次核验一致，未重跑已绿测试。任务 2 已完成独立复核，
可以进入 Task3；最终组合验收和整仓门禁仍待完成。
日志：`/tmp/task2-pause-final-await-green.log`、
`/tmp/task2-pause-final-await-owning-server-build.log`。
修正后的两侧实际管理器/受管 CLI 验收
`/tmp/paseo-owner-external-task-inspection-task2-fixed.json` PASS，身份不一致时正确
停止原资源读取。隔离文件与 source44 核对通过，主 daemon PID `90119`、
业务与 Bot 配置未变。原资源权限和业务闭环仍未证明。

R123 冻结后两侧受管 CLI 再验通过，证据
`/tmp/paseo-owner-external-task-inspection-r123.json` 与 isolation 文件。
两侧均识别实际 App/用户通道不一致并停止原资源读取；队列 bytes/mtime 不变，
主 daemon PID `90119`、业务与 Bot 配置未变，临时目录已删。原资源权限仍未证明。

## Task 3：共享业务进度投影

**Files:**

- Create/Test: `packages/server/src/server/plugin/alert-task-business-progress.ts` 与 `.test.ts`
- Create/Test: `packages/app/src/plugins/alert-troubleshooter/alert-task-business-progress.tsx` 与 `.test.tsx`
- Modify: `packages/protocol/src/plugin/alert-task-inspection.ts`
- Modify: `packages/server/src/server/plugin/alert-task-auth-diagnostics.ts` 的组合入口
- Modify: `packages/app/src/plugins/alert-troubleshooter/alert-troubleshooter-task-list-page.tsx`

- [x] 使用真实临时目录 fixture，写入原任务关联的 `auto-orchestrator-state.json`、
      原 result/review/close 文件及 final summary。先验证缺失字段不会被当作成功。
- [x] 六阶段投影采用固定 ID 和证据判据：
  ```ts
  type BusinessStage =
    | "evidence"
    | "publish_readback"
    | "review"
    | "business_writeback"
    | "notification"
    | "final_verification";
  type StageStatus = "unknown" | "pending" | "running" | "succeeded" | "failed";
  ```
- [x] 只读解析已有原目录和已知文件，验证 task/result/claim 关联、文件范围和 JSON
      结构。`next_action` 只来自已有 Runner 状态，不调用会写状态的 resume。
- [x] 复用 inspect RPC 返回投影，读失败保留错误和下一动作，不修改队列调度、
      原 task ID 或业务结果状态。
- [x] UI 单独显示 Agent 执行状态和业务验收状态，六阶段、阻断、下一动作、
      可打开的证据引用。无回执显示“未知/待核验”，不是“已完成”。
- [x] 覆盖中断、重启、通知失败、发布缺回读、回读不一致、审核失败和旧记录；
      原成功回执不被重放。定向执行新增和实际改动路径的测试，不重跑未变化的
      原 continuation 绿测试。

实现已交付并冻结，`/tmp/task3-final-receipt.md`、详细回执
`/tmp/task3-implementation-receipt.md` 和 `/tmp/task3-frozen-source-sha256.log`。
Controller 核对冻结 113/113；其中含源码与既有验证材料，不把总数当作改动文件数。
25 个 owning 文件，51 项服务端、3 项 UI 模型回归通过，所属构建、类型检查、
lint 和格式通过。两轮 CLI 预审的 6 项及 4 项具体问题已按当前源码与生产契约核对，
修正并保留 RED/GREEN；历史报告分别为
`/tmp/task3-spec-fail6-historical-20261207T0456.md` 与 `/tmp/task3-spec-result-r2.md`，
它们不替代 Controller 原生独立规格/质量审核。
最终原生规格审核 FAIL5，质量仍等待规格通过。五项均经 Controller 对照真实生产契约确认：
Argos 标题输入/规范化、业务取证有效性、必需 SOP 修订审核但缺证明、Bamboo 汇总关闭
矛盾、Workspace 内结果根/父目录符号链接替换。仅派发五项最小修正与受影响回归，
报告 `/tmp/task3-native-spec-fail5-historical.md` 保留；新的修复回执与冻结材料独立命名。
业务回读为记录时的本地证明，
SOP revision-contract 或缺失历史来源保持未知，未证明新的远端权限或真实业务闭环。
Controller 原预算核验 `/tmp/paseo-owner-task3-final-budget.log` PASS，384/384，
两项原有薄接线豁免均与 HEAD 字节一致，无新增 overlay 或阈值修改。
两侧进度浏览器首轮在夹具的 SOP 草稿目录创建前失败，产品未改；
已补齐 controller fixture 的目录创建并只重跑失败的两侧进度用例。
历史日志 `/tmp/paseo-owner-browser-progress-r2.log` 与隔离证据保留，
主 daemon PID `90119` 及业务/Bot 配置未变；尚不能记为进度实测通过。
retry2 两侧展示与切换已通过，刷新后停在首页及合成 Bot 授权弹窗，脚本未重新
进入任务页，因此证据打开尚未执行。仅补齐重开步骤；两侧 cleanup 成功，36/34
个原文件 bytes/mtime 不变，主 PID/配置不变。下一次只跑受影响两侧进度用例，
等待修正源码冻结后执行，保留 `/tmp/paseo-owner-browser-progress-r2-retry2.log`、
对应 isolation/trace/cleanup，不将阶段通过记为整个用例通过。

## Task 4：验证与交付

当前 Task3：五项原生复审中四项已通过，剩余合法原准备材料来源遗漏已修复；
连同本地文件导航共仅修改三个源/测试路径。最新材料 RED2、缺失来源 RED1
及 GREEN29 保留，所属构建、类型、lint、格式、diff 和 384/384 预算通过。
冻结 `/tmp/task3-material-navigation-fix-sha256.log` 的 115 项经 Controller 核对一致，
Task1 source19 未变，Task2 source96 仍只有此前已接受的 11 项 Task3 组合变更。
原 FAIL5、FAIL1、浏览器 r3 FAIL 均保留，独立规格复审进行中，质量与最终门禁尚待执行。

后续材料/导航独立复审：导航 PASS、稳定材料来源契约 PASS，剩余一项 captured
buffer 与原 review/snapshot digest 的绑定遗漏已修复。只改四个服务端源/测试文件，
实际文件 captured M1/恢复 M0 边界 RED 后 GREEN；材料 20 项、读取器 3 项通过。
新冻结 `/tmp/task3-material-buffer-fix-sha256.log` 仍为 115 项，Controller 核对一致，
Task1 19 项、601 个受保护历史证据不变；原报告不覆盖。新独立单项规格复审已通过，
不重跑未变 UI/浏览器；最新回执 `/tmp/task3-material-buffer-fix-receipt.md`。

两侧最新实际业务进度浏览器：
`/tmp/paseo-owner-browser-progress-material-navigation-r4.log` PASS2（1.0 分钟）。
覆盖六阶段、完整/中断/旧任务、切换、刷新重开、跨 Workspace 文件实际打开、
同 Workspace 重开时关闭插件面板。两侧各 6 次按需 inspect，均未做资源网络校验。
36/34 个原文件 bytes/mtime 不变，临时 Project/Workspace/插件/daemon 清理成功，
主 PID `90119` 及配置不变；真实浏览器/daemon/RPC + 合成业务回执，非远端业务闭环。
对应 isolation、每侧 JSON、最终截图均位于 `/tmp/paseo-owner-browser-progress-*`。

最新独立规格 `/tmp/task3-material-buffer-spec-result.md` PASS，无 Critical/Important。
115 项冻结、Task1 19 项、601 个历史证据均独立核验一致。
Task3 全部源改动的独立质量、整仓门禁及跨任务最终集成审核尚待执行。

完整质量 `/tmp/task3-quality-result.md` FAIL4 已按实际生产契约逐项确认：
预审核仅缺 review 的合法输出被误拒；内部 review 缺 owning 六/八项文件覆盖；
Argos failed close 汇总未阻断最终成功；原终态 operation 哈希被忽略。
仅授权这四项与对应源/测试，纯审核路径/覆盖/阻断判据可以从 owning gates
提取复用，但保持执行决策不变。新回执 `/tmp/task3-quality-i1234-fix-receipt.md`；
补修后先独立规格、质量，再适配 Controller 合成回执并仅重跑受影响两侧业务进度。
Task1/Task2 和已接受材料、导航的审核不重开；旧证据均保留。

补修 DONE：九个产品路径，包含纯审核契约及 owning test；受影响 150 项回归通过，
所属 Server 构建/类型、lint、格式、diff、预算 384/384 通过。新冻结
`/tmp/task3-quality-i1234-sha256.log` 117 项，SHA256
`3617dd4603dbee079b264b554978b21886b68c72b1b8b2b96e67cb18ef98e34a`。
Task1 19 项不变；Task2 新增差异仅 Argos 审核 gate 的纯提取；635 个受保护证据
不变，83 个旧断言完整保留。后续按 I1-I4 独立规格、质量、受影响两侧浏览器、
整仓门禁、跨任务集成顺序继续，不将实施回执当独立验收通过。

独立规格 `/tmp/task3-quality-i1234-spec-result.md`：I1–I3 PASS；I4 剩余
`inputs` 的 `workItem/workItems/runInput` 原字节未绑定。生产者确实记录这三项，
已交 reader 与 owning 测试的最小补修，保留原 FAIL 与 117 项冻结；新证据使用
`/tmp/task3-quality-inputs-*`，已通过项不重新打开。Controller 仅同步合成验收夹具，
不修改产品；最新两侧完整回执预检通过，实际浏览器复验仍待完成。

- [x] 独立规格审查后进行质量审查，逐项处理实证问题。
- [x] `npm run build:server` → `npm run typecheck` → `npm run format` →
      `npm run lint` → `npm run format:check` → `git diff --check`。
- [x] 用仓库原评估器核对候选分支相对固定上游的 384 上限；不绕过规则或新增 overlay。
- [x] 在隔离环境执行实际 Task inspect 和同身份恢复，确认读取与凭证版本一致；
      真实外部凭证缺失或被拒绝时报告具体缺口，不能把 Mock 通过当作外部验收通过。
- [x] 真实浏览器打开独立 daemon 的插件任务页并完成 Project/插件/进程清理。
      `/tmp/paseo-owner-browser-app-preflight-clean-exit.log`：1 项通过。
      任务诊断及六阶段组合验收仍待完成。
      两侧任务诊断脚本已执行，首轮 Expo 搜索路径失败；设置工作区 NODE_PATH 后
      页面显示断言通过，请求计数因未解包 session 信封失败。仅 controller-owned
      脚本已适配，冻结后复验 `/tmp/paseo-owner-browser-auth-r123.log` PASS，2 项。
      队列 bytes/mtime 不变，Project/插件/daemon 清理通过，主 daemon PID `90119`
      和业务/Bot 配置一致；source46/source19 一致。失败证据保留，进度验收待 Task3。
      进度脚本已准备在 `packages/app/.tmp/owner-browser-progress.spec.ts`，
      尚未按最终投影契约绑定回执或执行；不能作为进度通过证据。
- [x] 更新 `docs/extension-development-standard.md` 的对应功能清单，记录新入口。
- [ ] 输出 `/Users/bytedance/paseo/task-auth-recovery-validation-20261206.md`，列出三项
      已采纳落地结果、明确拒绝的变体、第 4 项 TRAE 宿主接口要求和验证证据。
      不提交、合入、推送、发布或重启主 daemon。
