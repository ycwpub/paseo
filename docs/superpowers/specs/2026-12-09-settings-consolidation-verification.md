# 设置整理与任务列表范围验收

## 工作区与授权范围

- Worktree：`/Users/bytedance/paseo/.worktrees/settings-consolidation-20261209`。
- 分支：`feat/settings-consolidation-20261209`。
- 开始基线：`24c3e9024` 加原工作区未提交快照。实施期间原工作区将该快照及后续 Bash 安全修复提交为 `f0184428e`；最终逐文件对照该提交保留原有改动。
- 用户授权评估后实施，未提交、合并、推送或安装至现用 daemon。
- 现用 6767 daemon 未停止、重启或修改配置。运行时验证使用独立 home 和隔离 daemon。
- 未修改受控 runner/validator，未提高文件预算；未向真实飞书群发送验收消息。

## 七项结果

| 请求                    | 结果与依据                                                                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 智能体 / 智能体配置文件 | 两入口原来均渲染智能体与配置管理组合页；保留「智能体」导航，旧 `agent-profiles` 链接仍有效，标题和选中项指向规范入口。                                                          |
| 守护进程 / 概览         | 两入口原来均渲染主机管理页；保留「概览」，继续提供原 daemon 管理功能，旧 `daemon` 链接仍有效。                                                                                  |
| 侧边栏底部使用量        | 恢复 `UsageSidebarRoot`、摘要和用量图标；开启底部摘要且有数据时显示摘要，没有报告时仍可从图标打开用量窗口。                                                                     |
| 替身 / 群消息任务范围   | 两个真实编辑页增加四档范围，保存、重新打开和旧宿主门控均有验证；缺省为 `processed`。提前保留的记录显示跳过原因，不改变执行、模型调用或群回复准入。                              |
| 配对设备 / 设备         | 两入口原来均渲染设备与配对组合页；保留「设备」，配对和设备访问控制仍可使用，旧 `pair-device` 链接仍有效。                                                                       |
| 套餐用量无法加载        | `UsageSession.dispatch` 原来抢占全部 `usage.*` 请求，导致 provider 报告请求进入错误解析器；现在仅处理 analytics、budget、alerts 命名空间。真实 WebSocket 验证报告请求成功返回。 |
| 模型 API 误报不支持     | 状态查询能力与推理运行时是否启用分开声明；未启用运行时的新版 daemon 返回 `enabled: false, view: null`，不再误报缺少 `modelApi` 能力。旧宿主能力门控继续生效。                   |

General、Chat、Layout 的既有布局保持原样。隔离 6793 product daemon 的真实用量请求成功返回三个报告：TRAE CLI 可用、16 个模型但没有额度窗口；两个 Aiden 来源返回明确的 `no_quota`。这与请求级“无法加载用量”不同，未证明当前账号存在可显示的套餐额度。

## 范围语义与落盘

四档为：仅最终处理的消息、命中群白名单、命中同一白名单的群和用户、继续命中消息白名单。空消息白名单不增加限制；未确定的 AI 白名单不算已经命中。

提前拒绝的任务在生产存储中保留 `status: skipped`、原因和内部 `recordingOnly: true`，不会取得执行或回复权限；内部标记不暴露为协议字段。默认范围下的语义拒绝保留 `hidden: true` 内部标记，列表不可见；更早范围保留可见原因。重复拒绝不增加记录，修改规则后重新准入会提升原记录并恢复正常去重。替身待处理消息合并继续使用原规则。没有语义过滤的普通“无需回答”仍是已经处理的任务，不与语义拒绝混淆。

实物证据使用生产 `LarkChannelService`、任务 store 和真实 Bash 子进程，飞书消息、OAuth 与模型边界使用隔离夹具，不代表真实飞书投递验收。证据目录：`.tmp/lark-task-scope-runtime/`。其中：

- `lark-scope-HU6ZXE/channels/lark-group-processor-tasks.json`：原记录提升后实际 Bash 成功，`stdout: "scope"`、`stderr: ""`、`exitCode: 0`。
- `lark-scope-Ifgced/channels/lark-group-processor-tasks.json`：消息规则拒绝，`skipped` 且 `recordingOnly: true`。
- `lark-scope-cTvHVk/channels/lark-substitute-tasks.json`：AI 群分类拒绝，保留原因且没有 delivery authority。

真实隔离 daemon 的 RPC 摘要：`.tmp/settings-verification/live-rpc-summary.json`。用量报告请求成功，`modelApi` 和 `larkTaskListScope` 能力为真，未启用的模型 API 状态查询正常返回。

