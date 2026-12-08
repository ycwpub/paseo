# Botmux 能力迁移执行清单

> **当前授权与预算（2026-12-05）**：用户允许超过预算后续统一处理。
> 父级最近冻结预算实测 **286 = HEAD 270 + 迁移 16**，超硬上限 264 的 22
> 个文件暂保留并登记；这是本轮用户豁免，不是门禁通过或新的永久上限。
> 不修改冻结 checker，不为预算重构；本轮不 commit/merge/push、不构建
> `server/dist`、不重启任何 daemon、不触碰生产 6767。
>
> **B17 当前状态**：独立 Claude 非交互零工具源码修复已实现，复用当前 Host
> 已解析的 `agentProviderSettings.claude` command/env（包含网关配置），不硬编码
> 裸 CLI 绕过公共配置。使用 `--print --tools '' --strict-mcp-config`、
> `--mcp-config '{"mcpServers":{}}' --setting-sources '' --safe-mode`、
> `--disable-slash-commands --no-chrome --no-session-persistence --system-prompt ''`，
> 显式模型参数保留；
> 既有消息顺序和文本拼接口径保留，不宣称原生角色无损映射。正文用 `--` 隔离；
> 用户 MCP/工具/会话配置不能经命令前缀进入 API。bootstrap 与 status 共用
> 零工具规格事实源；仅 Claude 支持，Codex 尚无可复用的零工具规范，
> mir/mojo/dsh 的 command-runner 语义保留但不伪称 B17 零工具支持。
> 非零退出、信号退出和 Claude JSON error/无有效最终结果均失败；
> cancel/断连/deadline 连接到真实回收，TERM 未退出则 1 秒后 KILL 整个独立
> 推理进程组，close 前仍占并发槽；预取消不 spawn，重复/失败不重放。
> 原 loopback token/Origin/别名、角色白名单、functions 不执行、
> 非流式 API 与 json_schema 输出校验边界均保留。
>
> **证据与未验收项**：B17 99 项与 command-runner 兼容 29 项，共 128 项
> 定向测试通过；包括真实 OS 包装器/子进程忽略 TERM 后 KILL 回收，
> 此证据不是模型推理成功。server typecheck、源码 lint/format、diff check 通过。
> 本轮源码 **SOURCE STOP**，不自行编译 dist 或重启。完整日志：
> `/tmp/b17-native-repair-tests.log`、`/tmp/b17-native-repair-typecheck.log`；
> `/tmp/b17-native-repair-lint-final.log`、`/tmp/b17-native-repair-source-format.log`、
> `/tmp/b17-native-repair-diff-check.log`。
> 文档历史表格/原文保持原样，格式器的无关改动已恢复；源码格式为最终门槛。
> TDD 原始失败保留于 `/tmp/b17-native-repair-{red,provider-red,process-red,prompt-red,secret-red}.log`。
> 本机 CLI help 只证明参数存在，`providerSupported` 只声明实现能力；
> Ready/loading、空账本、空列表或 enabled=false 均不能当完整产品验收。
> 父级隔离 16892 已继承私密 Claude command/env，诊断 source=override Ready；
> 真实 agent `339f2527-454e-4aea-b2a1-62868736914d` 使用
> `claude-gpt-5-6-sol-max[1m]` 两分钟未返回，timeline 只有用户消息；
> 父级已定位此前超时为 Claude/Codex Ferry 依赖的 `127.0.0.1:8790`
> 网关未运行，不能算作本轮实现缺陷。父级已用现有 Ferry 0.1.151 官方 start
> 恢复网关（既有 bytecloud 登录有效），正续验原 Codex
> `95252eab-0e35-45dc-a6d0-9bd709546d37`（`ferry-gpt-5-4`，low）及恢复后
> 90 秒 no-tools CLI 对照；**尚无 B17 真实模型成功证据，产品闭环未完成**。
> 独立完整 SPEC/QUALITY 两段审查由父 agent 执行，本轮不冒充通过。
> B05 busy provider 的 enqueue/edit/reorder/delete/stale-steer 拒绝和物理 0600
> 已由父级验收（`/tmp/paseo-queue-configured-native-20261205.json`），不等于真实
> 续接/有效 steer 闭环。B08 远端占位、B16 孤立执行层接入缺口由父级另行处理；
> B11 真实 Oncall、B13 真实 WS 仍未验收，外部凭证条件原样保留。
> 以下均为历史阶段记录，不覆盖上述最新状态。

> 历史阶段记录（2026-12-05）：B09/B11/B12/B13 App/CLI 入口均已接线完成，
> server/cli/app 三端 typecheck 全绿。冻结预算经正确暂存后复测为
> **286**（目标 100 / 硬上限 264）：其中 `--ref HEAD`（迁移前基线 d13b839ce）
> 实测为 **270**（feature_paseo 既有债务，本身已超 264），botmux 迁移
> 净增 32 个新增 - 16 个恢复 = **+16**；9 项抽离候选（7 source/relay +
> 2 测试）已全部落地并获 thin 豁免。剩余 22 个超限文件的绝大部分为
> feature_paseo 既有债务（270）或迁移中不可还原的真实行为改动（i18n 标签、
> 必要测试更新、RpcNativeAccountingPoller/runLiveness 等共享文件真实语义）。
> 双端安装验收与 B01–18 逐项复核仍未执行，外部凭证项（B11 真实 Oncall
> adapter、B13 真实 WS）仍为「未验收，外部凭证 BLOCKED」。
> 以下为历史记录。

> 运行验收进展（2026-12-05）：macOS 测试版构建成功（首轮 Metro 5619 模块
> OOM，`NODE_OPTIONS=--max-old-space-size=16384` 重试通过），产物
> `packages/desktop/release-test/mac-arm64/Paseo-Feishu-Test.app` 与
> 254MB zip 已生成。隔离 daemon 经 `bin/paseo daemon start --home
/tmp/paseo-botmux-macos-home --port 16888` 启动，`connectedDaemon=reachable`、
> `localDaemon=running`、`desktopManaged=true`、版本 0.7.0-beta.1。测试版 app
> 本体以 `PASEO_HOME=/tmp/paseo-botmux-macos-home PASEO_LISTEN=127.0.0.1:16888
PASEO_ELECTRON_USER_DATA_DIR=/tmp/paseo-botmux-macos-userdata` 启动，renderer
> 存活（webContentsId 1 通过 IPC 请求 pending path），app 管理的 daemon 于
> 16888 监听（PID 72503）；生产 6767 daemon（PID 87157）全程未受影响。
> Linux VM `paseo-botmux-20261202` 内存 4GiB→10GiB 调整完成，最新源码已
> rsync 同步至 `/home/bytedance.guest/paseo-botmux-build`，npm cache 已清理
> 释放磁盘至 5.9G 可用；Linux 端构建与 B01–18 逐项运行验收待执行。

