# 通用模型源（Model Sources）与模型别名设计

## 背景

Paseo 的 Provider 模型列表由运行时发现与配置叠加（`models` / `additionalModels`）合并而成。
内置网关（如 Ferry）会频繁上架、下架模型并调整上下文与推理档，当前只能人工同步配置与
改绑 agent，已连续多轮手工迁移。需要把模型目录同步做成通用能力：

- 定期从用户指定的 URL 拉取模型数据，任意 HTTP 代理均可接入；
- 复用现有重命名（`modelLabels`）、隐藏（`excludedModels`）能力；
- 对已绑到下架模型的 agent 提供运行时别名兜底与可选的批量改写。

## 目标与非目标

目标：

1. `agents.providers.<providerId>.modelSources` 配置多个 HTTP 模型源，按间隔定时拉取并缓存。
2. 支持 `ferry`、`openai`、`custom` 三种解析格式；`custom` 通过字段映射配置适配任意 JSON。
3. 源模型作为目录叠加层进入现有合并管线，用户手工配置优先，用户改名/隐藏不被同步覆盖。
4. `agents.providers.<providerId>.modelAliases` 在会话创建/恢复/发 turn 时映射旧模型 ID，
   不改写 agent 持久化文件；提供「一键改写」活跃 agent 绑定的 RPC。
5. 提供同步状态查询与立即同步 RPC，以及模型管理界面中的模型源管理入口。

非目标：

- 不做协议转换或反向代理（由既有模型聚合代理 / 外部网关负责）。
- 不自动猜测并写入别名；建议只展示，确认后才生效。
- 不迁移归档 agent 的落盘绑定（运行时别名已能兜底）。
- 首期不为每个 Provider 定制解析器；通用机制先服务 codex。

## 配置

在 `ProviderOverrideSchema`（`packages/protocol/src/provider-config.ts`）新增可选字段，保持旧客户端兼容。

```jsonc
"agents": {
  "providers": {
    "codex": {
      "modelSources": [{
        "id": "ferry",
        "enabled": true,
        "url": "http://127.0.0.1:8790/_ferry/models",
        "format": "ferry",             // ferry | openai | custom
        "refreshIntervalMinutes": 1440, // 最小 5
        "headers": { "x-ferry-token": "${FERRY_TOKEN}" },
        "mapping": {                    // format=custom 时使用
          "items": "",
          "id": "codex",
          "label": "name",
          "contextWindow": "context",
          "efforts": "efforts",
          "hidden": "hidden"
        },
        "labelPrefix": "Ferry "
      }],
      "modelAliases": {
        "ferry-gpt-5-6-sol-max": "ferry-gpt-6-1-sol-max"
      }
    }
  }
}
```

- `headers` 值支持 `${ENV_NAME}` 环境变量展开。
- `format: "ferry"` 时若未显式提供 `x-ferry-token`，同步前通过 `ferry status --json`
  读取 `daemon.runtime.token` 并在内存注入，不写入配置文件。
- 未配置任何 `modelSources` 时行为与现状完全一致；不自动为所有仓库写入默认源。

## 解析规则

统一输出 `ProviderProfileModel` 形态（`id`、`label`、`description?`、`thinkingOptions?`、`hidden?`）。

- `ferry`：顶层数组；`codex` 为模型 ID，`name` 为名称，`context` 为上下文，`efforts` 为
  推理档（`low/medium/high/xhigh/max` 映射为 thinkingOptions，`xhigh` 或 `max` 为默认，缺省时
  按现有约定取最高档），`hidden` 为隐藏标记；无 `codex` 字段的条目跳过。
- `openai`：`{ data: [{ id }] }`；label 由 `labelPrefix + id` 生成。
- `custom`：`mapping.items` 为可选点分路径（如 `data.models`），其余字段为相对条目路径。
  `mapping.efforts` 可指向字符串数组；`mapping.hidden` 可为布尔值。
- 无效 JSON、HTTP 非 2xx、超时（默认 10s）、响应超过 1 MiB：同步失败，保留上次成功缓存。
- `labelPrefix` 加在最终 label 前（避免重复前缀）。

## 存储与缓存

