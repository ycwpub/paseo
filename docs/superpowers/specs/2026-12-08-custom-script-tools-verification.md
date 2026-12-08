# 自定义脚本工具验收记录

实现位于独立 worktree `custom-script-tools-20261208`，分支
`feat/custom-script-tools-20261208`，基线 `24c3e9024`。未提交、合并、安装或重启共享 6767 daemon。

## 运行证据

- 真实 Bash/Python 子进程测试验证 stdin JSON、环境变量、默认值、特殊字符、cwd、
  输出 Schema、脚本退出码、解释器启动失败、EPIPE、超时、取消、输出超限及后代进程终止。
- 实际文件系统测试执行工具定义的创建、读取、更新、删除和版本冲突，保留旧 argv 注册；
  非法配置被拒绝且原始文件保持不变。
- `custom-script-tools.e2e.test.ts` 创建监听随机端口的隔离 daemon（断言端口不为 6767），
  真实 WebSocket 客户端保存 Python 工具并读取 `tools.json` 验证物理落盘。
  脚本在 Host home 写出 `script-proof.json`，客户端读取内容为
  `{"order-id":"ws-123"}`；随后真实 `paseo tool --host … order_query --order-id "cli 456"`
  子进程返回订单信息，文件更新为 `{"order-id":"cli 456"}`。删除后再读取注册文件，
  `tools` 数组为空。隔离实例与临时文件在测试结束后清理。
- `script-tool-editor.browser.test.tsx` 使用真实 Chromium 验证多行等宽编辑器、模板替换、
  保存失败保留草稿、已保存版本试运行和离线禁用。浏览器测试的 RPC 使用 mock；
  实际 API 和物理落盘由上述隔离 daemon 测试覆盖。
- `script-tool-routes.browser.test.tsx` 使用真实 Expo Router、Chromium 和查询缓存验证
  列表 → 新建 → 保存返回 → 编辑 → 保存返回 → 确认删除 → 空列表。
  测试使用中文界面，工具 ID 为 `new`，验证不会误入新建页面；保存两次后以最新版本
  删除，其他 Host 的查询缓存没有失效。仅省略无关设置壳和 Host 启动等待，
  RPC 使用 mock，不作为物理落盘证据。工具列表与二级页面的路由、表单和缓存为实际组件。
- 权限测试确认仅有 `daemon.read` 时不能保存、删除或执行脚本。
- `script-tool-settings-page.test.tsx` 的四项生命周期回归使用实际查询缓存和保留的目录观察者：
  刷新过程中失焦或切换 Host 时不执行旧页面返回；save/delete 请求中卸载后，
  成功响应仍刷新原 Host，其他 Host 的缓存保持有效。

## 检查结果

后端与 CLI 功能阶段根目录定向测试 140 项通过。
二级页面调整后定向 App 单测 69 项通过，Chromium 2 项通过。
Protocol AOT 生成与编译、Client/Server 类型检查、CLI 编译、App 类型检查通过；
定向 lint、修改文件格式检查与 `git diff --check` 通过。二级路由调整再次通过 App 类型检查。

日志：

- `/tmp/paseo-custom-final-tests.log`
- `/tmp/paseo-custom-protocol-final.log`
- `/tmp/paseo-custom-client-final-types.log`
- `/tmp/paseo-custom-server-final-types.log`
- `/tmp/paseo-custom-cli-final-build.log`
- `/tmp/paseo-custom-app-typecheck.log`
- `/tmp/custom-script-tools-ui-unit.log`
- `/tmp/custom-script-tools-ui-browser.log`
- `/tmp/paseo-custom-parent-lint.log`
- `/tmp/custom-script-runner-final-tests.log`
- `/tmp/custom-tools-secondary-final-unit.log`
- `/tmp/custom-tools-secondary-browser.log`
- `/tmp/custom-tools-secondary-editor-browser.log`
- `/tmp/custom-tools-secondary-final-typecheck.log`
- `/tmp/custom-tools-secondary-final-lint.log`
- `/tmp/custom-tools-secondary-final-format.log`
- `/tmp/custom-tools-secondary-final-routes-browser.log`
- `/tmp/custom-tools-secondary-lifecycle-red.log`
- `/tmp/custom-tools-secondary-lifecycle-green.log`

二级页面的 RED 证据为 `/tmp/custom-tools-secondary-red.log`、
`/tmp/custom-tools-secondary-page-red.log` 和 `/tmp/custom-tools-secondary-editor-red.log`：
原实现返回 connections、点击新建不跳路由、表单仍是弹层，三项回归分别复现后修复。

全仓 lint 本次还报告既有 `host-resource-pages.test.tsx` 的四处
`jsx-no-new-function-as-prop`，该文件未修改；定向修改文件 lint 无错误。
日志 `/tmp/custom-tools-secondary-lint.log`，不将全仓 lint 记录为通过。

扩大回归时，既有 `run.test.ts` 中 `plugin update --version` 测试报
`unknown option '--version'`。原工作区也复现相同失败，相关 CLI/plugin 文件未修改；
日志 `/tmp/paseo-custom-baseline-plugin.log`。不将该项记录为通过。

当前实测平台为 macOS/Chromium。Linux/Windows、Android/iOS 的二级页面未实测；
进程组终止不包含主动脱离进程组的后代。

## 独立审查闭环

后端/CLI 审查四项与二级页面审查两项均补充复现测试并修复，定向复核确认页面两项已闭环：

- 脱离进程组的后代仍持有输出管道时，超时不返回：关闭本端管道，
  加入有界的结束回执；1 秒超时的真实进程测试约 1 秒返回。
- 本地 CLI 中断留下 detached 脚本：SIGINT/SIGTERM 通过 AbortSignal 清理进程组，
  实测脚本 PID 已退出，CLI 分别返回 130/143。
- `type: ["string", "null"]` 把普通文本强制当 JSON：普通字符串保留原样，
  显式 JSON null 返回 null。
- 页面编辑未暴露的 `usage`/`requirements` 被删除：保存时保留已有元数据，
  返回值与实际持久化后的工具版本一致。
- 刷新期间离页后迟到回调拉回原 Host：编辑会话按 Host/工具 ID 重挂载，
  返回导航要求页面仍挂载且仍聚焦；缓存刷新独立保留。
- 保存或删除 RPC 返回前离页，成功结果没有刷新目录：已关闭的模型保留经验证的成功
  返回值供目录失效处理，同时继续禁止旧表单发布状态。

复现与修复日志：
`/tmp/paseo-custom-review-red.log`、`/tmp/paseo-custom-review-green.log`、
`/tmp/paseo-custom-signal-red.log`、`/tmp/paseo-custom-signal-green.log`。