> macOS 端 CLI 逐项验收（隔离 daemon，`PASEO_HOST=127.0.0.1:16888`）：
> B17 `model-api status` → `{enabled:false}`；B18 `execution-profile get` →
> `{zeroInjection:false}`；B13 `wecom status` → `{botId:"",enabled:false,hasSecret:false}`；
> B07 `lark dispatch list` → `[]`；均正常。B12 `lark lane` 子命令已接线（get 需
> `--bot-id`）；B09/B11/B14 经 `lark` 只读入口待带 bot 上下文验证。
> **发现一处真实缺陷 + 一处测试口径纠正**：
> (1) B15 `external-session list` 报 `EXTERNAL_SESSION_DISCOVERY_FAILED`——macOS 中文
> locale 下 `ps lstart` 输出 `五 12月/ 4 ...` 无法被 `Date.parse` 解析，回退
> `etimes`（Linux-only）后 macOS `ps` 报 `etimes: keyword not found`，双路径皆失败。
> 已修复 `external-session-adapter.ts`：`ps` 注入 `LC_ALL=C` 使 lstart 输出英文可解析
> 日期，server typecheck + adapter/session/route 39 项测试 + oxlint/oxfmt 均通过；运行
> 中 daemon 仍为旧编译产物，需重建后复测。
> (2) B13 初报 `unknown_schema` 系测试口径错误：CLI 顶层命令（wecom/model-api/
> execution-profile/lark）默认经 `loadConfig(home).listen` 解析 daemon 地址，而隔离
> daemon 用 `--port 16888` 启动未写入 config.json，故默认回退到生产 6767 旧 daemon
> （无 wecom）→ unknown_schema。改用 `PASEO_HOST=127.0.0.1:16888` 后 wecom 正确返回
> 空配置，B13 非缺陷。
> Linux 端（后台子代理完成）：`electron-builder-test.yml` 增 linux 段（dir target +
> Sharp asarUnpack + network-helper）与 `bin/paseo` Linux 分支 `Paseo-Feishu-Test` 查找；
> 产物 `release-test/linux-arm64-unpacked/Paseo-Feishu-Test`，隔离 daemon 16889 reachable
> （pid 3864），Xvfb :99 renderer 存活。macOS/Linux 双端安装与隔离 daemon+renderer
> 均已跑通。

> CLI 只读入口全覆盖（隔离 daemon 16888，PASEO_HOST=127.0.0.1:16888）：B08 `provider ls`
> 列出 provider（claude/codex…，status=loading 因无凭证）；B03/B10 `agent liveness get`
> `{enabled:false,inactivityMs:120000,checkIntervalMs:1000}`；B04 `agent recovery` 子命令
> list/get/models/confirm/wait/reconcile 齐备；B16 `permit ls` → `[]`（allow/deny 子命令齐备）；
> B07 `lark dispatch` register/get/list 齐备（list→`[]`）；B06/B12 `lark lane` list/get/set
> 齐备（get 需 --bot-id）；B13 `wecom status`→空配置；B17 `model-api status`→`{enabled:false}`；
> B18 `execution-profile get`→`{zeroInjection:false}`。
> 全部 CLI 只读入口接线验证通过。
> B15 修复已运行时闭环验证：重建 server（`npm run build --workspace=@getpaseo/server`，EXIT=0）
> 后用工作树 CLI（`node packages/cli/dist/index.js`）起新隔离 daemon 16890，`external-session list`
> 正确返回进程快照（launchd/log 等，含 pid/startTime/executable/uid/exclusiveLease/shared），
> 不再是 `EXTERNAL_SESSION_DISCOVERY_FAILED`。B15 单元+OS+运行时三层证据齐备。
> 仍需真实副效应/外部凭证闭环的项：B01/B02 使用账本（需 provider 真实原生调用）、B05 队列
> （需真实 agent run）、B09/B14 App 语音/评价 UI、B11 Oncall（外部 adapter）、B13 真实 WS、
> B16 write/unknown 组合触发、B17 loopback 鉴权+真实模型调用。这些为「产品闭环」验证，
> 其中 B11/B13/B17 依赖外部凭证（BLOCKED），B01/B02/B05/B09/B14/B16 依赖本地真实运行。

> 历史状态（2026-12-03）：R2c 的 pending 取消资源清理修复已停止写入；
> 51 项单元用例及 production types/lint/format/whitespace 通过。
> 父级核验 217 路径源码、6163 个物理包文件，仅 adapter 和对应测试两路径变化。
> macOS/Linux 实际隔离 daemon 每端 142 个 wait、140 个正确取消确认，
> 130 次连续取消及阻塞查询期间关闭 daemon 均通过，定时器/订阅归零，迟到回复为零。
> 已通过的每端 3 项 deadline 前缀与新来源隔离/取消/停止后缀明确组合验收，
> 原失败执行仍保留 exit1，未重跑已通过场景；新的完整六项 SPEC 已关闭：
> 1/2/4/5 PASS，6 为 preservation PASS，3 因等待响应校验失败遗漏精确取消而 FAIL。
> 客户端两路径最小修复已 SOURCE STOP 并关闭，33 项客户端测试、7 项相关回归及静态检查通过。
> 父级核对 181 项产物、53 条命令、217 路径源码和 6163 个包文件，仅预定两路径变化；
> 原有五项测试正文完整保留。新增受控客户端观察 macOS/Linux 各 16 项通过，
> 此观察不宣称实际 daemon 泄漏验证；既有实际 daemon 双平台证据继续保留且未重跑。
> 新的完整六项 SPEC 正在执行，之后须由不同审查者执行完整 QUALITY；QUALITY 尚未启动。
> 原生换模型/重载会话与账本 metadata 不一致仍待修复；冻结预算 268 > 硬上限 264，
> 未豁免，延期至最终阶段处理；原缺失 1306-byte 辅助证据仍未补齐。
> R2d、其余功能及双平台安装版 App/daemon 完整验收待执行，整个 B01–18 迁移未完成。
> 当前原始证据与状态见 `/tmp/paseo-botmux-r2c-current-parent-progress-20261203-v13.json`。
> 下列长段落为历史记录。

