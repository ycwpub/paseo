# Lark Scan Targets Implementation Plan

**Goal:** 手动扫描只读取指定会话，私聊先读取窗口内候选，再对命中消息检查回复。

**Architecture:** 在现有 scanRange 增加可选 targets，个人扫描直接 lookup 指定会话；新私聊历史模块按页定位窗口并缓存元数据，返回延迟回复检查。业务匹配后的入队钩子调用该检查。群聊历史路径保留。

**Tech Stack:** TypeScript、Zod、React Native、Vitest、Chromium。

- [x] 在 personal-substitute-scan.test.ts 添加指定会话、类型冲突、无命中不查回复及命中合并检查测试；运行现有服务器 Vitest 配置，确认新增断言失败。
- [x] 在 private-scan-history.test.ts 添加位置页夹具：100000 条历史中 10 分钟窗口不逐页遍历较新消息；边界、空页、取消、回复读取失败明确验证。
- [x] 协议 substitute-task-rpc-schemas.ts 增加 targets: { chatId, kind }[]，1–100 项，数字 ID，禁止重复；增加宿主能力 larkPersonalSubstituteScanTargets。
- [x] lark-personal-substitute-scan.ts 将 targets 与可推导名单相交，lookup 验证类型，禁止失败时目录回退。lark-channel-service.ts 在实际匹配后、入队前执行回复检查。
- [x] user-session/protocol/private-scan-history.ts 实现一次扫描的页缓存、窗口定位与延迟回复查询；client.ts 提供独立只读入口并仅补取候选正文。
- [x] lark-substitute-manual-scan-range.ts 解析两个指定输入，task-list-page.tsx 展示能力控制的输入并传入 RPC，扫描期间锁定；目录进度不显示未知分母。
- [x] 更新协议/客户端/浏览器回归，运行构建、类型检查、格式和 lint；本地 HTTP/Protobuf 验证不连接真实飞书。
- [x] 将验证结果和使用说明写入根工作区交付记录；不合并、不安装、不重启正式服务。

## 验收补充

浏览器测试通过 packages/app/vitest.lark-scan.config.ts 独立运行，保留真实 React Native Web 控件并隔离无关 Expo 路由预扫描。扩展任务列表记录拒绝消息时，也在落库前检查私聊回复，保留已回复不入队的行为。

针对性测试覆盖服务器 38 项、协议 37 项、客户端 1 项、界面 16 项。扩展回归中两份既有套件有 8 项失败；在 caef1cc6b 原始基线的独立目录复现了相同失败，没有纳入本轮修改。

完整验收记录：/Users/bytedance/paseo/lark-scan-targets-verification-20261214.md。
