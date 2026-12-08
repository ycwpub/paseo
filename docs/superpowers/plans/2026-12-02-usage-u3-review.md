# U3 CLI / App 源码与运行证据

U3 首轮源码写入者已停止并关闭；独立 SPEC FAIL，评审者已停止并关闭。
首次修复写入者及新的独立 SPEC 已停止并关闭；SPEC 仍为 FAIL。
主机侧连接边界修复已停止并关闭；92 项定向检查与父级双端边界实测通过，
新的完整 U3 独立 SPEC 与 QUALITY 均已 PASS 并关闭。
本记录只覆盖 CLI 用量统计、预算及 App 对应入口。未安装或启动测试 App 本体，
未完成整个 B01/B02，更未完成 B01–B18。

## 源码与定向检查

共 21 个文件（16 个新增、5 个既有），CLI 入口只新增薄注册，
App 使用 owned usage 模块并在既有设置页和直接 Expo 路由接通。
既有 Provider 配额展示保留。首轮 U3 未改 server/client/protocol。
源码 SHA 清单 `/tmp/paseo-botmux-u3-final-source-sha256.log`，
清单 SHA256 `a58ba377a12873897f385658ff72ccdd364daf497d94d397d0256175ad178478`；
父级在实际编译和浏览器测试后重新核验 21 项均匹配。

写入者执行 84 项去重定向测试：CLI 31 个新统计子进程场景及 1 个既有命令场景；
App 19 个 mounted 交互、18 个模型、6 个提醒源、2 个入口、7 个模拟 OS 出口场景。
完整日志为 `/tmp/paseo-botmux-u3-cli-tests-final.log`、
`/tmp/paseo-botmux-u3-app-tests-final.log`。
App/CLI types、CLI build、21 文件 lint/format/diff 均通过；
命令与完整日志索引见 `/tmp/paseo-botmux-u3-handoff.log`。
未重复无关 U1/U2 全套测试，未调用真实通知出口。

## 父级实际 CLI 验收

| 平台  | 实际编译                                  | 实际 CLI           | 物理证据                             |
| ----- | ----------------------------------------- | ------------------ | ------------------------------------ |
| macOS | server/依赖/CLI clean build 通过          | 36 次调用通过      | 私有账本、配置、阈值历史及 0600 文件 |
| Linux | 依赖构建通过；server/CLI 堆上限修正后通过 | 同样 36 次调用通过 | 同样的私有账本与完整输出             |

入口为 `paseo tool --home <home> usage report ...` 和 `usage budget get/set/clear/alerts`。
验收覆盖七种归属筛选、七种分组、排名边界、UTC 右开与实际行起点左闭、
未知原生样本、缺失缓存字段、预算 get/set/clear、阈值去重、旧 ls/limit/unlimit、
无效参数非零 JSON stderr、PASEO_HOME 和显式 home 优先级。
每次子进程的原始命令、stdout/stderr 及物理文件均保留。

macOS 完整构建 `/tmp/paseo-botmux-usage-cli-macos-v1/server-cli-build.log`；
最终 CLI `/tmp/paseo-botmux-usage-cli-macos-v2.log` 和同名目录。
Linux 最终 `/tmp/paseo-botmux-usage-cli-linux-v3.log` 和同名目录。
Linux 原 clean build 因 Node 默认约 2 GiB JavaScript 堆不足退出 134，
完整错误 `/tmp/paseo-botmux-usage-cli-linux-build-failure.log`；
确认 guest 可用内存约 3.2 GiB 后，编译设置
`NODE_OPTIONS=--max-old-space-size=3072`，未改产品源码，server/CLI 编译通过。

父级脚本首轮错误预期 `missingUsageRows=1`。既有统计按缺失 numeric `row.usage`
计数；本次 unknown-basis Token 加 unknown price 样本保留原始 observations，
没有 numeric usage，所以该行与完全无样本行合计为 2。
父级修正预期并额外断言独立 unknown 行：
raw unknown USD 0.7、known USD 0、native 1、missing 1、scope unknown 1、
provenance 2。未修改账本统计语义或降低断言。

## 浏览器环境与可见页面