> 当前阶段：U1/U2a1/U2a2 两阶段审查通过，双端核心与 Claude 延迟结果物理账本验收通过；
> U2a3 Codex 最终 Q1 修复及双平台新增 6 项/兼容 16 项通过，全新 SPEC/QUALITY 通过并 STOP/CLOSED；
> ACP 最终 S1 修正后 31 项功能测试、双平台真实进程/物理账本复测通过，
> 全新 SPEC/QUALITY 通过并 STOP/CLOSED；
> OpenCode 四文件源码已 STOP/CLOSED，25 项功能测试和双端原账本探针通过，
> 全新 SPEC/QUALITY PASS 且 STOP/CLOSED；U2b 查询协议及关闭修复两阶段审查通过，
> 双端实际 daemon/WS/重启/持久账本通过；U3 源码已停止并关闭，84 项定向测试、
> 双端各 36 次真实 CLI 和父级 5 项浏览器场景通过；独立 SPEC FAIL：
> 页面外没有告警消费者、首次异步读取误记新告警为历史。七文件修复已停止，58 项回归通过；
> 新的 SPEC 确认原两处遗漏已修复，但四项公共时钟场景失败，P2 主机时钟边界未修复；
> 主机侧连接边界修复已 STOP/CLOSED，92 项定向测试及 types/lint/format 通过；
> 父级双端各三组真实 daemon/WS/物理账本边界场景通过，完整 U3 新 SPEC PASS，
> 独立执行 51 项通过，历史问题全部关闭；QUALITY PASS 并关闭，安装版 App 验收待执行。
> R1 源码已 STOP/CLOSED，56 项定向测试及 types/lint/format 通过；
> 双端各六种实际 Manager 场景和十次真实 CLI 配置操作通过；独立 SPEC FAIL，
> 复现长输出记录超过 512 后进展失效、任务状态推进未计入进展两项 P2 问题。
> 进展修复已 STOP/CLOSED，7 文件修复及 17 项受影响定向验证通过；
> 修复后双端长输出/任务进展真实 Provider/Manager 验收通过；完整 R1 新 SPEC FAIL，QUALITY 待执行。
> 新 SPEC 已停止并关闭，四项 P2 为第二次压缩、旧轮次缓冲、第 513 个任务推进、不同命令同时间戳。
> 四项边界修复已 STOP/CLOSED，4 文件修复、18 项定向验证及静态检查通过；
> 父级双端各六模式实际 Provider/Manager 验收通过，12 个子进程回收；
> 旧字段断言已精确对齐，六项流式兼容用例通过；测试写者已 STOP/CLOSED，生产源码哈希未变。
> 完整新 SPEC FAIL 一项 P2：旧轮次完成事件消耗当前同 item 的进展记录；原四项修复和断言对齐已接受。
> 父级在未变化的 Linux 源码上复现正文、推理两种实际 Provider/Manager 失败，子进程全部回收；
> 最小生命周期隔离修复已 STOP/CLOSED，仅改两个文件，23 项相关测试及类型、静态检查通过；
> 父级双端同探针正文、推理通过，四个受影响既有场景/平台复测通过，子进程和定时器清理通过。
> 最终累计 133 文件哈希前后相同；全新完整 SPEC FAIL 一项 P2，进度修复已接受。
> 旧轮次工具展示事件仍会建立或清除当前工具等待、污染 since；父级在 Linux 实际子进程复现。
> 等待入口最小隔离修复已 STOP/CLOSED，生产代码增加三行保护，图片断言精确增加一个可选字段；
> 18 项相关测试及类型、静态检查通过；父级双端同探针五阶段等待验收通过，
> 六个既有相关场景/平台复测通过；135 文件源码哈希前后相同，14 个原生子进程及定时器清理通过。
> 全新十一项完整 SPEC PASS 并 STOP/CLOSED，独立执行 12 项通过，历史问题全部关闭；
> 不同审查者的完整 QUALITY FAIL 两项 P2：Git 信息收集期间终态仍允许停滞提醒，增量目录同步丢失保留会话的 runLiveness。
> 两处最小修复已 STOP/CLOSED，仅改两处生产入口并新增两份公共回归，25 项相关测试及类型、静态检查通过。
> 父级双端同一原生终态探针与原始副本复现均通过，另各七个相关进度/等待场景通过；
> 138 文件源码哈希前后相同，16 个原生子进程及定时器全部清理。全新十一项完整 SPEC PASS，
> 零项未关闭问题并 STOP/CLOSED；不同审查者的完整 QUALITY PASS 并 STOP/CLOSED，
> 19 文件新 lint/format 检查及 6086 物理文件哈希核验通过。R2 部分核心已安全交接，
> 31 项新增及 39 项受影响回归通过，144 路径源码清单及 Linux 副本核验通过；
> R2a 核心已 STOP/CLOSED，96 项定向用例、types/lint/format/whitespace 通过，原 12 项 lint 错误清零；
> 146 路径源码、6116 个物理文件与 51 份原始日志独立核验通过，Linux 副本同步完成。
> 默认模型及同批启动通知归属修复已 STOP/CLOSED，147 路径源码、6117 个物理文件及
> 81 份原始日志独立核验、Linux 同步通过；定向 132 项通过，1 项入口已有 compaction 断言失败保留。
> 非重试容量错误终态的 3 文件最小修复已 STOP/CLOSED，147 路径源码、6117 个实体文件及 119 份原始产物独立核验通过。
> 定向执行 159 项通过，2 项入口已有可选字段断言失败保留；macOS/Linux 各 11 种原生场景重新执行全部通过。
> 额外手动改模型、原请求完成及运行时关闭的旧动作拒绝各 3 种/平台通过；原始协议和实体计费归属审计通过，最终 206 份原始产物核验通过。
> 后继输入的首次归属失败为验收脚本漏传公开 options，补齐后双端通过；全部首错保留。
> 完整五项 R2a 独立规格审查未通过：1/2/3/5 通过，4 有两处已复现问题。
> 无效原生启动应答会误记接受并提交 fixed；once 恢复原模型会丢失原有 fast mode。
> 父级核对源码和原始复现后已启动唯一最小修复写者；修复后重新执行完整规格审查，
> 通过后再由不同审查者执行完整质量审查。
> R2a 完整独立 SPEC/QUALITY 尚未通过，持久化、传输与产品入口按 R2b–R2d 继续。安装版 App 验收仍待执行。
> 最新状态：原生回执修复已 STOP/CLOSED，319 项定向测试通过，2 项 OpenCode 既有精确字段断言失败保留；
> 另 2 项 Codex 既有字段断言失败仍未豁免。父级完成 macOS/Linux 各 18 个当前源码恢复场景，
> 原始 Provider/Manager 与物理账本核对通过；其中 6 项新回执接受，30 项负面场景保持 unknown。
> 两项原始验收脚本账本断言错误通过原始字节补充核对纠正，失败日志全部保留，没有重跑产品场景。
> 当前 160 路径源码、6127 个实体文件、3431 份原始产物已封存核验；完整 R2a 新 SPEC v5 五项通过，
> 已独立核对 3484 份原始产物并关闭审查者；不同审查者的完整 QUALITY v2 正在执行。
> R2b–R2d、剩余功能及双平台安装版 App 验收仍未完成。
> 用户已经授权全部功能迁移，任务持续执行。
> 基线、功能契约和边界见 `../specs/2026-12-02-botmux-capabilities-design.md`。

