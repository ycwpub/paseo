# 项目归档与删除 Implementation Plan

**Goal:** 将移除项目拆分为归档和不可恢复的删除，历史页提供项目记录与撤销归档。

**Architecture:** 项目归档保留 managed storage，归档所属活动工作区与 Agent，停止终端。项目恢复只恢复同一次项目归档涉及的工作区；此前单独归档的工作区保持归档。删除停止全部关联运行资源，移除全部工作区记录、Agent 历史及项目托管目录，最后移除项目记录。已有 `project.remove` 保留删除语义，新归档协议由 `projectLifecycle` capability 门控。

**Tech Stack:** TypeScript、Zod、FileBacked registries、DaemonClient、React Native、Vitest、Chromium。

用户已授权“合理则落地”；直接实施，不提交、不安装、不重启共享 daemon。验证只使用隔离 home 与测试资源。

- [x] 后端与协议：先增加真实落盘测试，验证归档保留字节、恢复范围和删除停止及清理；确认失败后实现。暴露 `archiveProject(projectId)`、`restoreProject(projectId)`，返回成功或错误。项目 wire 新增 optional nullable 归档字段。
- [x] 界面：侧栏及项目页拆分归档/删除按钮；删除确认提示关联 Agent、终端及 `~/.paseo/projects/<projectId>` 内容不可恢复。历史页列出归档项目（含空项目），允许查看历史、撤销归档与删除。所有操作从同一个 capability boundary 获取就绪状态。
- [x] 集成：检查跨客户端广播、归档和恢复并发、删除后历史消失；真实隔离 daemon/RPC 与 Chromium 验证。已有未提交工具/Bash Agent 改动保持。
- [x] 验证与文档：定向测试、相关包类型检查、npm format/lint、文件预算；登记产品扩展说明与运行证据。
