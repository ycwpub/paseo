# Botmux 迁移运行验收

与全范围设计配套。所有功能实现后才填写通过；测试 harness 存在或编译成功都不是运行证据。

## 平台环境

- macOS 已有 `codex`、`claude` 与 Paseo CLI，可做真实原生进程验收。
- Lima CLI 可用，但 `limactl list --json` 在 2026-12-02 显示无 VM。
  Linux 验收需要创建专用可回收环境；不复用历史废弃 VM，不将 macOS 结果算作 Linux 通过。
- 已创建并启动 `paseo-botmux-20261202`：2 CPU、4 GiB 内存、25 GiB 磁盘，
  Ubuntu 26.10 arm64 / Linux 7.3.0-9-generic，当前根分区剩余约 21 GiB。
  只挂载本次 worktree，未启用 containerd。创建与启动日志：
  `/tmp/paseo-botmux-linux-create.log`、`/tmp/paseo-botmux-linux-start.log`。
  Node 24.19/npm 11.16、Xvfb、ffmpeg 与 Electron/native build 依赖可由系统仓库安装，
  安装已完成，Node v24.19.0、npm11.16.0、Xvfb、ffmpeg8.1.2 已通过 guest 命令核验；
  日志 `/tmp/paseo-botmux-linux-install.log`。
- 独立 worktree 的测试版产物为 `packages/desktop/release-test/mac-arm64/Paseo-Feishu-Test.app`。
  现有测试 App 默认复用生产 PASEO_HOME，运行必须显式覆盖独立 home、端口和 userData。
  6767 daemon 不可停止或重启。

## 构建与安装顺序

1. 各模块两阶段审查及定向回归通过，更新功能 inventory。
2. 冻结预算 checker <=264，overlay 为 0；核对所有 18 项入口与能力声明。
3. 按仓库脚本执行类型检查、lint、format check 与 server/CLI/App/Desktop 构建，
   保留完整 stdout/stderr，失败先读取未过滤日志的第一个错误。
4. `npm run build:test --workspace=@getpaseo/desktop` 生成 macOS 测试版，安装到独立
   可见路径；启动真实 `.app` 本体并确认 renderer 存活，重启它管理的隔离 daemon。
5. Linux 环境安装测试包并启动真实 Electron renderer（无桌面时使用 Xvfb）和隔离
   daemon。记录安装位置、可执行版本、PID、端口、健康状态与停止/重启结果。
6. 使用原生 CLI + loopback 真实 HTTP/WS 流量及物理文件证据完成下表。

## 必须覆盖的证据

| 范围        | macOS 与 Linux 的相同验收语义                                                                                                     |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------- |
| B01/B02     | CLI 写预算、原生调用生成 usage、App 查询筛选与告警、重启后不重计；查看账本文件权限与告警 ID；真实子进程并发认领及认领后崩溃不重发 |
| B03/B04/B10 | 真实 native/reliable protocol fixture 容量信号、等待原因切换、一次提醒、恢复按钮绑定轮次、旧按钮拒绝                              |
| B05         | 入队后重启 worker、编辑/排序/删除/steer、delivering 未确认进入 unknown 且不重放，查看持久队列                                     |
| B06/B12     | 官方消息协议 fixture human/bot/app/self/duplicate 与多人 lane，验证 Agent/queue/output 归属                                       |
| B07/B09     | 派单接纳/完成分离、精准来源回复、持久收据与评价 revision、重启和重复回调                                                          |
| B11/B14     | 确认前无提单/发音频；本地协议服务验证完整请求，TTS/编码/临时文件清理与 unknown 投递边界                                           |
| B08/B18     | active registry 每种适配原生或协议服务输入/输出/resume/cancel；零注入观察真实启动配置及最终输出                                   |
| B15         | 可见存活外部进程、观察/受控输入/detach、退出状态、严格启动隔离组合拒绝，原 CLI 存活                                               |
| B16         | read/write/unknown+machine/actor/deny 组合，冻结身份、规则变更重核、无授权 pending、无 Agent 凭据暴露                             |
| B17         | loopback 鉴权、别名、非流式响应、schema 校验、deadline/cancel/幂等、原生零工具进程真实回收                                        |
| B13         | 官方 WebSocket fixture 鉴权、替换/重连、配对、私聊/群@、重复、终态回复时限、App/CLI 配置                                          |

官方协议 fixture 是本地真实网络服务，必须与真实平台外部账号验收分列。
未授权真实 IM 消息、邮件、Oncall 或公开发布；不得通过真实外发完成验收。
模型调用本身是迁移运行验收的一部分，但调用范围限于最小无副作用内容与隔离 workspace。