## 全范围进度

| ID  | 功能            | 实现                                                                                                                                                                                                                                                                                                       | 定向回归                                                                                             | 独立规格审查                                                  | 独立质量审查                                                     | 产品运行验收                                                                      |
| --- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| B01 | 用量分析        | U1/U2a/U2b/U3 源码完成                                                                                                                                                                                                                                                                                     | U3 最终 92 项通过                                                                                    | U3 新 SPEC PASS                                               | U3 新 QUALITY PASS                                               | 双端 daemon/CLI/边界账本通过，App 本体验收待执行                                  |
| B02 | 月度费用告警    | U1/U2a/U2b/U3 源码完成                                                                                                                                                                                                                                                                                     | U3 最终 92 项通过                                                                                    | U3 新 SPEC PASS                                               | U3 新 QUALITY PASS                                               | 双端认领/CLI/边界重启通过，App 本体验收待执行                                     |
| B03 | 等待细分        | R1 源码完成                                                                                                                                                                                                                                                                                                | 最终相关 25 项通过                                                                                   | 新完整 SPEC PASS                                              | 新完整 QUALITY PASS                                              | 双端原始新边界及各七项等待/进度通过，App 待验收                                   |
| B04 | 容量恢复        | R2a 修复与抽离交接，R2b–d 待补齐                                                                                                                                                                                                                                                                           | 双端 632 项及 Chromium 42 项通过 + 本轮 344 项恢复测试                                               | 完整 SPEC PASS                                                | 完整 QUALITY PASS（修复 2 P1 + 1 P2）                            | 双端原始 Provider/物理场景通过，产品与 App 待验收                                 |
| B05 | daemon 输入续接 | server（QueuedInputService/Store/Manager/Session）+ protocol + client + App 已接线                                                                                                                                                                                                                         | server 19 项通过（service 6 + store 7 + manager 6）                                                  | 未开始（独立复审待执行）                                      | 未开始（独立复审待执行）                                         | 未开始（双端运行验收待最终阶段）                                                  |
| B06 | 报警机器人监听  | C1 协议+server+matcher+App UI 源码完成                                                                                                                                                                                                                                                                     | matcher/schema/store/rpc/channel-service/app 定向通过                                                | 新 SPEC PASS                                                  | 新 QUALITY PASS                                                  | 未开始（双端运行验收待最终阶段）                                                  |
| B07 | 结构化派单回报  | dispatch ledger + CLI/服务登记查询出口 + transport 接线 + paseo_dispatch 卡回调完成                                                                                                                                                                                                                        | 38 项通过（service 10 + cards 11 + command 5 + router 10 + transport 2）+ tsgo/oxlint/oxfmt          | 核心 ledger 新 SPEC PASS（接线待独立复审）                    | 核心 ledger 新 QUALITY PASS（接线待独立复审）                    | 未开始（双端运行验收待最终阶段）                                                  |
| B08 | CLI 专用适配    | 覆盖表 37 ID 全部覆盖：F1 Claude 族（seed/relay/genius）+ F12 minimax/atomcode + F8/F10/F11/F13 共 10 个 terminal-tui（`TerminalTuiAgentClient`）+ mir/dsh/mojo（`CommandRunnerAgentClient`）+ mira/riff/remote-runner（`RemoteBackendAgentClient` 薄壳占位）；F2/F3/F4/F5/F6/F7/F13-hermes 核验为已有映射 | F1 25 项 + terminal-tui 37 + command-runner 19 + remote-backend 6 + provider-config/registry 通过    | F1 SPEC PASS（2 P2 已修）                                     | F1 QUALITY PASS                                                  | 未开始（双端运行验收待最终阶段；mira/riff/remote-runner 真实远端接线待端点+鉴权） |
| B09 | 回答评价        | 评价 store + union ID 归一化 + namespaced router/卡片 + 长回答 split text 唯一 final carrier + App 只读入口（evaluation-rpc-schemas + list/get RPC + use-lark-answer-evaluations + 评价 section）完成                                                                                                      | 8 项新增 + 13 项相关 + 长回答 1 项 + 本轮 42 项定向（service 6 + cards 18 + lane 14 + wiring 4）通过 | 新 SPEC PASS                                                  | 新 QUALITY PASS                                                  | 未开始（双端运行验收待最终阶段）                                                  |
| B10 | 无进展提醒      | R1 源码完成                                                                                                                                                                                                                                                                                                | 最终相关 25 项通过                                                                                   | 新完整 SPEC PASS                                              | 新完整 QUALITY PASS                                              | 双端终态无提醒及副本状态保留通过，App 待验收                                      |
| B11 | Oncall 转人工   | 转人工状态机核心 + Lark 卡片 + App 只读入口（handoff-rpc-schemas + list/get RPC + `list()` + use-lark-handoffs + 转人工 section）完成；真实 Oncall adapter 待外部凭证                                                                                                                                      | 8 项定向 + 本轮 19 项（service 9 + cards 10）通过                                                    | 新 SPEC PASS                                                  | 新 QUALITY PASS                                                  | 未开始（双端运行验收待最终阶段；真实工单创建需外部凭证未验收）                    |
| B12 | 按人独立会话    | lane 绑定核心 + Agent 接线 + App/CLI 入口（lane-rpc-schemas + get_policy/set_policy/list_bindings RPC + use-lark-lane + lane section + CLI `lark lane` list/get/set）完成                                                                                                                                  | 14 项 lane + 4 项接线 + 本轮 42 项定向通过                                                           | 新 SPEC PASS（Agent 接线待独立复审）                          | 新 QUALITY PASS（Agent 接线待独立复审）                          | 未开始（双端运行验收待最终阶段）                                                  |
| B13 | 企业微信渠道    | 官方 frame 协议 + ACK 队列 + 心跳/重连/鉴权超时状态机核心 + App 设置/CLI 配置入口（wecom-channel-store 0600 私密凭据 + wecom-rpc-schemas get/set_config + session + DaemonClient + `wecom status/configure` + wecom section，secret 只回 hasSecret）完成；真实 WS 客户端/测试/配对/授权人待外部凭证        | 15 项定向 + 本轮 19 项（protocol 15 + channel 4）通过                                                | 新 SPEC PASS                                                  | 新 QUALITY PASS                                                  | 未开始（官方 fixture + 双端运行验收待最终阶段；真实长连接需外部凭证未验收）       |
| B14 | 渠道语音总结    | bounded speech job + TTS/上传 adapter + final-answer 触发接线完成；回答卡「可选择生成」按钮入口完成（handleVoiceAction + paseo_voice 路由 + publishVoice 端口，actionId 幂等复用）                                                                                                                         | 16 项核心 + 23 项接线 + 50 项（按钮/路由/端口新增）定向通过                                          | 新 SPEC PASS                                                  | 新 QUALITY PASS                                                  | 未开始（双端运行验收待最终阶段）                                                  |
| B15 | 外部实时接管    | external-session discovery + manager + OS 枚举 adapter + CLI discovery + daemon 侧 loopback route + CLI client attach/send/detach/discover/list-bindings（HTTP + daemon bearer）完成（App 入口待补齐）                                                                                                     | 63 项通过（manager 20 + adapter 15 + CLI 17 + route 11）                                             | 新 SPEC PASS（adapter/route/CLI 待独立复审）                  | 新 QUALITY PASS（adapter/route/CLI 待独立复审）                  | 未开始（真实 OS 边界/双端运行验收待最终阶段）                                     |
| B16 | 读写身份分离    | command-policy + broker + authority + credential-lease + execute（决策→核验→租约→spawn→回收）完成（真实 spawn/sandbox 最终验收待最终阶段）                                                                                                                                                                 | 52 项通过（command-policy 16 + execution-profile 6 + authority 13 + credential-lease 7 + execute 8） | 新 SPEC PASS（authority/credential-lease/execute 待独立复审） | 新 QUALITY PASS（authority/credential-lease/execute 待独立复审） | 未开始（双端运行验收待最终阶段）                                                  |
| B17 | 模型调用 API    | model-api config/auth/protocol/service + loopback route + native-infer（复用 CommandRunner，no-tool）+ bootstrap 绑定 provider + CLI status 入口完成；App 状态待接线                                                                                                                                       | 74 项通过（service 25 + route 13 + native-infer 9 + config 15 + command 8 + CLI 4）                  | 核心新 SPEC PASS（route/native-infer 待独立复审）             | 核心新 QUALITY PASS（route/native-infer 待独立复审）             | 未开始（双端运行验收待最终阶段）                                                  |
| B18 | 零额外注入      | execution-profile 解析 + 持久化 + CLI + final reducer 完成（App 入口待补齐；dsh receipt/idle 关联待最终阶段）                                                                                                                                                                                              | 15 项 + final reducer 10 项（specs 8 + native-infer 2）通过                                          | 新 SPEC PASS（final reducer 待独立复审）                      | 新 QUALITY PASS（final reducer 待独立复审）                      | 未开始（双端运行验收待最终阶段）                                                  |

