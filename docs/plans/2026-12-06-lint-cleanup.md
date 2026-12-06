# 全仓 lint 清理

用户授权清理上次报告的全仓既有 lint 错误。当前 `feature_paseo` 基线
`d35095d84e4bdcf0aa4c7874a0394f87753ccfb2` 实测为 327 个错误，154 个文件。
原始诊断：`/tmp/paseo-lint-baseline-20261206.json`。
实现分支：`fix/lint-cleanup-20261206`，使用独立工作树。

## 目标与边界

- 全仓 lint 归零，保持规则启用；不扩大 ignore、关闭规则或加入批量抑制。
- 同步 I/O 按真实调用路径迁移到异步能力，不通过重命名、动态导入或复制到豁免目录隐藏。
- 保持持久化恢复、并发写入、鉴权、代理和业务匹配语义；初始化必须完成再提供数据。
- UI 使用现有公共控件，保留点击、键盘、焦点、滚动和表单行为。
- 类型检查与受影响测试通过，必要时补充真实运行验证。
- 不提交、合并、推送、发布或替换运行中的 App/daemon。
- 上轮群消息归档改动保留在原独立分支，不混入本次清理。
- 核验共享文件预算；新增冲突债务需提取或偿还，不静默修改阈值。

## 当前分组

| 规则           | 数量 |
| -------------- | ---: |
| 同步 I/O       |  201 |
| 原始 Pressable |   47 |
| 原始表单输入   |   17 |
| 函数复杂度     |   21 |
| 无用变量       |   16 |
| 嵌套三元表达式 |    5 |
| Hooks 依赖     |    4 |
| JSX 函数属性   |    4 |
| Promise 返回   |    4 |
| 变量遮蔽       |    3 |
| 未赋值导入     |    2 |
| 其余三项       |    3 |

## 执行顺序

1. 读取仓库开发规范和规则实现，保存机器可读基线。
2. 安装隔离工作树依赖，按不相交文件范围分配 UI 和 daemon 修复任务。
3. 主执行者处理跨域接线、其他包及复杂度问题；不与子任务同时改同一文件。
4. 同步 I/O 迁移先核对全部调用者，验证重启恢复与落盘；控件复用先核对接口和样式。
5. 分批执行局部 lint、类型检查及必要回归，记录剩余错误直到归零。
6. 执行全仓 lint、整仓类型检查、受影响测试、构建与格式检查。
7. 独立审核高影响迁移并修复；保存最终验收报告和运行证据。

## 已验证工作

- CLI 条件分支、supervisor Promise 返回、Session 历史列表复制通过定向 lint。
- desktop lifecycle、Agent prompt/reload、配置兼容、Workspace 创建与协调的复杂度已降至规则内。
- 上述 daemon 复杂度相关 8 个测试文件、189 项回归通过：
  `/tmp/paseo-lint-main-regressions.log`。
- 本地身份凭证已异步迁移，完整密钥使用独占发布，启动及并发签发 6 项回归通过：
  `/tmp/paseo-lint-identity-green.log`。
- 调用账本异步迁移保留跨进程限额锁，10 项回归通过；Registry bootstrap 9 项通过：
  `/tmp/paseo-lint-ledger-recovery-green.log`。
- 空 Registry 恢复测试旧调用 `WorkspaceRegistry.list` 改为现有 `listActive`，2 项通过：
  `/tmp/paseo-lint-registry-recovery-green2.log`。
- 原 `private-files.ts` 已恢复；新增 private-directory 模块承载异步目录准备，避免增加共享文件债务。

## 验收结果

- 最终全仓 lint 为 0 个错误、0 个警告，整仓类型检查、server/CLI 及依赖构建、
  全仓格式检查和 `git diff --check` 均通过。
- 共享文件预算为 360/360，阈值及规则保持启用；五项功能测试移入独立回归文件，
  五个共享测试文件与上游完全一致，独立测试 10 项通过。
- parent 主调用链 13 项定向回归通过：
  `/tmp/paseo-lint-parent-async-green2.log`、`/tmp/paseo-lint-parent-selection-green2.log`。
  覆盖插件安装/禁用/重启恢复/卸载、当前 Project 插件工具、并发 MCP 选择。
- desktop 两个定向测试文件、26 项通过：`/tmp/paseo-lint-desktop-manager-second.log`。
- 隔离 daemon 的健康、WebSocket 连接、重启后数据库时间线恢复 3 项最终通过：
  `/tmp/paseo-lint-runtime-delivery.log`。仅执行该三项，不运行完整 smoke。
- daemon startup 已显式等待通道/通讯录/OAuth、reminder、Assistant、Team、Memory、Lark service 的准备，
  以及插件 App runtime、Project index，避免同步快照读取未加载的缓存。
- UI runtime 27 个完整测试文件、378 项通过；Project/权限 30 文件、199 项通过。
  UI 的两个基线行为失败已登记，三个旧测试 fixture 已修正并通过。
  LibreSSL 同 subject 根 CA 选择的偶发失败已在同步 HEAD 复现，保持信任语义不变，最终报告须保留该风险。
- 独立审核已结束，三项证实的异步回归已修复并通过定向验证。
- 已生成最终报告及持久化证据：
  `/Users/bytedance/paseo/lint-cleanup-validation-20261206.md`。
  不宣称全仓测试全部通过；保留的三项测试失败及 LibreSSL 偶发问题详见报告。

## 独立审核处置

- 两个 reviewer 均已完成，确认三项本轮异步改造问题：
  取消消息的回调 Promise 未等待；资源选择等待期间未受生命周期保护；
  旧插件目录刷新覆盖删除结果。
- 资源选择改为复用既有生命周期队列，内部直接执行重新打开，避免嵌套公开 reload 死锁。
  新回归先复现收集条件错误，再验证选择与关闭顺序：
  `/tmp/paseo-lint-selection-lifecycle-red.log`、
  `/tmp/paseo-lint-selection-lifecycle-green.log`。
  当前 6 项资源相关回归、26 项回收和生命周期邻接回归通过。
- 取消回调 22 项、插件刷新竞态 7 项回归通过：
  `/tmp/lint-server-channels-cancellation-green-second.log`、
  `/tmp/lint-server-plugins-refresh-race-green.log`。
- 三个 UI 旧 fixture 已修正，17 项通过，不改功能逻辑：
  `/tmp/lint-stale-app-fixtures-remaining-20261206.log`、
  `/tmp/lint-three-stale-app-fixtures-20261206.log`。
- 全仓格式检查另发现 113 个文件需要格式化；逐文件核对均不增加上游冲突文件预算。
  附件写入改为独立二进制原子写入，保留原始字节、私有权限及临时文件清理；
  写入和历史查询 8 项回归通过。

## 最终通道验证

- 发现并修正 `filter(async ...)` 把 Promise 当真值的筛选错误，按真实匹配结果选择处理器。
- 群消息即时执行、延迟执行和重试共用任务追踪；停止服务等待扫描和执行落盘。
- 替身延迟回调在停止时等待完成；新增回归先复现停止过早返回，再验证修复。
- 测试明确等待异步配置、启动和任务完成，保留延迟边界、轮次限制和隔离断言。
- 通道服务 107 项、延迟处理 4 项、二进制写入 2 项及历史查询 6 项，共 119 项通过：
  `/tmp/paseo-lint-channels-closure-final.log`。
- 改动保留在 `fix/lint-cleanup-20261206`，未提交、未合并、未推送、未安装或重启主 daemon。
