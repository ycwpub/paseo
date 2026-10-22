# CLI Tool Catalog Implementation Plan

> **For agentic workers:** Execute inline with the repository's TDD and bounded verification rules. User has authorized the feature; use the established worktree and complete implementation before reporting back.

**Goal:** 在 Host 设置中查看内置和自定义 CLI 工具，并保证自定义目录里的工具可通过同一 CLI 入口调用。

**Status:** 已实现并整合主工作区。RPC Schema 与目录 Schema 合并在协议目录模块，
Session 的薄接线复用目录读取模块。聚焦测试、全仓类型检查、修改文件 lint、
真实隔离 daemon 的浏览器验证（含实际剪贴板内容及窄屏）通过；主工作区协议、
SDK、server 和 CLI 编译通过。冲突文件数保持 265，overlay 为 0。
未提交代码或重新打包安装桌面应用。

**Architecture:** 协议包提供工具 Schema 与内置元数据；服务端负责 Host 本地注册文件读取和只读 RPC；CLI 复用读取函数，前端只消费 Host 目录。运行自定义命令时使用 argv，不拼 shell。

**Tech Stack:** TypeScript, Zod, Commander, Node child_process/fs, React Native Web, TanStack Query, Vitest, Playwright.

## 文件职责

- 新建 `packages/protocol/src/tools/cli-tool-catalog.ts` / 同行 `.test.ts`：内置元数据、自定义配置及目录 Schema、目录构建纯函数。
- 新建 `packages/protocol/src/tools/cli-tool-catalog-rpc-schemas.ts` / 同行 `.test.ts`：列表 RPC。
- 修改 `packages/protocol/src/messages.ts`：请求/响应接线、可选能力。
- 新建 `packages/server/src/server/tools/cli-tool-catalog-store.ts` / 同行 `.test.ts`：读取 tools.json，错误保留内置目录。
- 新建 `packages/server/src/server/tools/cli-tool-catalog-session.ts` / 同行 `.test.ts`：只读响应。
- 修改 `packages/server/src/server/extension-exports.ts`：导出文件读取函数供 CLI 复用。
- 修改 `packages/server/src/server/session.ts`、`websocket-server.ts`：薄接线、能力暴露。
- 修改 `packages/cli/src/commands/tool/index.ts`，必要时提取 `custom-tool.ts` / `.test.ts`：列表输出、注册表驱动 built-in、custom argv 执行；保留 Python 文件与 stage 脚本。
- 新建 `packages/client/src/cli-tool-catalog-client.capability-regressions.test.ts`，修改 `daemon-client.ts`：SDK RPC。
- 新建 `packages/app/src/screens/settings/tools/tool-catalog-model.ts` / `.test.ts`、`tool-catalog-page.tsx`、`use-tool-catalog.ts`：过滤、查询、页面、复制。
- 新建 `packages/app/src/app/settings/hosts/[serverId]/tools.tsx`：使用 HostFeatureSectionRoute。
- 修改 `packages/app/src/utils/host-feature-routes.ts`：把 tools 变为真正 Host section，移除原 tools→mcp alias。
- 修改 `packages/app/src/screens/settings-screen.tsx`：工具入口、标题与页面渲染。
- 新建页面文案资源 `packages/app/src/i18n/resources/tool-catalog-settings.ts`，接入现有资源合并方式；如已有扩展文案边界可复用。
- 更新 `docs/product-extensions/builtin-tools.md`、`docs/extension-development-standard.md`。

## 1. Schema 与文件目录

- [ ] 创建目录测试，先验证未知字段、重复/保留 ID、空 executable 被拒绝。
- [ ] 定义 `CliToolDescriptor`，至少包含 id/name/description/source/command/usage/requirements；source 为 builtin 或 custom。
- [ ] 把 pull-master 的名称、介绍、参数声明及运行依赖移入内置元数据。DTO 的调用命令固定生成 `paseo tool ${id}`。
- [ ] 自定义注册 Schema 为 `{tools: CustomCliToolDefinition[]}`；name/description/usage/requirements 可设合理默认值，command 数组必须非空且 executable 非空。
- [ ] 实现文件读取 `readCliToolCatalog(paseoHome)`，返回 `{tools,configPath,configError}`。只在 ENOENT 时当空目录；JSON/Schema/权限错误显示诊断，保留内置条目。
- [ ] 真实临时文件测试修改文件后下一次读取更新，无配置文件时包含 pull-master，错误文件仍有 pull-master。