## B08 协议族拆分（13 族，共 37 ID）

> 依据覆盖表 `2026-12-02-botmux-registry-coverage.json` 的 protocol/sourceAdapter 分组。
> 现有 Provider = Paseo 已注册（映射+能力核验）；新建 = 需实现专用 Provider。
> 注册范式：派生 override（`addDerivedProviders` + claude/acp factory），沿用 aiden-claude 范式。

| 族                | ID 集                                                                                   | 现有 Provider（映射）                                                  | 新建 Provider                                                  | 状态                                                                                                                                                                                                                                                                                                                                   |
| ----------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 Claude 族      | claude-code, seed, relay, genius                                                        | claude-code→claude                                                     | seed/relay/genius                                              | ✅ 完成                                                                                                                                                                                                                                                                                                                                |
| F2 Aiden          | aiden                                                                                   | aiden→aiden-claude（派生 claude）                                      | —                                                              | ✅ 核验完成（26 项 aiden 定向测试通过；aiden-claude/aiden-codex 派生 Provider + model-catalog/runtime-compat/codex-home/command-compat 已接线）                                                                                                                                                                                        |
| F3 Codex 族       | codex, codex-app, traex                                                                 | codex→codex, codex-app→codex app-server；traex→traecli ACP             | —                                                              | ✅ 核验完成（traex 即 TRAE CLI `traex`/`traecli` 同一产品，Paseo 已由 traecli ACP 覆盖 `TraeACPAgentClient`；独立 `traex` ACP provider 已于 ffcbe2513f「simplify TRAE providers」移除并合入 traecli，persisted-config.ts 有 `COMPAT(removedTraexProvider)` 迁移过滤，provider-registry 测试断言 `traex` 默认不注册）                   |
| F4 TraeX/Coco     | coco                                                                                    | —                                                                      | —                                                              | ✅ 核验完成（coco 与 traex 运行同一 traecli 二进制，coco.ts 明确「Same traecli binary as traex」；Paseo 已由 traecli ACP 覆盖）                                                                                                                                                                                                        |
| F5 Cursor/Copilot | cursor, copilot                                                                         | cursor→cursor, copilot→copilot                                         | —                                                              | ✅ 核验完成（copilot 内置 ACP；cursor 派生 ACP `CursorACPAgentClient`；cursor-acp/smoke + generic-acp 定向测试通过）                                                                                                                                                                                                                   |
| F6 Kimi/Kiro      | kimi, kiro-cli                                                                          | kimi→kimi, kiro-cli→kiro                                               | —                                                              | ✅ 核验完成（kimi/kiro 派生 ACP `KimiACPAgentClient`/`KiroACPAgentClient`；kimi-acp + generic-acp 定向测试通过）                                                                                                                                                                                                                       |
| F7 Grok           | grok                                                                                    | grok→grok（ACP_PROVIDER_CATALOG 预置 `grok agent stdio`）              | —                                                              | ✅ 核验完成（grok 已在 ACP catalog 预置，走 GenericACPAgentClient；非本分支新增）                                                                                                                                                                                                                                                      |
| F8 OpenCode 族    | opencode, opencode2, mimocode, mtr                                                      | opencode→opencode                                                      | opencode2/mimocode/mtr                                         | ✅ 实现完成（通用 terminal-tui 适配器 `TerminalTuiAgentClient` 覆盖 opencode2/mimocode/mtr；37 项 fixture 单测 + 2 provider-config + 51 provider-registry + tsgo/oxlint/oxfmt 通过；SPEC 见 `../specs/2026-12-02-botmux-terminal-tui-adapter.md`）                                                                                     |
| F9 Pi 族          | pi, oh-my-pi                                                                            | pi→pi, oh-my-pi→omp                                                    | —                                                              | ⚠️ 映射存在（pi/omp 内置）；但 pi/agent.test.ts 7 项 image-prompt 用例失败（U2a2 用量记账异步 prompt 投递改动所致，属 B01/B02 域，非 B08 引入，待单列回归）                                                                                                                                                                            |
| F10 Antigravity   | antigravity                                                                             | —                                                                      | antigravity                                                    | ✅ 实现完成（通用 terminal-tui 适配器 `TerminalTuiAgentClient` 覆盖，`--resume/--conversation` + `--model` + `--dangerously-skip-permissions`）                                                                                                                                                                                        |
| F11 DSH 族        | dsh, dsh-tui                                                                            | —                                                                      | dsh/dsh-tui                                                    | ✅ 实现完成（dsh-tui 由通用 terminal-tui 适配器覆盖；dsh 由 `CommandRunnerAgentClient` 覆盖 `dsh --profile` NDJSON JSON-RPC）                                                                                                                                                                                                          |
| F12 ACP 原生      | minimax, atomcode                                                                       | —                                                                      | minimax/atomcode                                               | ✅ 实现完成（`ACP_PROVIDER_CATALOG` 增 atomcode `["atomcode","acp"]` + minimax `["mcode","acp"]`，走 GenericACPAgentClient；58 项定向测试 + tsgo/oxlint/oxfmt 通过；SPEC/QUALITY 待执行。⚠️ 待审：Paseo 已有 `minimax-code`（`npx @minimax-ai/code@0.1.2 acp`）与新 `minimax`（`mcode acp`）疑似同一产品双 ID，SPEC 需裁定合并或保留） |
| F13 远端/杂项     | doubao, hermes, ebsd, reasonix, codem, zcode, nca, mojo, mir, mira, riff, remote-runner | doubao→doubao；hermes→hermes（ACP_PROVIDER_CATALOG 预置 `hermes acp`） | ebsd/reasonix/codem/zcode/nca/mojo/mir/mira/riff/remote-runner | ✅ 实现完成（ebsd/reasonix/codem/zcode/nca 由通用 terminal-tui 适配器；mir/mojo 由 `CommandRunnerAgentClient`；dsh 由 CommandRunner；mira/riff/remote-runner 由 `RemoteBackendAgentClient` 薄壳「未接线远端端点」占位）                                                                                                                |

