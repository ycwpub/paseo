# Linux helper 按需安装 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** 用户在所选 Linux Host 的外部代理页面安装 helper，按需完成 sudo 授权；普通 CLI 安装不申请管理员权限。

**Architecture:** 服务端集中拥有 helper 的状态发现、编译、特权安装事务和短生命周期授权 PTY。协议和 UI 仅负责显示状态、发起/取消和专用终端交互，不接受任意 root 命令或目标路径。helper 安装后动态解析固定路径，现有执行边界继续注入子进程环境；不自动开启代理。

**Tech Stack:** TypeScript、Node.js/node-pty、Zod RPC、React Native/Expo、现有 Linux C helper。

设计依据：`/Users/bytedance/paseo/helper-install-button-design.md`。用户已要求先落实 Linux；Mac 不在本次范围。

## Task 1：资源、路径发现和安装事务

**Files:**

- 新增：`packages/server/src/server/project-call-permissions/helper-install/paths.ts`、`paths.test.ts`
- 新增：同目录 `installer.ts`、`installer.test.ts`、`resources/`。
- 新增：`packages/server/scripts/stage-linux-helper.mjs` 及其聚焦测试。
- 修改：`packages/server/package.json` build 资源复制、`packages/desktop/electron-builder.yml`。
- 修改：`linux-project-network-isolation-adapter.ts` 和现有 capability-regressions 测试。
- 修改：`packages/desktop/src/system/linux-network-helper-packaging.capability-regressions.test.ts`。

- [x] 写路径和权限回归：显式路径优先；无配置查找固定路径及历史桌面路径；不存在、符号链接、非 root 属主、父目录可写、无 setuid 均不可用。
- [x] 运行上述具体测试文件，确认新增预期失败，再实现路径解析。目标路径：
  ```ts
  export const SYSTEM_HELPER_PATH = "/usr/local/libexec/paseo/paseo-network-helper";
  ```
- [x] 安装资源从唯一现有 C 源码复制到 server dist；包内携带源码，不在 npm 安装时编译/提权。移除 deb/rpm afterInstall 设权接线；普通桌面资源仍可打包。
- [x] 编译使用私有临时目录、已有编译加固参数；捕获限长诊断，拒绝不支持平台/架构，缺少编译器返回可操作错误。
- [x] 固定 root 安装事务验证所有父路径、不接受用户可控安装目标；把产物复制到 root 临时位置并校验摘要，设 root:root/4755，再原子替换。失败保留原可用 helper；支持无密码 sudo 和交互 sudo；只在点击安装后执行。
- [x] 验证 helper 普通用户 `--status-json` 及实际 namespace 执行能力。授权只证明用户允许，不作为安装成功依据。
- [x] adapter 动态调用路径解析器；保留现有传入 helperPath 的测试接口，安装完成后无需重启 daemon。

## Task 2：安装服务、专用授权通道和 RPC

**Files:**

- 新增：`helper-install/service.ts`、`service.test.ts`、`session.ts`、`session.test.ts`。
- 新增：`packages/protocol/src/security/helper-install-rpc-schemas.ts` 和测试。
- 新增：`packages/client/src/helper-install-client.ts` 和测试。
- 最小接线：protocol `messages.ts`、Session、websocket-server capability、DaemonClient、bootstrap 如确有需要。

- [x] 定义状态和返回类型；协议采用新增可选能力 `linuxHelperInstall`，请求使用 `security.helper.*.request/response`。平台和安装状态通过 `supported`、`ready` 表示，任务阶段为：
  ```ts
  type HelperInstallPhase =
    | "preparing"
    | "awaiting_authorization"
    | "installing"
    | "succeeded"
    | "failed"
    | "cancelled";
  ```
- [x] 状态必须来自目标 Host；只允许已有 Host 管理权限的 Session 发起，不暴露给 Agent MCP 自动执行。
- [x] Host 同时最多一个安装任务，重复点击幂等；任务与发起 Session 绑定，授权流不可跨客户端读取或写入。
- [x] 专用 PTY 只运行固定 sudo 安装事务，不能进入通用交互 shell。输入只走终端传输，不使用密码表单，不记日志/录屏/回放；输出实时限流并限长，不持久化授权文本。
- [x] 任务超时、取消、断线清理 PTY 进程树和临时文件；终态短 TTL，输出不在后台无限保留。
- [x] 覆盖另一 Session 访问、重复请求、取消、超时、安装失败、无 sudo、密码交互、终态回收及无敏感数据日志。

## Task 3：Host 外部代理安装卡片

**Files:**

- 新增：`packages/app/src/screens/settings/security/helper-install-card.tsx`、`use-helper-install.ts` 和对应测试。
- 新增：专用授权终端组件及对应测试（优先复用底层 TerminalEmulator，不复用通用工作区终端存储）。
- 修改：`host-security-page.tsx`、仍可达的 `external-proxy-card.tsx`。

- [x] 展示状态、安装目标、安装/重试/取消/刷新按钮；不支持平台隐藏安装行为，旧 Host 提示升级。
- [x] 发起后显示所选 Host 名称及权限说明；sudo 需要密码时打开专用终端，用户输入后由目标 Host 验证。
- [x] 新 Host 已知 helper 未就绪时禁止从关闭状态开启；已有开启配置始终可关闭。旧 Host 保留既有能力路径，由任务执行边界验证。成功不自动开启，保留页面草稿。
- [x] 添加手动安装说明、编译器缺失引导及“新启动任务生效”提示；全部默认中文。
- [x] 聚焦测试覆盖成功、取消、失败重试、远端身份、断开、旧Host及不支持平台。

## Task 4：验证、文档与整合

**Files:** `docs/product-extensions/project-call-permissions.md`、`docs/extension-development-standard.md`。

- [x] 更新安装流程文档和分支功能清单；说明 deb/rpm 系统包安装自身仍受 OS 管理员权限约束。
- [x] 聚焦测试逐文件 `npx vitest run <file> --bail=1`，不跑全仓测试。
- [x] `npm run format:files -- <changed files>`；`npm run lint -- <changed source files>`；构建受影响 workspace 后 typecheck。
- [x] 检查 CLI tarball 包含 C 源码和安装资源，npm lifecycle 不包含 sudo/特权设权。
- [x] 在 Linux 隔离验证环境测试非特权安装拒绝、免密 sudo 安装及实际代理请求，并验证真实 PTY 无回显/取消。开发机采用免密 sudo，真实口令认证未实测；未部署到现有 daemon。
- [x] 先做需求符合性审查，再做代码质量/权限边界审查，修复重要问题后整合主工作区。
- [x] 保留用户现有修改，检查 upstream 文件预算不超过 264，overlay 为 0。不重启现有 daemon，不提交/打包部署产品，除非本轮后续明确要求。

验收记录：15 个聚焦测试文件共 97 项通过；受影响 workspace 构建和类型检查通过，定向 lint 无错误。
CLI 临时发布 dry-run 包含 C 源码和 Python 安装事务。真实 veLinux 验证使用私有 mount namespace
和 tmpfs，安装后证明 root:root/4755、独立 netns、完整降权、无附加组、no_new_privs、直接联网拒绝、
代理端实际收到请求及 PTY 不回显/取消退出；临时环境已清理。开发机免密 sudo，真实口令认证尚未实测。