- 缓存路径：`$PASEO_HOME/model-sources/<providerId>/<sourceId>.json`，0600 权限、原子写入。
- 缓存结构：`{ sourceId, providerId, url, format, fetchedAt, ok, error?, models: [...] }`。
- 启动时读取缓存供目录合并使用；拉取失败时更新 `ok/error` 但保留 `models`。
- 缓存不是用户配置，不得写回 `config.json`。

## 合并与重命名

- 在 Provider 模型快照生成处，将启用源的最新缓存模型作为叠加层，优先级：
  用户配置 `models` / `additionalModels`（含 `modelLabels` 覆盖面）> 源模型 > 运行时发现。
- 同一 ID 去重；源模型的 `hidden` 条目默认不加入可见列表（除非用户通过 `shownModels`
  显式选择，若现有机制允许）。
- 合并后统一经过 `applyProviderModelManagement`，因此 `modelLabels` 改名、`excludedModels`
  隐藏、`selectable` 等现有行为继续生效，同步不会覆盖用户已做的重命名。
- 配置变更（`paseo reload` 或 UI 修改）后，下一轮快照即使用新源配置；无需重启 daemon。

## 同步调度与 RPC

- 启动后首次同步延迟约 3 秒执行；之后按每个源 `refreshIntervalMinutes`（默认 1440 分钟，
  最小 5 分钟）定时执行。定时器 `unref()` 不得阻止进程退出。
- 配置热更新后重新计算定时器；禁用或删除的源从调度与合并中移除（缓存可保留）。
- 新 RPC（点分命名，`daemon.manage` 权限，带能力门控 `modelSources`）：
  - `provider.model_sources.status.request/response`：返回各源配置、最近同步时间、`ok/error`、
    模型数、缓存是否过期、受影响 agent 数。
  - `provider.model_sources.sync.request/response`：按 `sourceId` 立即同步（缺省全部）。
- 同步报告：`added`、`removed`、`updated`（label/context/efforts 变化）、`affectedAgents`
  （活跃/归档计数）与 `aliasSuggestions`。日志记录 `sourceId/provider/added/removed/error`。

## 别名解析与一键改写

- `modelAliases` 为 `旧ID → 新ID` 映射，仅作用于对应 Provider。
- 运行时解析位置：
  - 会话创建/恢复进入 Provider 前：将 `config.model` 按别名映射；
  - codex 构造 turn 参数与模型解析时（`resolveModelAndThinking` / `buildTurnStartParams`）：
    对内存中的 `this.config.model` 别名映射一次，保证已运行会话也能使用新模型。
- 映射只改本次执行使用的模型 ID；agent 落盘与历史记录保持原值，归档 agent 同样生效。
- 目标 ID 不存在于当前目录时，不静默映射并在同步报告中标出 fallback 缺失。
- 一键改写：`provider.model_sources.rewrite_agents.request/response`，入参为别名对或全部
  受影响映射，遍历活跃 agent 调用 `setAgentModel` 等价逻辑；归档 agent 跳过并报告数量。
  写入前先落备份或依赖现有 agent 存储原子写。

## 安全与兼容

- 仅允许 `http:` / `https:` URL；请求带总超时与 1 MiB 响应上限；不跟随非 http(s) 协议。
- 源配置与别名配置为可选字段，旧客户端解析新配置时忽略未知字段；新客户端连接旧 daemon 时
  以服务端能力门控决定是否显示入口。
- 不把 URL 中可能存在的凭据写入日志；header 值不回显到状态 RPC（只返回是否配置）。

## 测试范围

- 解析器：ferry / openai / custom 字段映射、缺字段、无效 JSON、hidden、labelPrefix。
- 缓存：原子写、失败保留旧模型、过期标记、权限。
- 合并：优先级、去重、`modelLabels` 改名不被覆盖、`excludedModels` 生效。
- 别名解析：命中、未命中、链式映射防护（单跳即可）、目标缺失报告。
- 同步服务：假定时器与模拟 HTTP，启动同步、间隔刷新、立即同步、失败报告。
- 协议：新字段向后兼容、能力门控、权限表。
- App：模型源表单校验、状态/错误展示、立即同步、窄屏布局（若实现界面）。