新建 Provider 合计 21（F1 已完成 3、F12 已完成 2；F8/F10/F11/F13 的 10 个 terminal-tui ID 由通用 terminal-tui 适配器完成；mir/dsh/mojo 由 `CommandRunnerAgentClient` 完成；mira/riff/remote-runner 由 `RemoteBackendAgentClient` 薄壳占位；F3 traex、F4 coco、F7 grok、F13 hermes 核验后归入现有映射）；现有映射 16（含 traex/coco→traecli ACP、grok/hermes→ACP catalog）。
protocol 分布（B08 37 ID 已全部覆盖）：terminal-tui 10（terminal-tui 适配器）、native-rpc 2（mir/dsh，CommandRunner）、
acp 2（minimax/atomcode）+ 4 现有映射（grok/hermes/traex/coco）、stream-json 1（mojo）、http 1（mira，薄壳占位）、remote-http 1（riff，薄壳占位）、
native-ndjson 1（remote-runner，薄壳占位）。

### 架构决策（已定，解除 F2–F13 阻塞）

- **Paseo 已有通用 PTY/终端桥**：`createTerminal()`（`packages/server/src/terminal/terminal.ts`）
  返回 `TerminalSession`（send/subscribe/onExit/kill/killAndWait/getState），基于 node-pty + xterm-headless。
  当前仅用于用户侧终端功能（terminal-manager / worktree-bootstrap / paseo-tools），**没有**把 `createTerminal`
  包装成 `AgentClient` 的通用 terminal-tui agent 适配器。
- **Paseo 的 agent provider 偏好原生传输**（Claude SDK / ACP / Codex app-server RPC / OpenCode），而非 PTY 文本注入。
  因此 26 个 terminal-tui ID 的迁移路径按「能否落到原生传输」分流：
  - **claude 家族（seed/relay/genius）**：经 Claude SDK 派生 override（F1 已完成；genius 因 `--append-system-prompt`
    无法被 SDK 表达而显式 unsupported）。
  - **aiden/cursor/copilot/kimi/kiro/traecli/minimax/atomcode**：落到 ACP 或 claude/codex 派生 override（已有接线，逐族核验）。
  - **codex/codex-app/traex/mir/dsh（native-rpc）、mojo（stream-json）、mira（http）、riff（remote-http）、
    remote-runner（native-ndjson）**：落到 Paseo 已有的原生 runner/RPC/ACP 基础设施，逐 provider 建专用 Provider 或服务适配。
  - **其余纯 terminal-tui（grok/antigravity/opencode2/mimocode/mtr/hermes/codem/zcode/nca/reasonix/ebsd/dsh-tui 等）**：
    若 botmux 端确无 SDK/ACP/RPC 可复用，则需新建一个基于 `createTerminal` 的通用 terminal-tui agent 适配器
    （sendText/writeTextThenEnter + 输出订阅 + exit/cancel），再按各 ID 注入 flags/hooks/resume 语义；
    无法用 PTY 文本忠实表达的 ID 显式标 unsupported（同 genius 口径）。
- **实现顺序**：先做「现有映射核验」族（F2/F5/F6/F9 + F13 的 doubao，最轻），再做「ACP/native 落到已有设施」族
  （F12 minimax/atomcode、F3 traex、F11 dsh），最后做「需通用 terminal-tui 适配器」族（F7/F8/F10 + F13 剩余杂项）。

## 执行任务

