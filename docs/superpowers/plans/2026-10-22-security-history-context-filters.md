# Security History Context Filters Implementation Plan

> **For agentic workers:** Execute this focused plan inline using the repository's TDD and verification guidance.

**Goal:** 在工具调用请求历史中按 Project、Workspace 精确查询，支持组合条件与正确分页。

**Architecture:** 复用已持久化的归属 ID，在列表 RPC 中加入可选 Workspace ID，保留现有作用域。前端复用 Host 目录和 Combobox，以独立的上下文筛选组件/模型承载候选项、名称显示和 Project 切换逻辑。

**Tech Stack:** TypeScript, Zod, React Native Web, TanStack Query, Vitest, Playwright.

## 1. 服务端与协议

- [x] 为协议解析新增 Workspace 筛选测试，运行并确认现有实现丢失字段。
- [x] 为真实文件存储新增全局 Project 筛选、Workspace 单独筛选、组合条件分页、无 Workspace 记录兼容测试。
- [x] 为 Session 新增全局 Project/Workspace 透传和 Project 作用域限制测试。
- [x] 在 `packages/protocol/src/security/request-history-rpc-schemas.ts` 增加 `workspaceId: z.string().trim().min(1).optional()`。
- [x] 在 `security-request-history-store.ts` 的 Query 加入可选 `workspaceId`；分页前按两个 ID 精确过滤。
- [x] 在 `security-request-history-session.ts` 的 handleList 保留全局可选 `projectId`、转发 `workspaceId`；保持 handleDelete 和 Project 作用域验证。
- [x] 重建协议声明和生成校验器，运行对应的聚焦测试。
- [x] 新增可选能力标识 `securityRequestHistoryContextFilters`，防止旧 Host 静默忽略筛选条件。

## 2. SDK 与查询缓存

- [x] 增加 SDK 请求字段透传测试及不同 Workspace 的缓存键隔离测试。
- [x] 在 `packages/client/src/daemon-client.ts` 的列表请求中转发可选 `workspaceId`。
- [x] 在 App 的 `security-request-history-model.ts` Query 和缓存键中加入 Workspace ID。
- [x] 在 `use-security-request-history-page.ts` 转发 Workspace 筛选。
- [x] 运行 SDK 和 App 模型聚焦测试。

## 3. 页面与交互

- [x] 创建上下文筛选模型及同行测试，验证当前 Host 目录候选项、Project 联动、未知 ID 回退和名称显示。
- [x] 创建上下文筛选组件，复用可搜索 Combobox；Project 页固定当前 Project，Workspace 可输入 ID。
- [x] History 页将上下文选择与原有条件共同提交；查询回到第一页并清空选中记录。
- [x] 列表显示 Workspace 名称/ID；保持现有顶部返回箭头和批量删除反馈。
- [x] 浏览器验证单独与组合筛选、Project 切换清空 Workspace、清除条件、分页保留条件及固定 Project。

## 4. 整合与验证

- [x] 更新 `docs/extension-development-standard.md` 的功能库存。
- [x] 完成代码审阅，确认测试覆盖实际用户行为和真实文件/RPC 数据。
- [x] 将隔离工作区改动整合回 `feature_paseo`，保留无关的未跟踪技能目录。
- [x] 对修改文件运行格式、lint、相关类型检查和文件预算/overlay 检查。
- [x] 记录实际结果与环境限制。本请求不包含再次打包或发布。

## 验证记录

- 聚焦测试 45 项通过：协议 7、真实文件 Store/Session 18、SDK 1、App 模型 13、Chromium 交互 6。
- 独立真实 WebSocket 经 SDK、协议解析、Session、磁盘历史 Store 完成 7 次查询验证，初始文件包含 6 条记录；覆盖单独筛选、组合分页、已删除归属与 Project 作用域限制。
- 主工作区协议/SDK 构建成功，App、Server、Client、Protocol 类型检查通过；所有修改文件格式及 lint 通过。
- 同行审阅提出的旧 Host 能力兼容问题已修复，并增加旧 Host 界面回归测试。
- Overlay 为 0。固定基线冲突文件数维持 265→265，没有新增冲突路径；预算检查仍因分支原有数量超过 264 的迁移上限而失败，未修改上限。
- 改动已整合主工作区，保留无关未跟踪技能。

## 后续 Mac 测试版构建验证

- 用户后续要求编译、安装 Mac 测试版、重启 daemon 并提交代码。
- 全仓类型检查、修改文件的格式/lint 和 45 项聚焦测试通过。全仓 lint 仍有分享页面及未跟踪结算技能的存量错误。
- Apple Silicon 测试版编译及本地打包完成，发布显式禁用。新包包含前端筛选和 daemon 能力标识，macOS 签名检查通过。
- 从新构建目录完成真实 Electron、daemon 冷启动、CLI 状态和终端 Hook 验证。
- 安装到 `/Applications/Paseo-Feishu-Test.app` 仍被当前执行器沙箱拒绝；核心包与旧备份一致，现用 daemon 保留待安装成功后切换。