写入者 normal browser project 的三个 viewport 场景均未进入测试，失败于
Vite 扫描其他 configured browser tests 的 Expo/native 依赖。
父级临时配置 `/tmp/paseo-botmux-u3-browser.config.ts` 收窄扫描入口到原有测试，
并在 optimizer 阶段对原测试已 mock 的四个外部边界使用临时模块。
产品源码、原有测试断言和仓库正常测试配置均未改。

原三个 390/640/1200px 场景通过：
`/tmp/paseo-botmux-u3-parent-browser-boundaries-v2.log`。
实际 browser 填写模型/查询/预算保存，输入宽度和水平溢出断言通过。
另两个父级测试检查顶端标题及首输入实际位于可见 viewport，
日志 `/tmp/paseo-botmux-u3-parent-browser-viewport.log`。
截图 `/tmp/paseo-botmux-u3-ui-{390,640,1200}.png` 在预算处滚动后拍摄；
viewport 外区域可能留白，不能作为整个长页同时可见的证明。
顶端可见截图 `/tmp/paseo-botmux-u3-viewport-{390,1200}.png` 已检查。

这些是实际组件与浏览器、模拟 runtime 和 OS 出口的验收。
不等同于安装版 App、真实主机界面或真实通知验收。

## 审查与剩余边界

SPEC `/tmp/paseo-botmux-review-tasks/U3-spec-review.log` 已完成，结论 FAIL：

- P1：唯一实时告警消费者挂在统计页；同一已连接主机离开统计页后越过阈值，
  无认领或呈现。回到页面又把 pending 意图纳入历史基线。
- P2：首次异步查询等待期间新产生的 pending 告警也被无条件记为历史，
  后续查询因 seen ID 跳过，仍未认领。

评审独立运行 5 项筛选/分组/排名交互通过、上述 2 项契约复现失败，
均使用实际产品模块及模拟外部端口，物理账本由公开 API 生成；
未发送真实通知。源码 21 项及 U2b 28 项 SHA 均保持一致。
修复范围为既有主机生命周期的薄接线、owned 通知消费者和首次查询资格判断。
修复报告 `/tmp/paseo-botmux-u3-notification-repair-handoff.log` 已完成。
实际 SessionProvider 通过两行接线挂载独立于统计页的 owned 通知消费者，
页面与主机消费者共用原有单一认领源；首次及后续查询共用 live eligibility 路径。
受影响的 58 项定向回归通过，其中 24 项新增；App types、七文件 lint/format/diff、
U2b 28 项完整性核验通过。未重复 CLI 或不受影响的 Provider/账本套件。

最终 24 文件 SHA 清单 `/tmp/paseo-botmux-u3-notification-repair-source-sha256.log`，
SHA256 `0b9a1c4ec955319e36ec7520f2f129a57a0f144668ec30c6407e1c60060ac5b9`。
原 U3 21 项中的 17 项未变，新清单另包含 SessionProvider、消费者和生命周期测试。
两处原始遗漏已经新的独立 SPEC 确认修复，报告路径
`/tmp/paseo-botmux-review-tasks/U3-notification-fresh-spec-review.log`。

修复者明确保留时间语义限制：App-local `startedAt` 与主机 `createdAt` 比较，
主机时钟落后可能漏掉真实在线新告警，领先可能把旧 pending 历史当作新告警。
新的独立 SPEC 确认此边界违反 B02 契约，编号 `U3-FRESH-SPEC-01`，P2：
独立执行 30 项源/实际主机消费者回归通过，四项公共订阅时钟场景失败。
落后主机在首次及后续读取中均未认领真实在线新告警；领先主机在首次及重新连接时
均错误认领真实连接前历史。它们是同一根因的两个表现，不计为四项独立缺陷。
主机侧连接边界修复已开始，允许必要的 owned usage、类型协议、客户端及连接薄接线改动；
同页导航保留边界、物理连接更换更新边界，原认领/完成权限和未知投递不重发保持兼容。
修复后重新做独立 SPEC，再做 QUALITY，不把记录时间同步作为运行前提。
未将 58 项通过升级为完整通知或产品验收通过。
HEAD 仍为 `d13b839ceeb79207edd924ea2f58675f7ae2ba36`；
未提交、合入、推送、发布或重启生产 daemon。
冻结预算 checker 未改，上次 275/264 FAIL、overlay 0 仍未关闭；
全部功能完成后执行既定抽离任务。

## 主机边界修复与双端运行证据