测试核心断言：

```ts
expect(readCliToolCatalog(home).tools).toEqual(
  expect.arrayContaining([expect.objectContaining({ id: "pull-master", source: "builtin" })]),
);
writeFileSync(
  join(home, "tools.json"),
  JSON.stringify({
    tools: [{ id: "hello", command: ["node", scriptPath] }],
  }),
);
expect(readCliToolCatalog(home).tools.find((tool) => tool.id === "hello")?.source).toBe("custom");
```

## 2. CLI

- [ ] 为 `paseo tool ls --json` 写真实 CLI 进程测试，验证目录中出现 built-in 与 fixture custom。
- [ ] tool 父命令支持 `--home <path>`；默认用 PASEO_HOME 或 homedir/.paseo，复用 server/extensions 文件读取函数。
- [ ] pull-master Commander 声明从 metadata 生成，处理函数与原有 Python spawn 行为一致。
- [ ] 添加隐藏 wildcard 子命令处理 custom；Commander 已实测 wildcard 的 `command.args` 包含未知工具名及尾随参数。
- [ ] 自定义执行查目录匹配 ID，启动 `spawn(command[0], [...command.slice(1), ...forwardedArgs], {stdio:"inherit"})`，退出码透传；spawn error 明确报告工具名和错误。
- [ ] 自定义带选项参数通过 `--` 分隔，确保根级 `--json` 不吞子工具参数；测试空格、特殊字符和退出码 7。
- [ ] 检查未知 ID、坏配置和命令不存在的清晰错误；不执行列表工具，不覆盖 built-in。
- [ ] 跑 CLI tool/index 原 9 项真实 Git/CLI 回归。

## 3. RPC 与 SDK

- [ ] 列表 Schema：

```ts
{ type: "cli_tools.list.request", requestId: z.string() }
{ type: "cli_tools.list.response", payload: {
  requestId: z.string(), tools: z.array(CliToolDescriptorSchema),
  configPath: z.string(), configError: z.string().nullable(), error: z.string().nullable(),
} }
```

- [ ] 连接 messages 请求/响应 union；新增 `features.cliToolCatalog?: boolean`，server_info 声明 true。
- [ ] Session 使用当前 `this.paseoHome` 创建目录 handler，列表响应读取该 Host 配置；异常返回 empty tools 和 error，与文件配置错误分开。
- [ ] SDK `listCliTools()` 使用 `sendNamespacedCorrelatedSessionRequest`；测试真实发出的请求和相关响应。
- [ ] 重建协议/SDK/server 声明和 AOT 校验器。只跑对应测试，不跑全仓 suites。

## 4. 页面与路由

- [ ] 新建 Host Tools 页：名称/说明/来源 badge/命令/用法/依赖，复制命令反馈，来源筛选与文本搜索，刷新。
- [ ] 模型 queryKey `["cli-tool-catalog",serverId]`，过滤覆盖名称、说明、命令；不同 Host 数据不能共享 placeholder。
- [ ] hook 调用当前 Host client，能力缺失显示升级提示，离线显示离线，配置错误仍显示内置工具并给出 configPath。
- [ ] tools.tsx 使用已有 HostFeatureSectionRoute；feature Host slug 增加 tools、移除 legacy alias；设置 sidebar 和 renderHostSettingsContent 薄接线。
- [ ] 测试新路由 tools 不再跳 MCP、Host 切换保留 tools section；核对任何原别名断言并更新用户要求改变的行为。
- [ ] 使用浏览器验证可见 pull-master 和自定义 fixture、来源搜索、复制反馈、空态、窄屏布局、Host 隔离。使用实际 RPC 目录数据完成端到端验证。

## 5. 整合与完成

- [ ] 同行只读审阅，修正确定问题；若使用审阅 subagent，先加载 requesting-code-review Skill。
- [ ] 更新内置工具文档：目录命令、自定义注册示例、argv 调用语义。同步功能库存及 skills/paseo/SKILL.md 的 tool 入口说明。
- [ ] npm scripts 执行修改文件格式/lint，全仓 typecheck；预算相对 fixed baseline 不增长，overlay0。现有 baseline 已265/264，不能提高上限。
- [ ] 把 worktree diff 整合主工作区，保留 `.agents/skills/life-settle-ai-assistant/` 未跟踪目录。
- [ ] 最终报告页面入口、custom 配置方式、真实验证结果。此次不自动提交、打包或重启正在使用的测试 daemon。
