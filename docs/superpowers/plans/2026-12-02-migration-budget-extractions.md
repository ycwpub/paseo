# 冻结上游文件预算的抽离证据

独立只读核验使用 HEAD d13b839ceeb79207edd924ea2f58675f7ae2ba36 和固定 upstream
463415ae846cbcfef0df691e413a1a73a9213757。基线270，U2a2后最近完整测量273，
硬上限264。以下候选均未实施，最终全部接线后须重测。没有修改checker。

## 已核验的可行测试抽离

1. app/src/runtime/host-runtime.test.ts（+55/-0）：新增 relay→direct 的 connection epoch
   回归及 transport fixture 可以移至独立 `host-runtime.transport-regressions.test.ts`，
   保持实际 HostRuntimeController 边界与完整 transport listener fixture。
   原始测试文件恢复上游同一 blob，既有 fake 缺少可选 subscribe 仍被生产代码支持。
2. server/src/server/agent/providers/opencode-server-manager.test.ts（+19/-2）：
   last release failed shutdown / generation cleanup 回归及 spyable stopChild fixture
   可以移至 `opencode/server-manager.shutdown-regressions.test.ts`；
   原始 inline successful terminator 恢复上游，新增测试继续验证首次 kill-timeout、
   第二次成功关闭及 managed registry/port/process lifecycle。

各抽离后同时运行原测试和新测试，确保原文件 blob 与固定上游相同。
两项合计仅可减少 2（270→268），不能把它们记为已经满足 264。
文件名按职责命名，不新增 feature-paseo overlay 或导入原测试文件来共享 fixture。

## 已否定的捷径

agent-manager.test.ts、codex-app-server-agent.test.ts 混有必须保留的现有行为变化；
opencode-agent.test.ts 是 AbortSignal 参数断言更新；
client/index.test.ts 是原 RPC defaults 的精确期望新增字段；
providers-section.test.tsx 仅 fixture 整合；settings storage/migrations 测试更新
queue 行为。直接恢复这些文件会删除有价值覆盖或使正确产品行为测试失败，
不能据此获得预算额度。

## 剩余执行

迁移模块完成后，单写入者先实施上述两项并定向验证，再对至少四个相关共享源文件
执行真正的职责抽离与入口收敛。最终用完整 dirty-budget runner 重新测量；
实际最终内容可能引入额外共享接线文件，因此最终缺口按实际计数，不能固定假定四个。
新增协议、Provider、App 业务尽量放 feature-owned 模块，共享入口薄接线。

U2a2 完成后的完整工作树实测为273/100，硬上限仍264；
日志 `/tmp/paseo-botmux-u2a2-dirty-budget.log`。
新增薄接线不一定满足固定classifier的豁免，不能仅按行数声称已减少冲突文件。
此前两项测试抽离若完成只能将本次实际值降到271；
当前至少还需7项真实source职责抽离，最终缺口随全部产品接线重新测量。

## 已核验的新source候选

只读候选形状已由未修改的classifier在内存中核验，尚未执行或通过语义回归。

| 原共享source                                   | 现有diff | proposed thin形状             | 保留的行为/契约                   |
| ---------------------------------------------- | -------- | ----------------------------- | --------------------------------- |
| app/screens/workspace/workspace-route-state.ts | +12/-0   | +1/-0，owned helper再导出     | descriptor存在且连接ready时mount  |
| app/agent-stream/history-start-pagination.ts   | +27/-0   | +1/-0，owned completion再导出 | stale请求拒绝/快完成latch/进展    |
| app/desktop/host.ts                            | +5/-0    | +1/-0，owned接口扩展导入      | 可选prepareEgress bridge契约      |
| app/data/query.ts                              | +19/-0   | +3/-0，owned hooks安装与导出  | 原replica factory与always/零stale |
| app/components/ui/text-input/types.ts          | +7/-1    | +1/-0，owned接口扩展导入      | controlled value/IME/style契约    |

以上路径以 `packages/` 为前缀、App路径以 `src/` 为前缀。
五项与两个测试抽离只可将273降到266，不能宣称满足264。
text-input已有native回归并未验证controlled/IME，需要对应行为回归。

未采用两个仅语法可行的候选：sidebar菜单依赖刻意单行JSX才能满足4行，
不以格式技巧换取豁免；timeline store依赖prototype动态安装及全量复制rows，
会改变职责/性能和状态操作方式，不为文件预算引入这些代价。
继续核验此前筛选范围之外的大块pure-add source和可分离类型契约。

独立只读复核另外找到 `app/src/desktop/browser/resident-webviews.ts`：
将 `prepareBrowserWorkspaceEgress` 迁入独立 `workspace-egress.ts`，原文件恢复固定上游
加一行再导出，classifier 对完整候选形状返回 true；原 guard 签名恢复，交叉类型收窄
仅保留在新模块。迁移后必须验证 bridge 缺失/无效、prepareEgress 缺省、参数透传、
partition 与 registration 函数身份、错误透传和默认 host/public export。
尚未执行，此项只能再减少1，使上述候选合计273→265，仍超264且没有余量。

此次 >45 行纯新增共享源文件集合仅有 CLI hooks 与 schedule/schema；
两者即使最小两行 runtime body 接线也被固定 classifier 拒绝，
不能用 interface augmentation 删除实际命令派发或字段行为。
没有找到第二个安全候选。最终所有能力接线完成后继续按实际缺口处理，
不修改冻结 checker，也不以缩写或动态原型安装换取计数。

后续针对不超过45行的纯新增共享文件找到额外 export 职责候选：
`packages/relay/src/index.ts` 当前仅追加 local-server 的1个运行时和7个类型导出。
将这组精确导出放入新 `local-server-exports.ts`，原入口恢复完整上游内容，
尾部一行 `export * from "./local-server-exports.js";`。固定 classifier 对完整候选
返回 true，日志 `/tmp/paseo-botmux-relay-budget-candidate.log`。该方式保留原导出名称
和模块求值顺序，无运行时注册或原型变更；执行后需要 relay build 与实际入口
导出验证。尚未执行，此项可再减少1，使已核验候选合计273→264；
后续源码接线仍可能增加实际计数，最终缺口必须重测。

最终单写入者任务已整理为
`/tmp/paseo-botmux-budget-extractions-implementation-task.txt`，
包含九项候选的准确职责、被拒绝捷径、行为验证及最终checker闭环。
必须在功能接线完成后执行；准备任务文件不代表任何预算额度已经取得。