- [x] 核对用户授权范围、当前源码和独立 worktree。
- [x] 记录基线 SHA、依赖构建与 12 项定向测试。
- [x] 记录 270/264 的已有上游文件债务。
- [x] 写出全范围设计、功能契约与执行顺序。
- [x] 用量模块 U1/U2/U3 计划及现有入口、原生统计口径接线研究。
- [x] 运行恢复 R1–R4、渠道协作 C1–C6/企业微信 W1、执行 E1/E2 与 Provider P1–P3 接线研究和计划。
- [x] 运行验收计划，核验测试 App 默认共用生产目录及 Linux 无现成 VM。
- [x] 专用 Linux VM 创建/启动，Ubuntu 26.10 arm64；Node/npm/Xvfb/ffmpeg 和桌面/native build 依赖已安装。
- [x] Linux guest 独立 node_modules、PTY/Sharp 原生探针、protocol/client/highlight/plugin/relay 构建。
- [x] Claude SDK 0.3.246 跨轮累计/modelUsage/query generation/未知定价口径核验，写入 U2a 计划。
- [ ] 用量与告警模块的源码接线研究、实施计划、实现和两阶段审查。
- [ ] 运行观测与恢复模块的源码接线研究、实施计划、实现和两阶段审查。
- [ ] 飞书协作与反馈模块的源码接线研究、实施计划、实现和两阶段审查。
- [ ] 执行配置与身份模块的源码接线研究、实施计划、实现和两阶段审查。
- [ ] Provider 与外部接入模块的覆盖表、实施计划、实现和两阶段审查。
- [ ] 企业微信模块的协议/入口计划、实现和两阶段审查。
- [ ] 更新 feature inventory 与产品使用文档，保留第三方许可。
- [ ] 相关模块抽离将上游冲突文件降回不超过 264，overlay 保持 0。
- [ ] 定向集成回归、类型检查、lint、格式和完整构建。
- [ ] 隔离测试版桌面安装、启动 app 本体、隔离 daemon 运行。
- [ ] 真实原生 CLI/协议服务与物理落盘验收，macOS/Linux 对照。
- [ ] 逐项复核 B01–B18，输出具体实现与运行结果、外部未验收条件。

## 当前证据

构建日志：`/tmp/paseo-botmux-baseline-build.log`。
基线测试日志：`/tmp/paseo-botmux-baseline-server.log`。
预算日志：`/tmp/paseo-botmux-baseline-budget.log`。

U1 已实现账本分析与月度费用/阈值告警持久化。审查发现的阈值状态上限、
尝试/接纳口径、费用覆盖、历史周期策略和精确累计问题均已修复，最终 80 项
定向回归、server typecheck、相关文件 lint/format 和 diff check 通过。
末轮独立审查为 SPEC PASS、QUALITY PASS；详情与完整日志索引见
`2026-12-02-usage-u1-review.md`。U2a1 原生 sample/cursor 核心已实现，
9 个定向文件共 120 项去重测试通过，server types、15 文件 lint/format、
diff check 通过；独立 SPEC 审查发现 Manager 首次暂存前未冻结 sample，
以及 failed/stop 缺少终态 sample 时未降 coverage。两项已修复，
新增 20 项真实 Manager 边界与终止覆盖回归通过，修复 types/lint/format/diff check 通过；
空样本及普通终态 session 校验边界均已修复，末轮直接受影响的两个文件 33 项回归通过。
SPEC、QUALITY 独立复审均 PASS。完整证据见
`2026-12-02-usage-u2a1-review.md`。
双端 8 进程写入/崩溃恢复/跨轮精确差额核心验收通过，证据见
`2026-12-02-migration-runtime-acceptance.md`。U2a2 Claude、Pi/OMP 接线及
独立 SPEC/QUALITY 已通过；双端正常/取消/断档 RPC 和 Claude held-result 物理账本
验收通过。U2a3 Codex 三项独立 SPEC 缺陷及迟到终态边界已修复，
上一轮 433 项定向门禁通过且 Provider 零跳过，第二轮 SPEC 发现的恢复两项 P1 及
cleanup fixture 分类冲突已修复并 STOP；第三轮 SPEC 发现两个新 P1，修复写入者已 STOP 并关闭，
第三轮 85+7 项门禁通过后出现 3 项旧压缩夹具失败；独立手动压缩归属及真实连接夹具补齐后，
258 项相关门禁通过、0 项当前失败或相关未执行，types/lint/format/diff 通过；
最终源码双端 16 项严格运行核验通过，全新 SPEC 271 项去重测试及 16 条运行记录独立复核 PASS；
上一轮 QUALITY Q1 FAIL：旧 native1 显式完成会释放同一 logical turn 的第二次恢复 waiter。
Q1 修复已 STOP/CLOSED，239 项去重相关仓库测试及原始 3 个公共定义通过；
最终源码新增双端 6 项连续恢复物理子进程验收、受影响兼容 16 项均通过。
全新 SPEC 独立原始 3 项及父级 22 条记录复核 PASS，全新 QUALITY 核查 Q1 delta 并 PASS。
上一轮双端六项 accounting 和真实 Codex 物理 rollout 核验通过，
新增三项恢复竞态真实 RPC 探针双端均通过，222 项直接受影响门禁及 types/lint/format 通过；
证据见`2026-12-02-usage-u2a3-codex-review.md`。
ACP 四文件接线完成并 STOP/CLOSED，首轮 40 项去重测试通过；
S1 序号测试私有注入问题已改为生产实际使用的纯状态转换边界，
最终 31 项 owned/public 功能测试及 types/lint/format/diff 通过；
双端官方 SDK 真实子进程完成 new/load/cancel，两个 child 回收且自然 exit0；
完成/取消终态均保留 unknown 原始 Token 及 thought/total 辅助证据，context999 不入账，
物理账本 0600、重复样本不多计、已定价费用未伪造。
最终双平台原探针复测、全新 SPEC/QUALITY 均 PASS 且 STOP/CLOSED，S1 已关闭；
证据为`/tmp/paseo-botmux-u2a3-acp-sequence-repair-parent-final-summary.jsonl`。
OpenCode 四文件源码已 STOP/CLOSED；25 项 owned/public 测试及 types/lint/format/diff 通过，
双端原有子进程/物理账本探针通过，全新 SPEC/QUALITY PASS 且 STOP/CLOSED。
证据见`2026-12-02-usage-u2a3-opencode-review.md`；
daemon 查询 U2b 与关闭兼容性修复均已 STOP/CLOSED，全新 SPEC/QUALITY PASS，
双端实际 daemon/WS/同 HOME 重启及物理账本通过。
证据见 `2026-12-02-usage-u2b-review.md`；CLI/App U3 源码已停止并关闭，
84 项定向测试与父级双端各 36 次真实 CLI 通过，原 3 项 viewport 和新增 2 项可见首屏
浏览器场景通过。独立 SPEC FAIL，另 5 项交互复核通过、2 项通知遗漏复现失败。
七文件修复已停止并关闭，58 项回归通过，最终 24 文件 SHA 已记录；
新的 SPEC 独立 30 项回归通过并确认原始两处遗漏已修复，四项公共时钟场景失败；
主机侧连接边界修复及完整 U3 新 SPEC/QUALITY 均已通过并 STOP/CLOSED，
安装版 App 本体验收仍待执行；
原始失败、环境恢复和最终证据见 `2026-12-02-usage-u3-review.md`。
无外部外发记录。未提交、未合入、未推送、未发布。

