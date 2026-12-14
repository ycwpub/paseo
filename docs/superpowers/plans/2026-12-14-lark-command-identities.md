# 飞书指令身份和机器人配置继承实施计划

用户已批准实现及合入 feature_paseo、删除源 worktree/branch、Mac 正式版构建安装和 daemon 重启。
设计：`/Users/bytedance/paseo/lark-command-identities-design-20261214.md`。
基线：`618da9f30076ba4553f2f08292ff3788a43ac61c`。
原 tmp 丢失后恢复：`/Users/bytedance/.cache/paseo-worktrees/lark-command-identities-20261214`。
日志：`/Users/bytedance/.cache/paseo-command-identities-release-20261214`。

## 执行约束

使用 subagent-driven-development：按任务独占实施，之后依次独立规格审查与质量审查，发现问题先修复复审。
实施代理不提交、合并、安装或重启；主控制代理最终完整 hooks 提交，不绕过。
先写行为测试观察 RED，再实现 GREEN。只定向测试，禁止扩大完整 workspace 测试。
依赖复用已隔离，workspace 链接指向自身，dist 是复制；不安装依赖，不改 lock。
纯结构 schema、简体中文界面、共享文件冻结上限492、无源码 overlay。

## Task 1 协议与客户端

- [x] ConfigCreate botId optional、identity 使用已有 LarkTaskIdentity optional、targetMode inherit/custom optional。
- [x] replyMode、replyMentionSender、voiceMessageEnabled、answerEvaluationEnabled、autoArchiveAgent、autoDeleteAgent、autoArchiveDays 均 optional；target 仍 required。
- [x] Execution identity snapshot、identityDelivery optional，ExecutionUpdate 必须保留 delivery；列表与执行列表 identity 过滤。
- [x] 两能力 larkUserCommandTasks/larkCommandConfigInheritance optional；客户端 options 透传，旧 bot 输入兼容。
- [x] Session/schema、客户端行为 RED/GREEN，协议生成、两包类型检查和格式；规格 PASS 后质量 PASS。

恢复后证据：协议 RED 15 failed/31 passed → GREEN 46 passed；客户端 RED 3 failed/26 passed
→ GREEN 29 passed。日志 `task1-*.log`，独立规格与质量报告分别为 `task1-spec-review.md`、
`task1-quality-review.md`；两轮 PASS，无阻塞发现。client dist 已重新编译供集成使用。

## Task 2 服务端继承和两类身份

独立新增 lark-command-config.ts、lark-user-command-ingress.ts、lark-command-identity-transport.ts。
修改既有 store/runtime/native-runner/router/session-handler，service/user-runtime/websocket 仅必要接线。

- [x] 继承使用机器人当前 Project/助手/团队/Provider/模型/权限/思考、回复/@/语音/评价和归档删除；助手/团队/Provider 默认值沿用，不强制具体模型。
- [x] 新任务配置快照有效且不可被编辑影响，undefined targetMode 保持旧 custom；目标存在未归档并校验。
- [x] 用户身份无机器人能保存执行；身份键唯一，同身份拒绝同指令、跨身份允许，禁止 bot/user 冲突；配置/执行列表支持 identity 与旧 botId。
- [x] Runtime 接收有效配置和凭证版本快照；去重身份/任务/消息，会话身份/任务/会话/话题/目标版本隔离，不混用默认机器人 Agent。
- [x] 用户入口在本人过滤前、既有个人 observer 回调接线；命中独占，未知/停用/删除斜杠终止后续任务，普通消息原行为保留；/c10不匹配/c1，/help不调用模型，空请求用法提示。
- [x] 只人类消息，实时与连接中补拉共用去重，初始不重放全部历史、替身手动scan不触发；回声/撤回/未完成卡片过滤。
- [x] 两类身份分别读取附件和发送；个人数字ID不走botAPI，direct/quote/thread；发送前复验账号和版本，保存requestId/messageId，超时/中断unknown禁止自动重发。
- [x] 机器人回复和归档删除用快照，用户不走机器人评价；删除取消未执行/未投递任务保留历史Project，已有pending/running恢复取消策略保留。
- [x] 原生Agent实际配置正确，Project保护、话题轮次和Bash豁免保留；两能力和权威Session事件接线。
- [x] 测试继承/快照、本人他人、私聊/普通群/话题、附件、重复、账号退出/版本变化、unknown投递、删除取消、独占路由；定向GREEN、server类型、格式lint；规格PASS后质量PASS。