主机边界写入者已 STOP/CLOSED，交接为
`/tmp/paseo-botmux-u3-host-boundary-repair-handoff.log`。
17 个必要改动路径（9 个产品代码、8 个测试），41 个保护路径保持不变。
最终 58 路径清单 `/tmp/paseo-botmux-u3-host-boundary-repair-source-sha256.log`，
SHA256 `1b97b7ea4b917778c47e22a3a4e39d4e0882562f0fe8b4333a799f7695ac5e33`。
父级在双端实测前后核验一致；旧清单仅用于未变路径与历史证据归属。

主机在已认证物理连接的 readiness 发布前，通过现有账本事务保存历史告警 ID 快照。
快照事务前及其中的告警属于连接历史，之后新 ID 属于实时区间；首次客户端读取、
同页导航不重新划定边界。物理断线/重连更新边界；失败初始化不发布 readiness，
失败首次列表不重记历史。无需比较 App 与主机墙钟，也没有新增持久序号或账本字段。
可选 `usageLiveAlerts` 能力及严格 `live: true` 请求/响应保留旧历史接口；
缺少能力的旧主机不执行实时领取。领取成功后才调用原通知出口，未知结果不重发。

92 个去重定向测试通过：App63、server16、client9、protocol4，其中 21 个新增。
types/lint/format/diff 和必要 protocol/client 构建通过。完整原始失败与最终成功日志
保留在交接所列路径，不与旧 84/58 项或父级运行场景相加。

| 平台  | 实际 daemon / WS           | 时钟边界场景              | RPC 尝试                | 持久化与退出                                              |
| ----- | -------------------------- | ------------------------- | ----------------------- | --------------------------------------------------------- |
| macOS | 六个隔离 daemon，health200 | -60 秒、0、+60 秒全部通过 | 39：36 成功、3 预期拒绝 | 0600 账本，同 home 重启，自然 exit0、子进程回收、端口关闭 |
| Linux | 同样六个实际隔离 daemon    | 同三场景全部通过          | 同样 39                 | 同样通过                                                  |

父级脚本 `/tmp/paseo-botmux-u3-live-boundary-process.mjs` 调用实际产品通知源，
通过真实 WS 执行 live 列表/领取/完成；通知出口为模拟。
相同主机时间戳的旧历史保持 pending，新实时告警唯一呈现；首次异步读取延迟不漏掉新告警。
两个客户端的领取只成功一次；断线期间历史不在重连或 daemon 重启后自动领取，
相同客户端 ID 的新物理连接无法完成旧权限，未知结果保持 unknown。
实际 RPC、账本、IPC、stdout/stderr 和 summary 位于
`/tmp/paseo-botmux-u3-live-boundary-macos-v2`、
`/tmp/paseo-botmux-u3-live-boundary-linux-v2`。
v2 为每条 RPC 保存实际客户端 ID，并让竞争的实际领取者使用相同 ID 重连，
明确验证其新物理连接无法完成原权限；v1 保留为历史运行证据，不增加去重场景数。
Linux 是与最终 58 路径匹配的隔离构建副本，不称作有有效 HEAD 的 Git checkout。

这些是源码模式实际 daemon/WS 和模拟 OS 出口的证据，未安装或启动原生 App，
没有真实 OS 通知、模型推理或外部消息。新一轮完整 U3 SPEC 已 PASS：
`/tmp/paseo-botmux-review-tasks/U3-host-boundary-fresh-spec-review.log`；
评审独立执行 51 项全部通过：44 项为受影响测试复跑，7 项为新增公开接口行为场景。
新增场景验证正负时钟偏差、首次及后续读取、重连、失败首次列表、
快照提交后但初始化返回前的新告警，以及未就绪连接的前后快照顺序。
它们复用真实账本、会话、RPC 适配器和通知源，OS 出口为模拟；
不与写入者 92 项或双端同定义运行场景相加。评审前后 58 项源码 SHA 均一致。
所有历史 SPEC 问题已关闭，独立 QUALITY 亦 PASS，报告路径
`/tmp/paseo-botmux-review-tasks/U3-quality-review.log`。
QUALITY 独立检查实际源码、差异和完整原始证据；没有具体新疑点，复用匹配 SHA 的既有测试，
未重复运行测试、服务或浏览器。两阶段评审均已停止并关闭，R1 源码开始顺序实施。
安装版 App、完整 B01/B02 和迁移验收仍未完成。