复核修复后的最终证据目录：`.tmp/lark-task-scope-final/`。`lark-scope-peLt5P` 和 `lark-scope-bDRE5d` 分别保留替身和处理器的默认范围语义拒绝，内部 `hidden: true`；`lark-scope-kNVgnB` 和 `lark-scope-GBIlqM` 保留较早范围的可见拒绝原因。以上均没有发送授权。扫描来源、拒绝重试及时终结、范围切换、AI 拒绝后按新规则重新扫描的物理文件路径亦记录在最终测试日志中。

## 验证结果

| 验证                                                  | 结果         | 日志                                             |
| ----------------------------------------------------- | ------------ | ------------------------------------------------ |
| 最终设置路由、旧链接、侧边栏接线                      | 38 / 38 通过 | `/tmp/paseo-settings-final-app.json`             |
| 表单模型、默认值、保存和加载                          | 92 / 92 通过 | `/tmp/paseo-settings-form-green.json`            |
| 两个真实编辑页任务范围 Chromium 交互                  | 4 / 4 通过   | `/tmp/paseo-settings-scope-browser.json`         |
| 用量窗口真实 Chromium 交互                            | 2 / 2 通过   | `/tmp/paseo-settings-final-usage-browser.json`   |
| 协议范围枚举和兼容默认值                              | 8 / 8 通过   | `/tmp/lark-scope-protocol-final.json`            |
| 初轮名单、任务合并与规则回归                          | 69 / 69 通过 | `/tmp/lark-scope-regression-final.json`          |
| 初轮服务、真实 Bash 和物理文件验证                    | 21 / 21 通过 | `/tmp/lark-scope-runtime-final.json`             |
| 最终 App 类型检查                                     | 通过         | `/tmp/paseo-settings-final-typecheck-app.log`    |
| 最终协议与 client 构建                                | 通过         | `/tmp/paseo-settings-final-build-client.log`     |
| 最终任务范围、匹配器、store、扫描、重试及 AI 拒绝回归 | 90 / 90 通过 | `/tmp/paseo-settings-final-scope-server.json`    |
| 最终用量分发与真实 daemon RPC                         | 15 / 15 通过 | `/tmp/paseo-settings-final-usage-server.json`    |
| 最终协议、client、server、CLI 类型检查                | 通过         | `/tmp/paseo-settings-final-typecheck-server.log` |
| 最终 server 构建                                      | 通过         | `/tmp/paseo-settings-final-build-server.log`     |

最终定向 lint 为 0 错误、0 警告，最终变更格式检查通过；日志为 `/tmp/paseo-settings-final-lint.log` 和 `/tmp/paseo-settings-final-format-check.log`。

复核修复了替身扫描错误转交不相关处理器、被当前规则拒绝的重试未终结、AI 语义拒绝没有按范围保留/隐藏，以及编辑范围后扫描定时器仍引用旧配置。扫描去重由任务 store 统一负责，语义拒绝后修改规则可重新准入。新增语义回查的空原消息类型边界曾导致一次构建失败，修正后最终构建通过；失败日志保留在 `.tmp/settings-verification/server-build-first-attempt.log`。

原始上游已修改路径口径对照 `f0184428e` 与最终 worktree 均为 443，新增债务路径为 0。本次未提高现有 checker 的冻结上限，也未执行提交放行。

任务专属补丁：`.tmp/settings-verification/settings-task-vs-f0184428e.patch`；逐文件排除已经属于 `f0184428e` 的工作区快照。该补丁已在保持干净的原工作区通过 `git apply --check`，没有实际应用。对应日志已复制到 `.tmp/settings-verification/`，最终任务文件证据保留在 worktree 内。隔离验收 daemon 已关闭。

## 未通过或未完成的验收

- 完整 `lark-agent-settings` 浏览器文件有一项既有提示文案的精确匹配失败；本次四项范围交互全部通过。未为放行范围测试修改无关的既有提示断言或测试配置。
- 完整 Metro 页面启动尝试先遇到 `expo-router/_ctx-shared` 解析失败，修正启动环境后遇到约 4 GiB heap 耗尽。完整 `/settings` 页面没有完成浏览器验收；不得将组件测试替代完整 App 验收。
- 补验未改动的 `lark-group-processor-bash.test.ts`：19 项通过，后台子进程回收测试出现 `kill EPERM`，`--bail=1` 后另 6 项未运行。runner 与该测试逐字保持 `f0184428e`，未修改进程回收实现或断言来放行。日志：`/tmp/paseo-lark-review-baseline-bash.log`。本次任务范围的真实 Bash 执行及落盘验证通过，不代表该既有完整 Bash 测试文件通过。
- 隔离 daemon 的真实 RPC 和任务物理文件验证不等同于现用 6767 已安装生效。当前改动仍在 worktree。
- 生成的失败截图移至 `.tmp/settings-browser-artifacts/`，不作为源码提交。