企业微信协议依据为[官方长连接文档](https://developer.work.weixin.qq.com/document/path/101463)
（2026-10-10 更新）与官方 SDK `@wecom/aibot-node-sdk` 1.0.7
（commit `ea48edf7c99be0609fe9740050f4942f897a5d95`，归档 SHA512 已核验）。
流式结束期限 10 分钟、卡片更新/欢迎语发送期限 5 秒，每会话回复与主动消息合计
30 条/分钟和 1000 条/小时。SDK ACK 5 秒、辅助 HTTP 10 秒与本地鉴权期限须分列；
同 req_id 超时后不得推进并误接迟到 ACK。单聊语音回调提供已转写 `voice.content`，
被动媒体语音有正式字段；主动媒体文档内部口径不一致，smart-bot 撤回没有验证依据。
不得将其他应用撤回 API 或 CodeBuddy 自身的 6 分钟流式策略当作 smart-bot 契约。
完整原文、SDK/source-map 证据与差异记录位于
`/tmp/paseo-botmux-wecom-official/protocol-evidence.md`。这些是实施约束核验，尚无 W1
渠道实现、账号连接、消息外发或产品通过结论。

## 收尾

保存逐项运行证据、截图、矩阵、安装包和日志路径。专用环境与测试进程可在验收后回收，
保留可恢复产物。不提交、合入、推送或发布；这些动作等待用户明确授权。

## 当前运行状态

Linux VM 环境已启动，仅说明验收基础可用；尚无迁移代码的 Linux 构建或功能运行通过。
macOS 测试版 App 尚未构建、安装或启动；6767 daemon 未操作。

Linux 独立依赖目录为 `/home/bytedance.guest/paseo-botmux-build`，源目录仅作挂载输入，
不共享 macOS node_modules；安装日志 `/tmp/paseo-botmux-linux-deps.log`。依赖安装完成
前不得标记 native 可用，最终构建前还需从 worktree 同步最新源码。
安装先在 prepare 因副本没有 Git metadata 失败；已只在 guest 副本初始化独立 Git
metadata 并补执行 prepare，没有重装依赖。`node-pty` 真实子进程与 sharp 加载成功，
Electron binary 的 Node runtime 可执行。日志
`/tmp/paseo-botmux-linux-deps-finish.log`；protocol/client/highlight/plugin/relay Linux
依赖构建成功，日志 `/tmp/paseo-botmux-linux-build-deps.log`，根分区余约 15 GiB。
这些结果未覆盖 Electron renderer、迁移后的 server/CLI/App 或功能运行。

Linux 网络 helper 已在 guest 用仓库脚本编译，实际文件经 `file` 确认是 ARM
aarch64 PIE ELF；日志 `/tmp/paseo-botmux-linux-network-helper.log`。最终同步源码后
仍需再次构建并打包。Linux test config 没有生产 config 的 linux extraResources，
最终测试包应通过单独测试配置显式携带 helper 和 CLI launcher；不用生产身份覆盖测试身份。
测试配置还需覆盖 Sharp libvips 的 asarUnpack，最终以打包后加载为证据。

隔离配置生成器已准备并实际生成成功：
`/tmp/paseo-botmux-test-package-config.mjs`、
`/tmp/paseo-botmux-electron-builder-test.yml`，
完整输出 `/tmp/paseo-botmux-test-package-config.log` 已读取。
它沿用测试 appId/productName，追加生产配置中已经核验的 Linux helper/CLI resources、
Sharp libvips 解包和开发产物排除，去掉 publish；未修改仓库生产配置。
最终 guest 同步后在 guest root 重新运行该生成器，先构建 native helper，再从
`packages/desktop` 使用生成配置执行 `electron-builder --linux --arm64 --publish never`。
本次仅完成配置准备，安装包、解包后 Sharp 加载和 renderer 仍待最终验收。
guest 同名生成器也已运行成功，日志
`/tmp/paseo-botmux-linux-test-package-config.log` 已读取。
仓库 `desktop/e2e/packaged-app-smoke.js` 已提供真实 renderer/preload/桌面启动
daemon/CLI terminal 验收及清理；Linux 可执行文件查找固定为 `Paseo`，
而测试配置为 `Paseo-Feishu-Test`。最终仅在隔离测试安装目录创建指向实际测试
binary 的本地 `Paseo` symlink，可复用这个外部观察 harness；仍需记录真实
binary、测试 appId 与 PID，不能覆盖生产安装。macOS harness 会查找实际 bundle
可执行文件，不需要该 alias。cold CLI smoke 使用显式临时 home/随机端口，
桌面 smoke 使用独立 PASEO_HOME/listen/userData，均不会访问 6767。

父级完整构建 runner `/tmp/paseo-botmux-build-isolated-desktop.mjs`
已明确把仓库原有 `packaged-app-smoke.js --app <实际测试包>` 作为打包后的必过步骤。
测试包命名先完成本地 Linux alias，再执行原始 smoke；打包 hook 阶段的延后
不会免除 smoke。此步骤同时隔离 OS HOME/XDG，并保留完整 smoke 日志与失败产物。
只有真实 renderer/preload、cold CLI daemon、桌面管理 daemon、CLI terminal 全部通过，
runner 才可写 `packagedSmokePassed=true`。该脚本仍未执行，没有新增运行通过结论；
最终安装后的保留 App 启动与功能逐项验收仍独立进行。

Linux 原生 CLI 已安装至 `/home/bytedance.guest/paseo-botmux-native/node_modules/.bin`，
与本机版本一致：`codex-cli 0.169.0`、`Claude Code 2.1.260`。实际两个可执行文件
均输出对应版本，完整安装输出见 `/tmp/paseo-botmux-linux-native-install.log`
（host 和 guest 同名）。这只证明二进制可用，尚未证明鉴权或原生模型调用成功。

原生 stdio 握手已在两端实际运行：独立临时 `CODEX_HOME`、空凭据和独立工作目录，
`initialize` 返回 macos/linux，`model/list` 返回一条原生模型，两个子进程均已回收、
exit0。完整 stdout/stderr 已读取。脚本 `/tmp/paseo-botmux-native-handshake.py`，
结果及完整协议日志在 `/tmp/paseo-botmux-{macos,linux}-native-handshake/`，
host 汇总日志为同名前缀 `.log`。Linux 原生 CLI 警告不在 `/tmp` 创建 helper aliases，
此次探针没有调用工具，不能据此宣称 native 工具可用或模型推理成功。
本机已有 Codex 凭据配置，guest 未登录；本探针两端均主动使用空凭据，不验证认证。

Claude 用量原生探针使用真实 2.1.260 二进制和本地 Anthropic SSE 服务，
没有外部推理或真实凭据。Linux 在仅 loopback 的独立 network namespace 中成功完成
同进程 PID18371、同 session 的两次串行输入，每轮一个 title helper 加一个主循环请求，
共 4 次 POST。`modelUsage` 包含 helper 并跨轮累计，`usage` 为每轮主循环统计；
两轮 `costBasis` 均为 list。原生进程 exit0、组成员为空，服务端口与线程关闭，
临时原生状态删除、原始日志 0600。helper 请求 JSON schema 的输出未验证，
不能据此宣称原生 schema 功能通过。

该探针最多尝试三次，已用完后停止。macOS 在最终 Linux 修正前的 MCP 配置
`{}` 校验失败，没有产生请求，故 macOS 此项仍未通过；实际有效配置是
`{"mcpServers":{}}`。原始 harness 的单请求假设也被实测推翻，
其失败记录保留，独立事后核验按四个实际请求判定 Linux 的用量观察通过。
证据 `/tmp/botmux-native-usage-20261202.rFQlse/verified-accounting.json`、
`guest-attempt-3/native-results.json` 和 `preflight-errors.txt`。
此项是 Provider 接线所需原生行为证据，尚非 Paseo 产品用量验收；
完整产品双端阶段需使用正确配置和已迁移的 Provider。

隔离启动参数已从 `desktop/src/main.ts` 核验：
`PASEO_HOME`、`PASEO_LISTEN`（test build 可用 `PASEO_TEST_LISTEN`）和
`PASEO_ELECTRON_USER_DATA_DIR`。macOS 安装路径使用本任务独立目录，直接启动其
Contents/MacOS 可执行文件以继承这些参数；Linux 使用相同语义与 Xvfb。
所有参数先设置再启动 App；独立 PID/端口健康证据缺失时不能宣称隔离完成。

U1 告警认领的独立核心运行证据（不代表 B01/B02 产品入口验收）：

| 平台        | 实际进程       | 同一 alert 的并发认领 | 认领后子进程退出      | 新 Ledger 重认领 | 私有文件/目录 |
| ----------- | -------------- | --------------------- | --------------------- | ---------------- | ------------- |
| macOS       | 8 个 OS 子进程 | 恰好 1 次成功         | exit 76，持久 unknown | 拒绝             | 0600 / 0700   |
| Linux ARM64 | 8 个 OS 子进程 | 恰好 1 次成功         | exit 76，持久 unknown | 拒绝             | 0600 / 0700   |

此表已基于精确累计修复后的源码重新实测。两端均实际写入 100 笔 0.29，
重开账本合计 29 并触发 29%告警；单笔 0.29 改为 71.29 后合计 100 并触发 100%告警，
全部 100 笔改为 0 后重开合计为 0。物理告警状态仍为 unknown，不重复呈现。
最后一次 probe 还直接断言物理 `actualCostUsdExact.coefficient` 为字符串 `"0"`，
确认归零的证据不只是数值投影。两端更新后的完整日志均已读取，exit0。

脚本 `/tmp/paseo-botmux-budget-process-probe.mjs` 直接加载当前 InvocationLedger，
记录真实物理 JSON 路径和 alert ID；日志 `/tmp/paseo-botmux-macos-budget-process.log`
与 `/tmp/paseo-botmux-linux-budget-process.log`。没有发送外部通知。

冻结预算的工作树完整测量：`node /tmp/paseo-botmux-dirty-budget.mjs` 使用一次性私有
Git metadata/index 将全部当前文件交给未修改的 checker `--cached`，不创建 commit，
不修改真实分支或 index。2026-12-02 U2a1 及规格修复后的完整工作树仍为 270/100，
超过硬上限 264；完整日志 `/tmp/paseo-botmux-u2a1-dirty-budget.log`。
最终必须再次测量实际最终内容。

U2a1 原生统计核心已在两端直接加载冻结后的 InvocationLedger，使用显式 sample fixture
和真实 OS 子进程验证；没有原生推理或外部通知，不代表 Provider、CLI/App 产品入口通过。

| 平台        | 并发写入       | 崩溃/重新打开           | 两轮费用与累计                    | 较晚输入基线    | 未知恢复前缀              | 私有文件/目录 |
| ----------- | -------------- | ----------------------- | --------------------------------- | --------------- | ------------------------- | ------------- |
| macOS       | 8 个 OS 子进程 | exit 76，重复样本不重计 | 0.08 + 0.02 = 0.1，一个 100% 告警 | 150→160 只计 10 | 100→120 只计 20，前缀未知 | 0600 / 0700   |
| Linux ARM64 | 8 个 OS 子进程 | exit 76，重复样本不重计 | 0.08 + 0.02 = 0.1，一个 100% 告警 | 150→160 只计 10 | 100→120 只计 20，前缀未知 | 0600 / 0700   |

两端均断言物理 JSON 的精确系数为 `10^323`，持久 cursor 数量为 3；
账本精确金额契约的指数为 `-324`。脚本 `/tmp/paseo-botmux-native-accounting-process.mjs`；
完整日志 `/tmp/paseo-botmux-macos-native-accounting.log` 与
`/tmp/paseo-botmux-linux-native-accounting.log` 已读取，两个命令均 exit 0，
日志保留物理文件路径和各自告警 ID。

ACP 官方 SDK subprocess fixture 已在两端真实运行，供后续 U2a3 接线验收使用：
`/tmp/paseo-botmux-acp-fixture.mjs` 和
`/tmp/paseo-botmux-acp-fixture-handshake.mjs`。两端均实际启动两个 Node 子进程，
执行 initialize/new/prompt/exit/load/prompt/cancel/exit，所有子进程 exit0。
context used 固定 999，USD 累计费用为 0→0.1→ 恢复 0.1→0.2；
终态 input tokens 为 10→20，取消返回仍保留 cachedWrite=4。
官方 ClientSideConnection/AgentSideConnection 真实 NDJSON 解析通过，
原生状态文件 0600，目录 0700。完整日志
`/tmp/paseo-botmux-acp-fixture-handshake.log`、
`/tmp/paseo-botmux-linux-acp-fixture-handshake.log` 已读取。
这是本地协议 fixture 准备，尚未使用 Paseo ACPAgentSession/账本验收，
没有原生模型推理或平台外发；不能据此将 U2a3 或产品入口标为完成。

下一层 Paseo `ACPAgentClient` subprocess 预检也已在双端实际执行：
`/tmp/paseo-botmux-acp-provider-process.mjs` 的 transport 模式直接创建会话、
完成首轮、关闭子进程，再按真实 persistence handle 恢复并取消第二轮。
macOS PID1020/1095，Linux PID18814/18823，两端 terminal 为
`turn_completed`/`turn_canceled`，全部子进程已回收；fixture 状态/audit 为 0600、
目录 0700。完整日志 `/tmp/paseo-botmux-acp-provider-transport.log`、
`/tmp/paseo-botmux-linux-acp-provider-transport.log` 已读取，两端 exit0。
当前 terminal 均没有 accountingSample，准确反映 U2a3 接线尚未实施。
此项只完成现有 Provider 传输预检；后续 accounting 模式和物理账本断言
仍需在迁移后执行，未将 transport 成功计为用量或产品验收。

U2a2 Pi/OMP Provider 原生 RPC 传输与物理账本已在双端实际执行：
`/tmp/paseo-botmux-rpc-usage-fixture.mjs` 是依据当前 RPC frame 的本地 subprocess
协议服务，`/tmp/paseo-botmux-rpc-provider-process.mjs` 通过真实
PiRpcAgentClient/OmpAgentClient 创建、完成、关闭、恢复、再次完成。
每个 Provider 两个子进程，未使用 in-process runtime mock。

| 平台        | Pi 子进程 PID | OMP 子进程 PID | 跨进程恢复后两轮 input 贡献 | 未定价费用估算            | 重复终态 | 私有账本 |
| ----------- | ------------- | -------------- | --------------------------- | ------------------------- | -------- | -------- |
| macOS       | 88054/88103   | 88152/88202    | 25/25，基线 100             | 0.1/0.1，不进入已定价金额 | 不重计   | 0600     |
| Linux ARM64 | 18883/18892   | 18900/18908    | 25/25，基线 100             | 0.1/0.1，不进入已定价金额 | 不重计   | 0600     |

两端还断言每轮 output10/cache-read5/cache-write2，原生 context99999 不计费用量；
每次 prompt 前同进程已读取本轮 baseline，全部子进程已回收。
重开 InvocationLedger 及直接读取物理 JSON 均含两条记录和 cursor。
日志 `/tmp/paseo-botmux-rpc-provider-process-final.log`、
`/tmp/paseo-botmux-linux-rpc-provider-process-final.log` 已读取，exit0。
初次 harness 未发 streaming 文本事件，修正后又发现 prompt 前可有 subagent 配置 RPC，
已将断言改为同进程同轮 baseline 严格先于 prompt；前两次失败日志保留。
这证明本地 RPC 协议、Provider 接线和账本核心，不代表原生模型推理、
CLI/App 产品入口或 U2a2 审查已经通过。

U2a3 Codex Provider 传输预检已使用实际 `CodexAppServerAgentClient` 在双端运行，
脚本 `/tmp/paseo-botmux-codex-usage-fixture.mjs` 与
`/tmp/paseo-botmux-codex-provider-process.mjs` 的 transport 模式。
每端真实启动两个独立 app-server 协议子进程，同会话两轮、关闭、恢复后再两轮，
共四个 `turn_completed`；macOS PID79458/79511，Linux PID18972/18982，
全部回收。日志 `/tmp/paseo-botmux-codex-provider-transport.log` 与
`/tmp/paseo-botmux-linux-codex-provider-transport.log` 已读取，两端 exit0。
原生 total/last 故意不同，重复快照已在 fixture 中准备；
当前四个终态均无 accountingSample，不代表统计接线或产品入口完成。
accounting 模式仍待 U2a3 接线后核验，包括未知恢复前缀、确定差额和物理账本。

U2a2 规格修复后的实际取消竞态在双端通过：
`/tmp/paseo-botmux-rpc-cancel-race-process.mjs` 先观察 native baseline 请求，
再取消；fixture 收到 abort 后立即返回 baseline，120ms 后才确认 abort。
macOS Pi PID59227、OMP59293；Linux Pi19136、OMP19144，
各 Provider 的 actual prompt 请求数均 0，全部子进程已回收。
物理 audit 分别位于本次独立临时目录，完整日志
`/tmp/paseo-botmux-rpc-cancel-race-process.log` 和
`/tmp/paseo-botmux-linux-rpc-cancel-race-process.log` 已读取，exit0。
没有原生模型推理或外发，SPEC 复审/QUALITY 仍须独立通过。

修复后的正常 RPC 送达与物理账本也在双端再次通过：每 Provider 两个进程，
input 仍 25/25、unknown 估算 0.1/0.1、重复 sample 不重计、私有账本 0600，
全部进程已回收。macOS Pi85909/86008、OMP86315/86370；
Linux Pi19187/19195、OMP19203/19211。
完整日志 `/tmp/paseo-botmux-rpc-provider-process-spec-repaired.log`、
`/tmp/paseo-botmux-linux-rpc-provider-process-spec-repaired.log` 已读取，exit0。

U2a3 OpenCode HTTP/SSE 传输预检在双端通过。脚本
`/tmp/paseo-botmux-opencode-usage-fixture.mjs` 与
`/tmp/paseo-botmux-opencode-provider-process.mjs` transport 模式由实际
OpenCodeAgentClient/ServerManager 启动两个真实服务子进程，完成调用、关闭、
恢复及再次调用。macOS PID51679/51750、Linux19082/19090，全部回收；
实际服务为 loopback HTTP 和 SSE，使用正式 SDK parser。
日志 `/tmp/paseo-botmux-opencode-provider-transport.log`、
`/tmp/paseo-botmux-linux-opencode-provider-transport.log` 已读取，两端 exit0。
fixture 准备 step 原生 ID、parentID、cache.write、重复快照及 message 统计，
当前两个 terminal 均无 accountingSample。尚未统计接线或产品验收；
accounting 模式必须在 U2a3 完成后断言物理账本和去重。

U2a2 第二轮断档修复的实际 RPC 子进程及物理账本双端通过：
`/tmp/paseo-botmux-rpc-gap-process.mjs` 每 Provider 完成 A100→150，
C 消耗到 180 后取消且没有 sample，B 的 native baseline 响应明确失败。
仅把三个终态交给真实 InvocationLedger，不依赖轮内 sample 已被消费。

| 平台        | Pi gap-final/gap-poll PID | OMP gap-final/gap-poll PID | 仅 final200                  | 轮内 190→final200                        |
| ----------- | ------------------------- | -------------------------- | ---------------------------- | ---------------------------------------- |
| macOS       | 70540/70596               | 72142/72251                | input/estimate 缺失，unknown | input10/unknown 估算 0.1，unknown prefix |
| Linux ARM64 | 19265/19274               | 19282/19290                | input/estimate 缺失，unknown | input10/unknown 估算 0.1，unknown prefix |

每场景三个物理记录、账本 0600、重复 terminal sample 不重计；所有八个子进程已回收。
完整日志 `/tmp/paseo-botmux-rpc-gap-process-corrected.log`、
`/tmp/paseo-botmux-linux-rpc-gap-process.log` 已读取，两端 exit0。
初次父级 fixture 的 1800ms 终态早于真实 3000ms 轮询，没有 190 观测，
所以 expected10 断言失败；失败日志 `/tmp/paseo-botmux-rpc-gap-process.log` 保留。
修正 fixture 为收到实际 postprompt 统计请求并回 190 后才结束，audit 断言确认 190 实际观察；
未改产品轮询间隔或归一化器来适配测试。此项仍是本地协议验收，
没有原生模型推理、产品 App/CLI 验收或独立审查替代。

原生 Codex0.169.0 已另行在双端实际运行，区别于前述 app-server 协议子进程 fixture。
`/tmp/paseo-botmux-codex-native-responses-probe.mjs` 使用独立 CODEX_HOME 和
loopback HTTP Responses SSE 服务，实际启动安装的`codex exec --json`。
每端真实收到一次`POST /v1/responses`，原生 CLI 正常完成并 exit0，
没有请求客户端业务工具。macOS 启动 PID49034，Linux 启动 PID19324，均确认退出。
原生输出和物理 rollout 的`token_usage_record`一致：
input10/output4/cache-read3/cache-write0/reasoning1/total14，
usage/turn_token_usage/thread_token_usage 三个载体各自保留且不相加；
task_complete 的 turn_id 与 token 记录一致，最终文本为 Local native Codex answer。
未知自定义模型 metadata 产生非终止提示，原生继续使用 fallback metadata；
没有将该 context 上限或原生价格猜测当账本事实。

完整日志 `/tmp/paseo-botmux-codex-native-responses-{macos,linux}.log`、
物理验证 `/tmp/paseo-botmux-codex-native-artifact-{macos,linux}.log` 已读取，exit0。
两端 CODEX_HOME 均 0700；原生自身 rollout 权限为 macOS0644/Linux0664，
父级测试输出 0600，没有把原生文件权限误报为 Paseo 账本 0600。
这证明真实已安装 CLI、本地 HTTP 协议及原生落盘，不是远端真实模型推理，
也未经过本次 Paseo Codex 统计接线或 CLI/App 产品入口；后续仍需那层验收。

真实原生 Codex 经实际 Paseo Provider 的传输预检也已在双端通过：
`/tmp/paseo-botmux-codex-native-provider.mjs` 使用已安装 0.169.0 二进制，
经 `CodexAppServerAgentClient` 完成两轮、关闭、恢复原生 thread 后再一轮。
每端 loopback Responses SSE 服务实际收到三次 POST，三个终态均为
`turn_completed`，两次会话均正常关闭。每端 `CODEX_HOME` 独立且为 0700，
config 与父级证据文件为 0600。完整日志
`/tmp/paseo-botmux-codex-native-provider-transport-macos.log` 和
`/tmp/paseo-botmux-codex-native-provider-transport-linux.log` 已读取，exit0。
当前三轮都没有 accountingSample，说明只验收了实际原生传输与恢复；
统计模式仍须接线和两阶段审查后执行。没有远端模型推理或 App/CLI 产品入口验收。
相同原生 thread 的物理 rollout 另行核验三条 token record：
本轮 input 为 10/10/10，会话累计为 10/20/30，reasoning 每轮 1，
累计 total 为 14/28/42；三条 final 的 turn ID 分别与 token 记录一致。
验证脚本 `/tmp/paseo-botmux-codex-native-provider-artifacts.py`，
完整日志 `/tmp/paseo-botmux-codex-native-provider-artifacts-{macos,linux}.log`
已读取，exit0。原生 rollout 自身仍为 macOS0644/Linux0664，不能当 Paseo 账本权限。

## Codex 修复前 accounting 验收

Codex 修复前 accounting 模式在双端通过：真实 Provider 协议子进程各 4 轮，
terminal-only 账本 input/output 为 25、25、5、25，恢复首轮未知前缀；
真实 Codex0.169.0 经 Provider 两轮后关闭恢复第三轮，未把旧累计 30 计入恢复调用。
两端物理账本 0600、重复 sample 去重及 reasoning/total 辅助证据保留均通过。
原生 rollout 实际每轮 input10/10/10、thread 累计 10/20/30、total 累计 14/28/42。
完整日志与路径见`2026-12-02-usage-u2a3-codex-review.md`。
独立 SPEC 另外发现迟到启动归属、retired ID 饱和及 auxiliary-only 终态三项问题，
随后已修复；上述修复前探针不覆盖这三项，不作为最终验收。

父级补充了真实 Manager+Provider+子进程的 terminal-only 探针
`/tmp/paseo-botmux-codex-manager-terminal-process.mjs`，
分别检查普通 Token 与 auxiliary-only 终态在正常 afterStart 后的物理持久化。
另加`/tmp/paseo-botmux-codex-adversarial-process.mjs`，
检查失败 A 的迟到启动与 9000 快照不能认领 B 的 100→105，
以及完成 129 轮后重放首轮 ID 不能误计 8871。
两项新模式只改父级 fixture 的可选分支，默认 Token/auxiliary 行为保留。
修复写入者停止后，六项探针已在 macOS/Linux 各执行成功，完整 JSON 结果已读取。
正常、恢复、afterStart 辅助终态、迟到启动和 129 轮重放均通过；
物理 Paseo 账本 0600、重复去重及子进程回收通过，原生 rollout 另行验证 10/20/30 累计。
完整矩阵和原始日志见`2026-12-02-usage-u2a3-codex-review.md`。
随后第二轮 SPEC 为 FAIL，发现旧恢复迟到失败/压缩完成影响新轮次的两项 P1；
以上六探针未覆盖该新边界，不作为最终 Codex 验收。QUALITY 尚待执行。
新增真实 RPC 子进程三模式 late-rejection/late-success/late-compaction 已语法核验并上传 Linux，
脚本`/tmp/paseo-botmux-codex-recovery-process.mjs`，
Linux wrapper`/tmp/paseo-botmux-linux-codex-recovery.sh`。
第二轮修复 STOP 后已在两端实际运行三模式，六条记录全部通过：
B 一次 completed、差额 5 且 unknown，nativeStarts3/3/2，physical0600、重复安全、child 回收。
汇总`/tmp/paseo-botmux-u2a3-codex-recovery-summary.jsonl`，
Mac 原始`/tmp/paseo-botmux-u2a3-codex-recovery-macos-{late-rejection,late-success,late-compaction}.log`，
Linux 原始`/tmp/paseo-botmux-u2a3-codex-recovery-linux.log`。
这是实际 Provider 加本地 RPC 子进程，不是远端推理或 Manager 取消/reload 验证。
新全 SPEC 为 FAIL，成功中断无终态及显式陌生压缩 ID 四个行为场景失败，第三轮修复中。
真实 Manager 取消/reload/actual resume 探针双端 exit0，A canceled10unknown/B completed5unknown，
两个 child 回收、同 thread 不同 invocationId/scopeId、physical0600；
日志`/tmp/paseo-botmux-u2a3-codex-recovery-macos-manager-3.log`及
`/tmp/paseo-botmux-u2a3-codex-recovery-linux-manager.log`。
该探针先输出成功但仍存活超过 30 秒，基线与当前 native transport.dispose 未清 pending timer，
已交第三轮先复现再最小修复。新边界探针未运行，QUALITY 待新 SPEC PASS。
这不构成 CLI/App 产品完成。

第三轮独立补充脚本`/tmp/paseo-botmux-codex-recovery-edges-{process,fixture}.mjs`
已完成语法检查并上传 guest，四模式尚未运行：
successful ACK 无终态、迟到陌生压缩 notification/item、B 等待自己的压缩完成。
Linux wrapper`/tmp/paseo-botmux-linux-codex-recovery-edges.sh`
将执行四模式及 12 秒内自然退出的 Manager 取消/reload 检查。
只在唯一修复写入者 STOP 后运行；准备成功不计为功能通过。

## Claude held-result 顺序验收

在最后 H1/H2 followup source 停止后，父级执行实际 ClaudeAgentClient 加本地 SDK
queryFactory/InvocationLedger，macOS 与 Linux 均验证 normal 及 held-completed。
held 顺序为 A completed/S started/S completed 先到，A 结果 cumulative20/queue0 后到，
随后 B 首次 root stream 携带已核验 SDK user_message_uuid，再接 S 结果 cumulative40。
这不是 native Claude CLI、真实模型或最终产品入口验收。

| 平台        | 场景                   | A/B input | A/B output | A/B Provider list 估算 | 终态/重复/物理权限        |
| ----------- | ---------------------- | --------- | ---------- | ---------------------- | ------------------------- |
| macOS ARM64 | normal、held-completed | 20/20     | 10/10      | 0.2/0.2                | 两终态、旧/重复拒绝、0600 |
| Linux ARM64 | normal、held-completed | 20/20     | 10/10      | 0.2/0.2                | 两终态、旧/重复拒绝、0600 |

两轮只消费终态 sample；重复 sample、物理 JSON 与重新打开的账本均两条记录。
实际文件 Mac 位于独立系统临时 home 的 usage/invocations.json；
Linux normal 为`/tmp/paseo-claude-queued-XLZP3c/usage/invocations.json`，
held 为`/tmp/paseo-claude-queued-gY4Yia/usage/invocations.json`。
完整日志`/tmp/paseo-botmux-claude-held-final-{macos,linux}.log`，均 exit0，已读取。
不能替代 fresh SPEC/QUALITY 及后续 CLI/App/daemon 产品入口验收。
同 thread 跨进程累计连续不证明当前调用可从协议取得可信 baseline；
首个恢复样本不得默认为零，后续统计模式将核验未误计整个旧前缀。

Claude 排队 steer 归属修复后的实际 Provider 加物理账本双端通过。
`/tmp/paseo-botmux-claude-queued-accounting.mjs` 使用本地 SDK queryFactory 契约，
foreground A 接纳 steer S 后完成，autonomous B 的合法 S 结果正确终结并发布 B 的 sample；
晚到 A UUID 与重复 S result 均拒绝。仅将终态 sample 交给 InvocationLedger，
两端 physical JSON 及重新打开的 snapshot 均为两条记录，
input20/20、output10/10、list Provider 费用估算 0.2/0.2，权限 0600，
每条 sample 重复消费不重计。完整日志
`/tmp/paseo-botmux-claude-queued-accounting-{macos,linux}.log` 已读取，exit0。
这是实际 Provider 和账本验证，没有原生 Claude CLI 子进程、
远端模型推理或产品入口验收；fresh SPEC 与 QUALITY 仍需独立通过。

## Codex 手动压缩及恢复最终源码复测

手动压缩归属修复写入者 STOP/CLOSED 后，父级重新执行双端四类恢复竞态、
实际 Manager 取消/reload、手动连续/被取代及实际原生两次压缩。
16 条记录严格核验通过，汇总
`/tmp/paseo-botmux-u2a3-codex-compaction-compatibility-summary.jsonl`。
两端 Provider 源码哈希相同，均为
`a5cb78eba23fcfc780ac7c0b0e0bf212ae34b76598cb24eb7f350a5e1adda195`。
原始日志同前缀`macos-{accepted-interrupt,unknown-notification,unknown-item,unknown-waiter,manager,manual-consecutive,manual-displaced,native}.log`
及`linux-{edges,manual}.log`。

四类边界 nativeStarts 为 1/3/3/4，B 拥有的 token 差额 5 保留，
旧显式 ID 不能污染 B 或结束 B 等待。实际 Manager A canceled10、B completed5，
两轮 invocation/scope 不同；进程自然 exit0，Mac2690ms/Linux2484ms，
没有强制退出或降低产品 RPC timeout。手动连续完成 2，被新轮取代完成 0，
两个模式均 A10/B5、Bunknown、物理账本重读及重复安全通过，child 已回收。

实际 Codex0.169.0 使用本地 Responses SSE，每端正常一轮后连续两次公共/compact；
每次物理 compacted 对应唯一 completed timeline，accountingSamples 均 0。
Mac 隔离原生 home 为
`/var/folders/j0/3svhxlh94ybcby749y5h0ykm0000gn/T/paseo-codex-manual-native-zJNe48`，
Linux 为`/tmp/paseo-codex-manual-native-6vcyUX`。
native rollout 实际权限 Mac0644/Linux0664，home0700；Paseo-owned 账本 0600 另行核验。
该证据覆盖真实原生 CLI、协议和落盘，未覆盖远端模型或 CLI/App/daemon 产品入口。
全新 SPEC 271 项去重测试及 16 条记录独立复核 PASS，QUALITY 审查中，
最终预算及其他功能仍待完成。

## Linux 桌面环境预检

在专用 VM 的 guest 构建目录核验 Electron41.2.0、electron-builder26.8.1、
Playwright1.58.2 及 Xvfb。发现缺少 D-Bus 会话工具，已安装 dbus-daemon/dbus-x11。
真实 Electron 版本进程首次启动被 Chromium 沙箱文件权限拦截；
按实际错误修复 guest 内该文件为 root:root、4755 后，
`xvfb-run -a dbus-run-session -- node_modules/electron/dist/electron --version`
自然 exit0 并输出 v41.2.0，没有使用关闭沙箱参数。
Linux 网络 helper 从当前 guest 源码编译成功，755。
原始日志`/tmp/paseo-botmux-linux-desktop-preflight.log`，
修复验证`/tmp/paseo-botmux-linux-desktop-preflight-fixed.log`。
仅是桌面依赖预检，尚未打包、安装或启动测试 App 本体。

父级保留运行的双端启动探针已准备：
`/tmp/paseo-botmux-retained-desktop.mjs`，本机及 Linux 语法检查通过，
尚未对 App 运行。接受源码根目录、实际安装 App 和全新证据目录，
独立 OS HOME/XDG、Paseo home、Electron userData 及 daemon/CDP 端口，
使用实际 renderer/preload、desktop-managed 状态、健康 HTTP、bundled CLI、
CDP 进程列表和截图记录，成功后保留 App 及 daemon。
已核对 Playwright1.58.2 的 connectOverCDP 关闭只断开 transport，
不会终止远端 Electron。该脚本的准备和语法检查不算产品通过。

## Codex 连续恢复 Q1 最终源码复测

上一轮 QUALITY 发现同一 logical turn 的旧 native1 完成仍可放行 native2 恢复。
修复写入者 STOP/CLOSED 后，最终 Provider SHA256
`07a1afd89919738e7cbe69d564c4dc3b7c96cd4cd4f8f3933fc01989b86da125`；
父级在两端以真实 JSONRPC child 执行 notification/item/control 模式。

| 证据                   | macOS ARM64                                                   | Linux ARM64              |
| ---------------------- | ------------------------------------------------------------- | ------------------------ |
| 第二次真正完成前       | starts2、completedCompactions1                                | 同左                     |
| 真正完成后             | starts3、completedCompactions2、一个逻辑终态                  | 同左                     |
| 终态重复写入的物理账本 | input15/output6/cacheRead4/cacheWrite3、unknown、auxiliary777 | 同左                     |
| 文件与子进程           | ledger/native/audit0600、home0700、单 child 回收              | 同左                     |
| 三场景自然退出         | 517–615ms、exit0、无超时                                      | 480–566ms、exit0、无超时 |

严格汇总 `/tmp/paseo-botmux-u2a3-codex-consecutive-recovery-parent-summary.jsonl`，
原始日志同前缀 `macos.log` 与 `linux.log`。修复改变共享判断，因此另重跑受影响 16 项双端兼容，
严格汇总 `/tmp/paseo-botmux-u2a3-codex-consecutive-recovery-compatibility-summary.jsonl`。
实际 Codex 每端两次手动压缩仍为 native 记录 2、timeline[1,1]、accounting[0,0]；
Manager 取消/reload 自然退出 macOS2560ms/Linux2576ms。
这些证据未覆盖远端模型或 App 产品入口。全新 SPEC 独立 3 项与 22 条父级记录复核 PASS，
全新 QUALITY 复核 Q1 delta 及匹配证据亦 PASS，两者已 STOP/CLOSED。

后续 ACP/OpenCode 验收统一使用
`/tmp/paseo-botmux-run-provider-accounting-{macos,linux}.sh <provider> <fresh-prefix>`，
保存完整日志，再用
`node /tmp/paseo-botmux-provider-accounting-summary.mjs <provider> <fresh-prefix>`严格核验。
原有消费/辅助字段/物理账本断言未改，额外要求整进程 45 秒内自然 exit0 且两个原生 child 回收。
两个 runner 和 parser 语法通过；ACP 已在唯一写入者 STOP/CLOSED 后执行并通过，
OpenCode 尚未执行，须等其源码写入者 STOP 后使用。

## ACP 最终源码双平台物理账本核验

ACP Provider SHA256 为
`37ecefe8b8a908730ff29ec64e823d9ada7591a38f4a5698386298ac3daa7ffa`，
helper SHA256 为`2d16eaaa3381f746905ddc255495a5c11f136951aef7eccdf502acc8f3cf1d9c`。
父级先独立匹配四文件 hash 与 diff 检查，再在两端运行上述 accounting runner，
严格 parser 输出`/tmp/paseo-botmux-u2a3-acp-sequence-repair-parent-final-summary.jsonl`的两条 PASS。
完整原始日志同前缀`-macos.log`与`-linux.log`。

| 核验对象           | macOS ARM64                                                          | Linux ARM64           |
| ------------------ | -------------------------------------------------------------------- | --------------------- |
| 原生会话           | new、load、cancel，两个不同子进程                                    | 同左                  |
| 终态               | turn_completed、turn_canceled                                        | 同左                  |
| unknown 原始 Token | input10/20、output4/8、read3/6、write2/4                             | 同左                  |
| 非叠加辅助证据     | thought1/2、total20/40 物理持久化                                    | 同左                  |
| 费用与上下文       | context999 排除，已定价费用不存在，unknownCoverage 为 true           | 同左                  |
| 去重与进程         | 同一样本重复记录不多计，文件 0600，两个 child 回收，整进程自然 exit0 | 同左                  |
| 整进程自然退出     | 939ms、exit0、无超时                                                 | 1256ms、exit0、无超时 |

macOS 账本路径为
`/var/folders/j0/3svhxlh94ybcby749y5h0ykm0000gn/T/paseo-acp-provider-4jvwu9/ledger/usage/invocations.json`；
Linux 账本位于 Lima guest 的
`/tmp/paseo-acp-provider-vkZETD/ledger/usage/invocations.json`。
这是实际 Paseo Provider 加本地官方 SDK 协议服务验收，
不是原生模型推理、App 产品入口或整个 B01/B02 完成。
首轮 SPEC 的 S1 P2 私有 sequence 注入已修正为生产实际使用的纯转换边界，
最终 31 项功能测试通过后重跑原双平台探针并通过；
全新 SPEC/QUALITY 均 PASS 且 STOP/CLOSED，独立复核了相同 hash 及 31 项/双平台证据。
这些审查未重复运行测试或原生探针，不额外计入场景数。OpenCode 唯一写入者已启动。

### OpenCode 原生服务环境预检

两端已在本任务隔离安装目录安装 `opencode-ai@1.14.46`，与 SDK 版本一致。
macOS 入口为 `/tmp/paseo-botmux-native-opencode-macos/node_modules/.bin/opencode`；
Linux 入口为 `/home/bytedance.guest/paseo-botmux-native-opencode/node_modules/.bin/opencode`。
安装与版本原始日志为 `/tmp/paseo-botmux-opencode-native-install-{macos,linux}.log`，
macOS 版本单独保存在 `/tmp/paseo-botmux-opencode-native-version-macos.log`。

`/tmp/paseo-botmux-opencode-native-service-preflight.py` 在各自独立 HOME、XDG
目录和工作目录实际启动原生 `serve`，验证 `/global/health` 返回版本 1.14.46、
会话创建和读取使用同一原生 sessionID、新会话消息列表为空。两端完成后均收到
SIGTERM、退出码 -15，父级 wait 已回收，端口关闭，隔离 home 权限为 0700。
原始结果为 `/tmp/paseo-botmux-opencode-native-service-{macos,linux}.log`。
这仅证明真实二进制与原生服务协议可用，没有运行模型推理、Paseo Provider、
费用采集或 App 产品入口。

同一脚本的 `--usage` 模式随后在两端实际运行原生 CLI，并由 loopback
OpenAI-compatible SSE 服务返回明确 input10/output5/total15。原生完成 step
保留上述 Token、reasoning0/cache0，step.messageID 与实际 assistant.id 一致；
按原生 messageID 再读取的持久化 step 与响应逐字段相同。测试配置明确指定
input2/output4 费率，原生 cost 为 0.00004；这只是配置估算，不能由计算值推定
币种或实际账单。两端实际模型协议各收到两次请求，最终主循环只有一个 step，
不能把主循环统计当作完整 HTTP 调用覆盖。

日志为 `/tmp/paseo-botmux-opencode-native-step-{macos,linux}.log`，原生消息文件路径
在日志的 `nativeMessageFile`。两端 child 均已 wait 回收、端口关闭、home0700。
这证明已安装原生 CLI、本地模型协议和原生持久化，没有远端模型推理、
Paseo Provider/账本接线或 App 产品入口验收。

### OpenCode 最终源码父级账本验收

OpenCode 四文件源码已 STOP/CLOSED，25 项 owned/public 测试和静态门禁通过。
父级匹配最终源码及原探针 hash 后，两端原 accounting runner 自然 exit0；
严格 parser 结果为`/tmp/paseo-botmux-u2a3-opencode-parent-final-summary.jsonl`两条 PASS。
每轮 input10/output5/read3/write4，辅助 reasoning2/显式 total42 保留，
estimate0.1 为 unknown pricing 且无已定价费用，unknownCoverage 明确。
物理账本 0600、同一样本两次不多计、两个子进程回收，整进程自然退出为
macOS840ms/Linux1419ms。

双端探针恢复时此前历史消息仍存在，但没有读取根 message 列表；
运行结论为恢复未重计前轮。实际历史读取及 live 重叠回放另由公开 Provider 测试覆盖。
全新独立 SPEC/QUALITY 已 PASS 且 STOP/CLOSED，最后四文件 hash 重新匹配且 diff 通过。
完整 hash、原始日志、账本路径及审查范围见`2026-12-02-usage-u2a3-opencode-review.md`。
尚未验收 U2b 查询、CLI/App 产品入口或完整 B01/B02。

### U2b 实际 daemon 查询与关闭

U2b 与关闭修复已 STOP/CLOSED，全新 SPEC/QUALITY PASS。
父级 `/tmp/paseo-botmux-usage-daemon-child.mjs` 已在两端实际运行 bootstrap daemon，
采用独立 HOME/XDG/paseoHome、空 agentClients 和零 Agent 调用，
通过 IPC、真实 WS、双客户端及同 HOME 重启验收。
每端 26 次尝试中 24 个成功关联响应、2 个断言拒绝的完成请求；
拒绝的原始错误 payload 未保存在 transcript 中。
macOS v3 和 Linux v5 的两次 daemon 均自然 exit0，子进程回收、端口关闭，
物理账本 0600、金额精确 0.3，unknown price0.7 不计入预算，
重启后已认领告警不能重发。最终源码与原始证据见 `2026-12-02-usage-u2b-review.md`。

Linux 源码 worker 环境改用专用官方 Node24.19.0（支持 TypeScript strip），
双端实际 worker/PTY/独立输出行/物理 shell 写文件/kill/自然退出通过，
Linux v5 stderr 无 `ERR_NO_TYPESCRIPT`；未改产品源码。
U3 已停止并关闭，CLI 已完成双端实际编译及各 36 次命令验收；
原 3 项 responsive browser 场景和新增 2 项首屏可见场景通过。
父级测试环境恢复与 Linux 编译堆上限修正均未改产品源码，
证据见 `2026-12-02-usage-u3-review.md`。完整独立 SPEC 和 QUALITY 已通过并关闭。
App 本体安装、启动、界面验收和完整 B01/B02 仍未完成。

### R1 等待信号验收服务准备

父级 `/tmp/paseo-botmux-codex-liveness-fixture.mjs` 提供五个显式场景：
`serverOverloaded` 容量、`rateLimitExceeded` 限额、`other` 普通重试、
foreign turn 和 foreign thread。普通重试的 additionalDetails 故意含容量与限额文字，
仍不构成结构化容量证据。每个进程使用官方 JSON RPC 帧、输出完整审计文件并自然退出。

两端各五个实际子进程通过已安装 Codex0.169 导出 `ErrorNotification` schema 的
Ajv 校验，审计文件 0600、PID 已回收，stdout/stderr 均保留：
`/tmp/paseo-botmux-liveness-fixture-macos-v1.log`、
`/tmp/paseo-botmux-liveness-fixture-linux-v1.log`。
这是本地协议验收服务的准备结果；最终 R1 源码验收结果单列如下。

随后使用 `/tmp/paseo-botmux-liveness-manager-preflight.mjs` 在双端分别通过实际
`CodexAppServerAgentClient` 和 `AgentManager` 执行上述五个场景。每个场景原生
`turn/start` 恰好一次，Manager 恰好一个 completed 终态，真实子进程均已回收；
完整原生帧、Manager/Provider 事件和日志保存在每个独立 0700 目录。
日志为 `/tmp/paseo-botmux-liveness-manager-macos-v2.log`、
`/tmp/paseo-botmux-liveness-manager-linux-v2.log`，两端均自然 exit0。
首轮直接 Node 导入源码失败于 `.js` 指向 `.ts` 的解析，第二轮使用仓库现有
tsx loader 通过；未修改产品源码。这里只确认现有真实传输与夹具兼容，
等待细分、无进展提醒、App/CLI 展示和原生模型推理仍未验收。

另有可控停滞服务 `/tmp/paseo-botmux-codex-stall-fixture.mjs`：
原生轮次保持运行直到收到本地释放信号，可重复完全相同的 `turn/started`，
然后正常完成；第二轮通过实际 `turn/interrupt` 取消。两端预检均验证帧归属、
重复帧完全相同、完成与取消终态、0600 audit、子进程回收和自然 exit0。
日志 `/tmp/paseo-botmux-stall-fixture-preflight-{macos,linux}.log`。
它仅证明停滞服务可控，尚未接入实际 Manager 的无进展配置、一次提醒或 App 展示；
R1 实现停止后才能按实际 API 接入并验收，不算已通过 B10。

停滞服务另增加 `SIGWINCH`：产生一段真实归属的中途内容而保留未结束轮次；
`SIGUSR2` 在进展前后均重复相同原生启动帧，`SIGUSR1` 继续同一内容项并正常完成。
父级 `/tmp/paseo-botmux-stall-manager-preflight.mjs` 已在两端通过真实 Codex Provider
和 AgentManager，确认未结束轮次中双方都观察到中途内容，原轮完成、第二轮取消，
仅两次原生输入提交，子进程正常退出并回收。
完整日志 `/tmp/paseo-botmux-stall-manager-preflight-{macos,linux}-v1.log`，
事件/审计目录 `/tmp/paseo-botmux-stall-manager-{macos,linux}-v1`。
这是可控传输端口准备；R1 停滞阈值、进展恢复后再停滞的一次提醒语义仍待产品实现后验收。

父级 `/tmp/paseo-botmux-r1-manager-acceptance.mjs` 已按当前观察到的公开 API 准备：
五种原生事实模式，加停滞、重复启动、进展恢复、再次停滞、后继取消和单一 timer 清理。
通过公开配置注入时钟与定时器回调，不修改或预置产品私有状态。
syntax check 日志 `/tmp/paseo-botmux-r1-parent-acceptance-syntax.log`；
最终源码停止写入后的运行结果单列如下。

父级 `/tmp/paseo-botmux-r1-cli-acceptance.mjs` 另准备真实 CLI subprocess 与
`createPaseoDaemon` loopback 验收：默认关闭、开启并修改阈值、重新查询、
拒绝零值/超上限/非有限值/冲突开关、拒绝后配置保持、关闭后重新查询。
daemon 使用独立 home 与动态端口，结束时要求自然 exit0 和 PID 回收。
syntax check 日志 `/tmp/paseo-botmux-r1-cli-parent-syntax.log`；
实际 CLI 构建后的运行结果单列如下。

### R1 最终源码验收

实现者已 STOP/CLOSED，R1 改动 53 路径（37 个生产文件、16 个测试文件），
56 项去重定向测试、五个包类型检查和相关 lint/format/diff 通过。
最终累计源码清单 `/tmp/paseo-botmux-r1-final-source-sha256.log` 含 130 路径，
SHA256 `48080b986bf2c06aa0026ffd27255266ab1bf24a7faf24432862e189794d8f74`；
父级执行前及 macOS 构建后均逐文件核对通过。完整命令和原始日志索引：
`/tmp/paseo-botmux-r1-handoff.log`。

macOS 六种场景通过真实 Codex Provider/AgentManager 与本地原生协议子进程：
容量、限额、普通重试、异轮、异线程、停滞。停滞场景确认重复帧和改标题不会延后
提醒，进展恢复后再次停滞不产生第二次提醒，后继取消清空状态；每个 Manager
只创建和清理一个 timer。六个原生进程回收，合计七次原生输入。
证据 `/tmp/paseo-botmux-r1-manager-macos-v1.log` 及同名目录。

macOS 实际 CLI 构建及十次配置操作通过真实隔离 daemon/WS。
daemon PID 8802、端口 52440，自然 exit0 后已回收。
证据 `/tmp/paseo-botmux-r1-cli-build-macos-v1.log`、
`/tmp/paseo-botmux-r1-cli-macos-v1.log` 及同名目录。

Linux 已同步同一 130 路径源码和冻结 checker，protocol/client 构建通过；
日志 `/tmp/paseo-botmux-r1-final-linux-sync.log`。首次 Manager 运行在并行
CLI clean build 删除 protocol dist 期间加载失败，未启动原生夹具：
`/tmp/paseo-botmux-r1-manager-linux-v1.log`。
等待 clean build 完成后的顺序重跑已通过六种同一 Manager 场景，
日志 `/tmp/paseo-botmux-r1-manager-linux-v2.log` 及同名目录。
Linux 实际 CLI 十次配置操作也通过，daemon PID 33069、端口 37229，
自然 exit0 后已回收；证据 `/tmp/paseo-botmux-r1-cli-build-linux-v1.log`、
`/tmp/paseo-botmux-r1-cli-linux-v1.log` 及同名目录。
父级运行后最终源码清单再次核对通过：
`/tmp/paseo-botmux-r1-parent-final-runtime-source-verify.log`。
双端真实传输与配置验收通过，通知出口仍为模拟，尚未执行原生模型推理、
真实外发或安装版 App 本体验收。

全新独立 SPEC 结果为 FAIL，两个 P2 问题通过公共 Codex Session/Manager 独立复现：
超过 512 个不同内容指纹后新进展永久失效；当前轮次任务从进行中推进到完成也不刷新
进展，两者均导致错误停滞提醒。报告 `/tmp/paseo-botmux-review-tasks/R1-spec-review.log`，
原始复现 `/tmp/paseo-botmux-review-r1-public-repro.log`。该探针 exit0 表示成功证明
缺陷断言，不表示功能通过。父级核对源码和两项复现，修复者已作为唯一源码写者启动。
前述双端结果仅对应修复前快照；修复后增加长输出及任务推进的双端子进程验收，再执行
全新 SPEC 和独立 QUALITY。冻结 checker 与 HEAD 未改动，预算债务仍未关闭。

父级在未修改的 Linux 130 路径快照上增加真实子进程复现：
任务开始仍保持旧 `lastProgressAt`，日志
`/tmp/paseo-botmux-r1-progress-manager-linux-red-v1.log`；
逐条等待 Manager 消费 600 段不同原生内容后，第 601 段新内容仍保持旧进展时间，
日志 `/tmp/paseo-botmux-r1-progress-manager-linux-red-v3.log`。
两个 exit1 均对应预期正确行为断言失败，证明修复前缺陷，不是通过结果。
第一版长输出批量发送未确保每次观察边界，不能作为指纹饱和证明；
第二版读取临时 NDJSON 半行的探针错误已修正为只解析完整记录，并保留 v2 日志。
四个测试原生进程均经 ESRCH 核对已退出：
`/tmp/paseo-botmux-r1-progress-red-linux-children-verify.log`。

改进后的可控协议服务在双端通过 Codex 0.169 导出 schema 校验：
长输出 1208 帧、任务推进 8 帧，包含重复完成快照和普通重试消费屏障。
日志 `/tmp/paseo-botmux-codex-progress-fixture-macos-v2.log`、
`/tmp/paseo-botmux-codex-progress-fixture-linux-v2.log`。
父级产品验收探针为 `/tmp/paseo-botmux-r1-progress-manager-acceptance.mjs`；
以上为修复前准备与失败复现；修复后源码及实际双端验收单列如下。

### R1 进展修复后的双端源码验收

唯一修复写入者已交接并 STOP/CLOSED。修复 7 个文件（4 个生产文件、3 个测试文件），
累计源码清单为 133 路径，SHA256
`cbfd81d4fb5877456dc3b32a24f270d545734065fdd4d13cf9e061db104eaff5`。
源码归属及修复范围外无漂移见 `/tmp/paseo-botmux-r1-progress-repair-integrity-summary.log`；
原始修复验证 17 项通过，server types、定向 lint/format/diff 通过。

父级绑定新源码在 macOS/Linux 各运行真实 Codex Provider/Manager 的长输出和任务推进两种场景。
长输出逐一等待公共 Manager 送达屏障，确认同一原生内容项的 600 个独立增量已消费后再发送第 601 个增量；
任务模式用支持的 `turn/plan/updated` 从进行中推进到完成。两端均确认新进展清除停滞、
重复完成快照及标题变更不延后停滞、恢复后再次停滞仍只提醒一次，终态清除运行状态及唯一计时器。
macOS 子进程 PID 39628/39761、Linux PID 34479/34494 均已收回。

完整日志为 `/tmp/paseo-botmux-r1-progress-manager-macos-green-v1.log`、
`/tmp/paseo-botmux-r1-progress-manager-linux-green-v1.log`，对应目录保留原生 RPC、
Manager 日志、观察事件和 `summary.json`。Linux 使用精确清单同步的独立源码副本，
同步日志 `/tmp/paseo-botmux-r1-progress-linux-source-sync-v1.log`；
双端运行后父级再次核对 133 路径及探针/冻结 checker 身份，未发现源码漂移。

上述使用本地协议子进程及注入公共时钟/计时器，未运行远端模型推理、真实通知发送或安装版 App。
全新完整 R1 SPEC 复审已交付 FAIL，四项 P2 待修复，独立 QUALITY 尚未开始；
不能据此宣告 R1 或全部迁移完成。

该规格复审中断前留下两条公共 Provider/Manager 失败复现：同轮第二个不同原生压缩项不更新进展、
外来轮次的内容先写入缓冲导致当前轮次的相同合法内容不更新进展。原始日志
`/tmp/paseo-botmux-review-tasks/R1-progress-spec-public-repro.log` 的 exit0 证明缺陷断言。
父级随后使用真实原生子进程、公共送达屏障及正确行为断言复核两条链路，同样 exit1：
实际进展分别停留 1600ms/1000ms，期望 2600ms/1900ms。
日志 `/tmp/paseo-botmux-r1-boundaries-manager-macos-red-v1.log` 及对应目录保留完整失败证据，
PID 1718/1826 已收回，累计 133 路径复核无漂移。
新验收服务所有原生字段已在双端通过 Codex0.169 schema 校验，但这只是协议准备通过。
中断 reviewer 无法续启，新独立 reviewer 已复用原始证据完成全部十一项契约判定并 STOP/CLOSED，
另通过公共实际 Provider/Manager 独立复现两项缺陷：第 513 个任务转为进行中不更新进展，
不同命令使用相同合法原生生命周期时间戳不更新进展。原生 schema 不限制任务数量为 512，
也不保证毫秒时间戳唯一。完整报告
`/tmp/paseo-botmux-review-tasks/R1-progress-spec-review.log`，
新增独立日志 `R1-progress-spec-task-boundary-repro.log` 和 `R1-progress-spec-command-timestamp-repro.log`
位于同一目录，exit0 均表示缺陷断言通过。

唯一源码写者已开始集中修复四项边界，交接路径为
`/tmp/paseo-botmux-r1-four-boundaries-repair-handoff.log`，尚未交付修复验收。
父级另准备 `/tmp/paseo-botmux-codex-task-command-fixture.mjs` 和
`/tmp/paseo-botmux-r1-task-command-manager-acceptance.mjs`；
两端预检分别验证任务 8 帧、命令 11 帧符合官方 schema，重复帧保持原值，
四个子进程回收，日志 `/tmp/paseo-botmux-task-command-{macos,linux}-preflight-v1.log`。
这是新增协议准备，修复 STOP 后才能绑定最终源码执行实际产品验收；
前次长输出/任务模式通过不覆盖这四项新边界。

父级随后在尚未同步修复的 Linux 133 路径副本运行同一正确行为断言脚本：
第 513 个任务的实际进展仍为 1000ms，不同命令同时间戳的实际进展为 1500ms，
两项期望均为 1900ms，均以 exit1 失败；前后 133 路径哈希匹配。
日志 `/tmp/paseo-botmux-r1-task-command-manager-linux-red-v1.log` 与同名事件目录；
两个实际原生输入、各一个 timer 创建并清理，PID 34917/34933 均已回收。
断言在 tick 和重复阶段之前失败，因此该失败运行不宣称已观察到停滞提醒；
它证明当前合法进展未被记录，修复后将使用同一脚本验证全部后续断言。

### R1 四项进展边界修复后的双端验收

修复者已 STOP/CLOSED，4 路径修复（2 个生产文件、2 个测试文件），18 项定向验证、
server types 与相关 lint/format/diff 通过。最终累计 133 路径清单
`/tmp/paseo-botmux-r1-four-boundaries-repair-cumulative-source-sha256.log`，
SHA256 `30cddf5ffa31ccf269982fd85e0fb24fbbcb3223bced5dddccd7dca2bdb8d735`。
父级运行前后逐项校验，精确同步 Linux 副本，冻结 checker 和 HEAD 保持一致。

macOS/Linux 各六种真实 Provider/Manager 加本地原生子进程场景通过：
第二次不同压缩、旧轮次共享内容缓冲、第 513 个任务推进、不同命令相同原生时间戳，
以及受影响的 600 段同项内容和基础任务推进。新进展正确更新，
重复完成/任务/内容与标题变更不延后停滞，停滞每轮仅提醒一次，
长输出与任务恢复后再次停滞仍保持一次提醒。每模式一次原生输入，
恰好一个 timer 创建并清理，12 个子进程均收回。

严格核对汇总 `/tmp/paseo-botmux-r1-four-boundaries-parent-runtime-summary.json`；
原始日志分别为 `/tmp/paseo-botmux-r1-boundaries-manager-{macos,linux}-green-v1.log`、
`/tmp/paseo-botmux-r1-task-command-manager-{macos,linux}-green-v1.log`、
`/tmp/paseo-botmux-r1-progress-manager-{macos,linux}-green-v2.log`。
各对应事件目录含真实 native audit、Manager 日志和进展/提醒检查点。
这仍为本地协议验收，未包含原生模型推理、真实外发或安装版 App 本体。

修复交接还保留一项旧 provider 精确对象断言失败：
预期缺少正确的可选 `livenessEligible:false` 字段；
先前流式兼容选择中的后续五项因 bail 未执行。唯一测试写入者正在对齐该字段并真实执行
这六项受影响兼容用例，生产源码改动未获授权。该交接完成后，仍须新的完整独立 SPEC
与另一个独立 QUALITY；当前双端结果不等于 R1 或全部迁移完成。

旧断言对齐写者随后 STOP/CLOSED：仅在六项既有精确期望对象中增加 14 个
`livenessEligible:false` 字段，原事件数、顺序、文本、类型与状态断言保持。
六项唯一测试实际执行通过，定向 lint/format/diff 通过；中间字段缺失失败日志均保留。
最终累计清单 `/tmp/paseo-botmux-r1-provider-assertion-cumulative-source-sha256.log`，
133 路径 SHA256 `34333f0abb92a9cd770914e93bc8bd5bdcc36a282581e9466c853604ca651175`。
父级独立核对只有该测试文件的哈希变化，全部实际运行使用的生产文件未变，
并同步 Linux 最终清单；此前双端证据准确复用，不算新执行。
完整新 SPEC 已启动，报告路径
`/tmp/paseo-botmux-review-tasks/R1-four-boundaries-full-spec-review.log`；
独立 QUALITY 必须在该完整规格 PASS 后启动。

### R2 确认恢复验收服务准备

父级 `/tmp/paseo-botmux-confirmed-recovery-fixture.mjs` 提供活动容量重试、
活动限流重试、容量失败终态和普通重试四种模式，模型目录为三个可选本地模型。
首次输入发出当前线程与原生轮次归属的结构化事实，活动轮次要求匹配的原生 interrupt
才能提交替换输入；失败模式直接发出 failed 终态。后续轮次由信号控制完成，
每次原生接受都保存实际模型、输入与原生轮次 UUID，便于后续核查一次替换与配置恢复。

双端各四个子进程的预检通过，已按导出的 Codex0.169 错误、启动、终态、
内容 delta 及模型目录 schema 验证帧；替换输入与原输入一致，三种实际模型选择均到达
原生 start，审计文件 0600，子进程自然退出并回收。
完整日志 `/tmp/paseo-botmux-confirmed-recovery-fixture-{macos,linux}-v1.log`
及同名证据目录。当前只验证本地官方协议服务，没有运行 Paseo Provider/Manager、
R2 确认操作、真实模型或 App；R2 实现完成后需通过其实际公开入口重新验收。

Linux 现有 U3 源码已通过真实 Codex Provider 与 AgentManager 的四模式传输预检：
原输入保留、三个本地模型选择到达原生端、每模式恰好三次输入，子进程自然退出并回收。
日志 `/tmp/paseo-botmux-confirmed-recovery-manager-linux-preflight-v1.log`。
这是 R2 传输准备，不包含原子确认操作。
R1 最终源码 STOP/CLOSED 后 macOS 对应四种场景预检也通过，每种恰好三次原生输入，
模型依次为 fixture-model/fixture-alt/fixture-manual，替换输入保留原文，四个子进程回收。
日志 `/tmp/paseo-botmux-confirmed-recovery-manager-macos-preflight-v1.log` 及同名目录。
Linux 预检使用此前 U3 源码，macOS 预检使用最终 R1 源码；两者都仅证明传输准备，
不计为原子确认恢复验收。

### R2a 当前源码双端验收

最终非重试失败恢复修复的 147 路径源码已冻结，macOS/Linux 各执行 11 个原生
Provider/Manager 场景和 3 个旧动作拒绝场景，全部通过。双端原始协议、计费归属、
私有文件权限及 206 份原始产物已独立核验。完整五项 R2a 规格审查未通过：
无效原生启动应答会误记为接受并提交 fixed；once 恢复原模型后会丢失原有 fast mode。
父级核对完整原始复现和当前源码后，唯一最小修复写者已完成并停止。
完整证据索引为 `/tmp/paseo-botmux-r2a-parent-final-evidence-index.json`，
SHA256 `4caab5f8fee4b9452bfcd35961c97e53ab82c547b96149dab9a6d60513a8bab9`。
定向测试保留 159 项通过、2 项入口已有断言失败，不能表述为全部绿色。
这些结果不包含持久化重开、RPC/CLI、挂载控件、安装版 App 或真实模型推理验收。

后续应答与 fast 恢复修复冻结为 149 路径、6119 个实体 package 文件，
仅修改 2 个已有文件并新增 2 个职责独立文件。新 11 项回归通过；本轮执行
97 项通过、2 项旧测试失败，后两项属于新增失败，不能归入原有的 2 项失败。
具体冲突为缺少原生 turn ID 的应答被拒绝，而旧测试期待 startTurn 成功；
一项模拟应答是 null，另一项是空对象。原断言与原始失败日志均保留，审查须明确
判定兼容行为与测试设置，不能据此声称全部绿色。

父级在最终冻结源码上执行两平台共 20 个独立场景并通过：12 个真实 Provider、
Manager 与原生协议子进程场景，8 个真实 Provider 传输接口与 Manager 场景。
无效确认保持实体 unknown、不提交 fixed、同 ID 不重发；once 后的原生请求
模型为原模型、替代模型、原模型，serviceTier 为 fast、空、fast。
Linux 一次原生场景因测试读取器读取半行 JSON 失败；保留原脚本和失败证据，
仅派生按完整换行读取的副本后续跑失败场景和未执行场景。最终实体审核解析全部
原始字节，不省略已结束日志的尾部。

完整证据索引 `/tmp/paseo-botmux-r2a-ack-fast-parent-evidence-index-v2.json`，
SHA256 `ab1623f23fe55928f34a09f481e58b4ebdedd966bcb004b9f61afa02f37e94e6`；
实体源码与 619 份原始产物完整性审核通过。新的完整五项规格审查已停止并判定
1/2/3/5 通过、4 失败，报告
`/tmp/paseo-botmux-review-tasks/R2a-ack-fast-full-spec-review-v2.log`，
SHA256 `db2542d932ae673bc93ee007c4662fa3cc4d1d4737c6aa5dec85fcd0ec5144fb`。
实际公开替换输入会恢复原模型，但通用运行失效版本抑制了原有效 Fast 的恢复，
后续原生请求的 serviceTier 为 fast、空、空。此前 20 个通过场景中的 Fast
恢复先等待自然终态，不能覆盖这条边界。完整复现及 8 份新增实体证据已核验，
连同既有证据共 627 份；该项失败未豁免。

唯一修复写者已封存源码并关闭：区分运行失效与显式配置选择，保留全部通用失效栅栏。
两处旧测试按审查结论对齐：无效应答仍须拒绝，原无等待事件断言继续执行；
成功路径夹具提供有效原生应答，原功能、协议及日志断言保持。
四个已有路径修改、一个回归文件新增，共 151 个累计源码路径；145 项定向测试通过。
父级已执行公开替换、公开取消后输入两条独立探针，
`/tmp/paseo-botmux-r2a-parent-run-feature-probe.mjs`，
SHA256 `709fea231cd1a7a62b68dbee86bd4e9359646d2f8c3afdbd19251a0a7390bb00`；
macOS、Linux 各验证替换、取消后输入、自然终态恢复三个场景，模型均为
原模型、替代模型、原模型，serviceTier 均为 fast、空、fast。
实体账本验证原归属两行、新输入归属一行、三个唯一运行 ID。
双端再分别以真实子进程验证后续手动选模型优先，原生协议、私有意图和账本均通过。
本轮独立执行共八项，原始双端文件完整保留；累计 6120 个包内实体文件和 1030 份
原始产物完整性核验通过。最终父级索引
`/tmp/paseo-botmux-r2a-run-feature-parent-evidence-index-v2.json`，
SHA256 `6814f12d324ae83be792ebb66602fa641dbbab61a9ce70f0cd7b05ea6e04edd7`。
本轮完整五项规格审查已结束，结论为 FAIL，报告为
`/tmp/paseo-botmux-review-tasks/R2a-run-feature-full-spec-review-v3.log`。
五项结论依次为 PASS、PASS、PASS、FAIL、PASS。新增 F4：128 个原生 ID 历史填满后，
第 129 个 ID 未被保留；恢复响应重用这个真实 ID，仍被接受并写入固定模型来源。
父级已完整读取报告、当前源码、原始复现和私有文件，核验 151 个源码路径、
6120 个包内文件及 1055 个原始产物，确认问题后关闭审查者并启动唯一最小修复写者。
修复同时要求历史记录有界、重复 ID 被拒绝，以及越过 128 次后正常新响应仍可启动。
新的父级探针 `/tmp/paseo-botmux-r2a-parent-native-retention-probe.mjs` 已通过语法检查，
SHA256 `5f50ff85019a9c8c98d7d7fb37f05b2d055bc5b6766f73c03f065064a8cd0cb8`。
F4 最小修复写者已停止并关闭：修改两个生产文件、新增四个辅助或测试文件；
155 个累计源码路径、6124 个包内文件、198 个去重定向测试通过。
有界历史使用保守成员判断，碰撞或 16384 次容量饱和后拒绝不能证明为新的响应；
不会淘汰旧 ID 后把它当新 ID，也不承诺饱和后仍可无限启动。
三份永久位图占 192KiB，当前快照额外占 64KiB；
已有 64 个未识别 owner 引用最多另保留 4MiB 快照，完整 TTL 与字节治理仍由 R2b 验收。

父级已在两端分别执行重复第 129 个 ID、新响应提前通知、
256 次历史后重用较早第 129 个 ID，共六项。
重复响应均为 unknown、没有接受的新逻辑 turnId、原模型与来源版本保持不变；
新响应接受且固定模型来源为 recovery-fixed、版本为 1。
实体账本逐场景验证 130 或 258 个唯一归属运行，拒绝的新启动没有逻辑 turnId。
五个完整命令 exit0；macOS 原始不可修改探针在产品断言和等待清理完成后，
因一次序列化全部内部 live-state 事件超出字符串上限而 exit1。
该运行的原始响应、公开结果、私有账本均保留并由父级实体审计核验；
没有为证据收集问题重跑产品场景。
新独立 v2 探针只记录不可变 stream 事件，并分别保留公开策略与私有文件字节，
SHA256 `3d088edffaa632b2000941cd2992fa3a38c618038483841d26eee1c0409c3c4b`。

最终父级报告 `/tmp/paseo-botmux-r2a-native-retention-parent-physical-scenarios.json`，
SHA256 `76bdc9efc7eb46385e23faa838bd44e51e962409bec75f40a7523af360884935`；
证据索引 `/tmp/paseo-botmux-r2a-native-retention-parent-evidence-index.json`，
SHA256 `b821c9ddb23934917cba31fc76500a81f909f0910ac5731c5a66493e35252dba`。
Linux 保留从原 guest home 复制的原始归档及权限；累计 1447 个原始产物核验通过。
这是实际 Provider 的受支持注入协议端口、公开 Manager 与实体 IO 证据，
不代表原生子进程、安装版 App 或外部模型推理。
新的完整五项规格审查已 PASS，报告为
`/tmp/paseo-botmux-review-tasks/R2a-native-retention-full-spec-review-v4.log`，
SHA256 `adab66e46f7f463ea26c529a1fd7e590b636c6960f71610f48d2ccea2e10e5ef`。
父级完整读取报告，重新核验 155 个源码、6124 个包内文件及 1496 个原始证据产物后，
关闭规格审查者，并启动另一位审查者的完整五项质量审查；
新报告为 `/tmp/paseo-botmux-review-tasks/R2a-native-retention-quality-review-v1.log`。
规格审查未新执行产品场景，复核匹配的 198 项通过与 76 个选出范围外的跳过。
两项历史 livenessEligible 测试失败仍未豁免；质量审查通过前不开始 R2b。
冻结检查器本轮实际预算为 283，目标 100、硬上限 264，仍失败；275 是历史测量，
最终提取阶段必须解决。R2b、R2c、R2d、原 R2 十二项及安装版验收仍待完成。

### R2a 质量复审新增原生接受边界

完整五项独立质量审查 V1 为 FAIL，五项结果为 PASS/PASS/PASS/FAIL/PASS；
报告 SHA256 `e0bad1f2217fb7f029f89db0a1211779e901cf6982af1865ff6479f6ea816a42`。
Q1 为 P1：真实 Claude Provider 经受支持的 SDK queryFactory 端口提交恢复输入后，
未收到任何恢复请求的原生响应，仍发布 accepted 和 recovery-fixed/revision1。
公开复现仅执行一次，保留原始输入 UUID、根回复 UUID、公开结果和实体账本；
清理全部等待完成后断言 exit1。父级完整读取报告和复现、核对实际源码，
并验证 155 个源码、6124 个包内文件及 1546 个原始产物，再关闭质量审查者。

原因是 Claude 的普通 startTurn 只等待输入入队就返回本地轮次 ID，
Manager 的接受检查和自己的 canonical start 共同使用该本地 ID。
Codex 已修复的原生响应识别仍有效，完整跨 Provider 的接受条件尚未达标。
当前唯一源码修复任务为 `/tmp/paseo-botmux-r2a-provider-native-ack-repair-task.txt`，
补齐仅用于恢复的实际响应证明，并核查 OpenCode 的同类异步提交路径。
修复后必须重新执行双端受影响公开路径/实体证据，以及新完整规格与独立质量审查；
R2b 和后续功能继续等待该门槛。

### R2b 持久化验收准备

已准备 12 个双端实体文件场景，尚未执行。完整契约为
`/tmp/paseo-botmux-r2b-parent-acceptance-contract.json`，
SHA256 `f31472ae2108a18dc241db47bfe48d072df0192ef8b8f644d390f7f09a841b26`。
R2a 完整规格与不同审查者的完整质量审查通过后，才开始 R2b 源码实现。
R2b 停止写入后绑定实际公开 API、实体存储路径和窄 IO 注入端口，再执行下列场景。

| 场景后缀 | 双端必须验证的行为                                                         |
| -------- | -------------------------------------------------------------------------- |
| 01       | 原始输入、options 和归属保留；原生副作用前已有私有意图；公开响应不泄露输入 |
| 02       | 字节、深度、集合及错误长度边界；不支持的值明确拒绝                         |
| 03       | 过期清理有界；未确定操作不能因清理获得再次执行资格                         |
| 04       | 同动作并发、兄弟动作、重开后重复确认都只有一次执行                         |
| 05       | 写入、文件 fsync、rename、目录 fsync 各自失败时不开始恢复                  |
| 06       | 已有原生接受但结果持久化失败，重开后保持真实 unknown 且不重试              |
| 07       | 持久化或恢复等待期间的后续公开选择在实体重载后仍优先                       |
| 08       | 锁持有者仍存活或身份不确定时拒绝协调；不能仅按锁年龄删除                   |
| 09       | 独立锁持有进程退出后，只协调原操作且不自动重放                             |
| 10       | once 结束后的恢复状态独立记录，含默认 null，重开后下一次原生运行正确       |
| 11       | 恢复失败或丢失保持明确状态；重开后不伪报已恢复                             |
| 12       | fixed 的模型、来源、版本写入实体 AgentStorage，重开公开读取及原生运行一致  |

每个场景须保留实际命令退出码、原始协议、Manager 事件、私有文件原字节、
权限与账本归属；进程崩溃场景还须记录锁持有者身份及回收结果。
准备清单不算执行，不替代原 R2 十二项验收或安装版 App 验收。

### R3 持久队列验收服务准备

父级 `/tmp/paseo-botmux-queue-boundary-fixture.mjs` 与
`/tmp/paseo-botmux-queue-boundary-preflight.mjs` 在双端通过三种原生边界：
尚未接收输入、已接收但丢失应答、明确校验拒绝且未接收。
原生接收先追加并 fsync 0600 私有账本，再决定是否输出应答；
有序 `config/read` 应答作为已处理输入的屏障，避免靠任意等待推断未接收。
延迟模式用 `SIGUSR2` 接收并输出匹配的启动帧，`SIGUSR1` 完成。

两端均验证官方 Codex0.169 启动、内容 delta 与终态 schema，
每模式只提交一次原生输入；重启夹具进程后仅按相同线程读取，不重放输入，
每端六个子进程自然 exit0 并回收。原生接收记录保留原始输入及线程/轮次 UUID。
日志 `/tmp/paseo-botmux-queue-boundary-{macos,linux}-preflight-v1.log`
与同名证据目录。这里只验证原生协议服务，尚未接入实际 Provider、Manager、
持久队列服务或 App；不算 B05 通过。
