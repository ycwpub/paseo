# 工具调用请求历史：Project 与 Workspace 筛选

在现有工具调用请求历史查询条件中增加可搜索的 Project 和 Workspace 选择框，复用记录中已保存的 `projectId`、`workspaceId`，不迁移历史数据。

- Host 全局页默认查询全部 Project、全部 Workspace，可单独筛选 Workspace，也可组合 Project、Workspace、请求类型及时间范围。
- Project 页固定当前 Project，只允许选择该 Project 的 Workspace；不能切换至其他项目。
- 候选项来自当前 Host 的 Project/Workspace 目录，显示名称和 ID；支持输入 ID 查询已删除或不在目录中的历史归属。
- 更换 Project 时清空 Workspace；点击查询后提交所有条件并回到第一页，清空已选历史记录。刷新、分页和修改每页条数始终使用已提交的条件。
- 服务端在分页和类型汇总之前执行 Project、Workspace 的精确 ID 过滤。全局查询的 `projectId` 是筛选条件；Project 作用域仍验证当前项目。
- 列表显示 Workspace 归属，已删除或未知 Workspace 使用记录中的 ID。没有 Workspace 的历史记录保留在全部 Workspace 查询中。
- 新增可选 RPC 查询字段 `workspaceId`，贯通协议、SDK、Session 和存储。删除仍按现有作用域与记录 ID 执行。
- Host 通过可选能力 `securityRequestHistoryContextFilters` 声明支持新筛选；旧 Host 保留原历史查询并提示升级，隐藏 Project/Workspace 选择器，避免静默忽略条件。

验证协议解析、SDK 透传、真实文件存储组合筛选及分页、Session 作用域、缓存键隔离与浏览器交互。所有临时数据库、浏览器产物与缓存放在工作区外。

浏览器集成测试位于 `packages/app/e2e/security-request-history/`，使用真实页面、查询 Hook、缓存、选择器和分页组件，仅适配 Host 目录/客户端及原生样式环境。运行：

```bash
cd packages/app
npx vitest run --config vitest.security-history.config.ts --bail=1
```

独立配置只预打包浏览器依赖，避免扫描已被适配的 Host 模块所引用的 Expo 原生依赖；不改动默认测试配置。