Task2 累计 111 个独特 server 用例通过，包含 Q2-R1 新增 10 项；33 channel/4 Bash、
四 foundation types 与双客户端真实 RPC 承接，不重跑已 GREEN。自动评价 durable 等待、
语音 TTS/上传等待的取消修复已通过独立规格与质量复审；其余等待边界及 revision/凭证
为实际下游静态复核。报告 `task2-quality-r1-{spec,quality}-review.md`；canonical 当前 PASS，
原报告保存在 `task2-{spec,quality}-review-before-r1.md`，旧备份不变。
个人附件支持已确认的 key-only 图片和可信源 URL 文件；纯 key 文件明确失败，未做 live 收发。

最终全功能审查新增 FR-1：已有 bot 指令切个人时 partial merge 保留旧 botId。
现已由 config 模块共用身份归一化，runtime 验证与 store 持久化一致；显式冲突仍拒绝，
legacy botId-only 兼容。新增 19 个独特 GREEN（1+2+16），server 类型/格式/lint 与
四文件冻结通过，增量规格随后质量 PASS。真实浏览器已有 bot→个人→bot 保存与磁盘
记录校验通过，累计 28 个可观察动作；最后增量全功能复审和发布门禁待主流程完成。

## Task 3 统一管理界面

修改 form/editor/section/execution-list/use-lark-commands 与测试，新增独立目标字段组件；共享渠道和个人身份页只必要接线。

- [x] 新机器人默认inherit，旧undefined custom；切custom复制机器人当前值，切机器人/切回inherit采用新值；新Project回滚有效。
- [x] bot/account身份统一选择，用户无需机器人、仅custom、连接提示，不展示机器人专用评价；同身份重复中文错误。
- [x] inherit可保存，不要求空模型；custom与机器人相同助手/团队、Provider默认、模型/权限/思考、Project和回复归档删除选项。
- [x] 预览/列表展示身份、模式、有效Project/模型/任务数量；共用CRUD启停执行暂停删除，投递unknown详情。
- [x] 能力不足中文升级提示且旧bot功能仍可用；个人账号来自既有identity hook，权威推送和重连保留。
- [x] 表单和UI行为RED/GREEN、app类型格式lint；规格PASS后质量PASS。

原 Task3 53 个独特 GREEN 保留；真实默认 Provider 保存和隐式身份转换暴露的 Q1/Q2
已完成最小修复，新增 11 个独特 GREEN，六包类型和修改范围格式/lint 证据已更新。
修复冻结 13/13 hash，增量规格 PASS，随后增量质量 PASS。原质量 FAIL 历史不覆盖。
真实浏览器累计 25 个可观察动作通过，个人保存/重复/身份转换、原生确认/启停与编辑
重开均有证据；窄屏检查在无布局变更的修复前完成。批量执行操作及 live/原生平台不
冒称浏览器已验，范围见 browser-result.json。

## Task 4 集成与正式交付

- [x] 真实隔离WS两客户端验证两身份CRUD、重复、跨身份同名、空权威推送、执行过滤、0600；受控个人协议收发，无真实群测试。证据：rpc-result.json 与 Task 2 受控协议原始日志。
- [x] TRAE-browseruse 与已安装 Playwright 真实界面验收默认继承、模式/身份切换、CRUD编辑重开执行列表、窄屏删除确认；范围见 browser-result.json。
- [ ] 相关定向回归、六包typecheck、协议生成、修改格式lint/diff、492预算、无overlay；登记扩展标准和功能清单；最终全功能审查修复复验。
- [ ] 完整hooks提交，干净main fast-forward合入；提交后预算验证，再安全删除已合入源worktree/branch。
- [ ] 干净feature_paseo构建Mac arm64 0.19.2，不复用旧DMG；后台等待完成通知，不轮询重跑。
- [ ] 校验DMG/签名/关键模块/renderer来源，归档正式包；实时配置hash，备份旧App，stop --keep-terminals，ditto安装，新CLI重启，PID/health/GUI/配置验证，失败回滚。
- [ ] 已安装Electron完整createHostClient验证两能力/identity列表/执行列表和真实终端物理写入，清理测试Project/终端。
- [ ] 最终干净main、源branch/worktree不存在、CLI链接、hash签名、daemon运行健康；报告computer://交付，说明本机ad-hoc未公证。