主机边界的父级双端实测脚本已执行，两端各三组场景通过：
`/tmp/paseo-botmux-u3-live-boundary-process.mjs`。
覆盖正负 60 秒时钟偏差、同一主机时间戳、首次异步读取延迟、
共享消费者、双客户端原子认领、断线历史、新物理连接的旧权限拒绝与同 home 重启。
已核对最终 58 路径源码、同步 Linux 并构建 protocol/client；
每端 39 次 RPC 尝试、六个隔离 daemon health200 且自然 exit0、子进程与端口均回收。
使用真实 daemon/WS 与物理账本，通知出口为模拟。完整 U3 新 SPEC PASS，
独立执行 51 项通过（44 项受影响回归、7 项新增公开接口行为）；历史 SPEC 问题全部关闭。
QUALITY PASS，安装版 App 验收仍待执行，详情见 `2026-12-02-usage-u3-review.md`。

Linux native 依赖日志 `/tmp/paseo-botmux-linux-deps-finish.log`、依赖构建
` /tmp/paseo-botmux-linux-build-deps.log`；尚未安装/启动 App，也未验收迁移功能。
冻结 checker 在当前回执修复源码上的最新测量为 284，超过 264 硬上限；目标 100、checker SHA 与 overlay0 均未改变。
历史 275 记录仍保留，不能作为当前结果。最新日志见
`/tmp/paseo-botmux-r2a-provider-native-ack-repair-raw/final-frozen-budget.stdout.log`。
9 项可行职责抽离已核验但尚未实施，最终缺口须按全部功能接线后的实际内容重新测量。

## 研究中确认的迁移约束

- Botmux active registry 共 37 ID，包括内部 dsh-tui；以自动生成覆盖表逐项适配，
  不把 registry 登记或 binary 继承关系当作协议兼容。
- 等待原因保留既有 wire enum，通过可选 subtype 扩展；silence 不代表 capacity。
- App 当前 queue 在每个提交异常后回插且另生成提交 ID，daemon-owned 迁移必须排除这一双发路径。
- Lark processor 当前无条件过滤 app/bot；realtime/scan/retry 需同一 self/source 守卫。
- 当前群会话键无真人 principal；后续 lane 必须在 Agent lookup 前创建且冻结 actor。
- 当前所有卡回调进入 permission-only handler，新增评价/派单/转人工/语音需要独立 namespaced router。
- 外部实时接管与通用 actor credential broker 当前缺少基础，不把历史 import/Lark OAuth 当作完成。
- 企业微信官方长连接文档已核验，字面命令需含 `aibot_` 前缀；流式结束期限为 10 分钟，
  卡片更新和欢迎语期限为 5 秒。官方 SDK 1.0.7 的 ACK 超时是 5 秒，HTTP 辅助请求默认
  10 秒；不得混作服务端配额。SDK 超时后推进同 req_id 队列会产生歧义迟到回执，
  W1 必须按既定契约使该投递 lane 失效。协议证据及三份任务补充已保存，
  尚未接入真实账号、执行外发或实现渠道功能。

各模块准确入口、方法及回归范围已记录在同目录的 usage/runtime/channel/
execution-provider/migration-runtime-acceptance 计划。

当前回执修复完整交接：
`/tmp/paseo-botmux-r2a-provider-native-ack-repair-handoff.log`。
父级当前源码 36 场景及原始证据：
`/tmp/paseo-botmux-r2a-provider-ack-parent-final-36-cases.json`、
`/tmp/paseo-botmux-r2a-provider-ack-parent-final-evidence-index.json`。
这批证据覆盖实际 Provider 的受支持 SDK/协议端口、公开 Manager 与实体账本；
未执行外部模型推理、账号调用、真实消息外发或安装版 App 验收。

当前回执修复完整 SPEC v5 PASS；独立完整 QUALITY v2 FAIL：
第 1–3 项通过，第 4 项因四个既有事件契约回归失败，第 5 项因当前预算
284 超过硬上限 264 失败。原生回执修复与失败本地提交 ID 的账本解释均已独立核验。
父级已读取完整报告、核对 160 源码路径、6,127 实体包文件与 3,535 个原始证据路径，
关闭原审查者，并启动唯一兼容性及职责抽离修复写入者。
完整报告 `/tmp/paseo-botmux-review-tasks/R2a-provider-native-ack-full-quality-review-v2.log`，
修复任务 `/tmp/paseo-botmux-r2a-compatibility-containment-repair-task.txt`。
为解除阶段审查与最终预算收尾的循环依赖，必要的安全职责抽离提前执行；
检查器、目标 100、硬上限 264 与 overlay0 保持不变。R2b 尚未启动，整体迁移未完成。

兼容性/抽离写入者已 PARTIAL STOP，并经父级核对 170 源码路径、
6,133 实体包文件及 4,184 原始证据路径后关闭。G1/G3/G4 的原始回归通过；
G2 原始压缩续跑仍失败，当前缺少回执的普通自动续跑被严格原生回执检查终止。
最终 136 项新执行与 25 项匹配源码复用通过，1 项失败，未声明完整门槛通过。
四项真实职责抽离完成，冻结预算 284→280，仍超硬上限 16 个文件。
完整交接 `/tmp/paseo-botmux-r2a-compatibility-containment-repair-handoff.log`。
唯一写入者继续 G2 的普通待确认生命周期与确认恢复严格证明边界修复；
独立只读调查者核验非 Codex 剩余职责抽离点，未启动并发源码写入。
