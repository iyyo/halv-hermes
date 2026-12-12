# CAD-13 日志校验与恢复验收

作者：wwj。需求基线为 `CAD-DEVELOPMENT-REQUIREMENTS.md` 1.1。输入为独立 QA 报告 `C:/Users/drem/.codex/tmp/cad-final-save-qa-20261210.md`。

## 变更清单

- `cad-drawing-journal.ts` 和 `cad-drawing-session.ts`。从会话 IPC 选定的 SHA-256 文件名读取原始日志，拒绝无效 UTF-8、JSON、版本、事件序列、状态转换、批次数据及不安全 DWG 路径。兼容版本 1 中缺少派发标记的历史草稿，草稿身份不明确时继续待核对。写入失败保留原日志，清理本次临时文件。
- `cad-drawing-ipc.ts`、`cad-drawing-save.ts` 和 `cad-drawing-task.ts`。日志先记录批次或保存请求，再允许执行。保存携带原连接身份，进程内跟踪超时后尚未结束的执行器。重启后只有可信执行器能验证旧保存已停止并提供结果。连接切换、缺回执、持久化失败或结果未知时继续待核对。恢复失败后可在同一任务重试。
- `cad-drawing-events.ts` 和 `client/cad-drawing-panel.tsx`。会话日志读取失败显示提示并停用任务入口；其它会话仍可使用。`cad-drawing-journal.spec.ts` 和 `cad-drawing-save.spec.tsx` 覆盖损坏输入、旧日志兼容、真实磁盘写入失败、连接切换、迟到回执及 preload 到面板的可见错误。

## 复测命令

```powershell
$node = 'C:/Users/drem/AppData/Local/npm-cache/_npx/c9870267d9e0f935/node_modules/node/bin/node.exe'
$pnpm = 'D:/node/node_modules/pnpm/bin/pnpm.mjs'
$env:Path = "$(Split-Path $node);$env:Path"
& $node $pnpm exec node -p 'JSON.stringify({version:process.version, executable:process.execPath})'
& $node $pnpm exec tsx -e 'console.log(JSON.stringify({version:process.version,executable:process.execPath}))'
& $node node_modules/vitest/vitest.mjs run apps/desktop/tests/cad-drawing-journal.spec.ts apps/desktop/tests/cad-drawing-save.spec.tsx apps/desktop/tests/cad-drawing-session.spec.ts apps/desktop/tests/cad-drawing-task.spec.ts apps/desktop/tests/cad-drawing-card.spec.tsx apps/desktop/tests/cad-drawing-panel.spec.tsx apps/desktop/tests/cad-management.spec.ts apps/desktop/tests/cad-model-provider.spec.ts apps/desktop/tests/preload-app.spec.ts
& $node node_modules/vitest/vitest.mjs run apps/desktop/tests/main-startup.spec.ts -t 'accepts product IPC only|persists opt-in update evidence'
& $node $pnpm run build:artifacts
& $node $pnpm run build:check
```

运行时探针中 `pnpm exec node` 与 `pnpm exec tsx` 均输出 v24.22.3 及同一缓存目录。通过 Win32 进程信息核对构建进程和运行中的子进程使用该路径。

最后一版验证结果为 CAD／preload 9 个文件 57 项通过（6.47 秒），主进程定向 2 项通过（1.77 秒，其余 189 项按过滤条件跳过）。`build:artifacts` 8 项通过（190.41 秒），`build:check` 的 Host 和 Client 两项通过（87.05 秒）。相关已跟踪文件 `git diff --check` 与手工核对新增文件均无空白错误。

首次开发验证暴露三项问题。Zod 的可选属性类型与 `exactOptionalPropertyTypes` 冲突，已修正边界类型。回放解析会改变配方字段顺序，导致既有重试误拒绝模型配方，已改为结构比较。面板用例用了当前测试环境未注册的断言，已替换为 DOM 文本断言。

## 独立 QA 剩余阻塞

- CAD-13 的日志、磁盘故障、连接切换、跨实例旧保存阻断均有替身证据。旧 CAD 实际仍在写时的跨进程验证、真实 CAD 忙／关闭／崩溃、保存标记读取与图元去重仍需真实桥接和候选 CAD。当前 `main.ts` 继续关闭生产就绪，尚未注入真实保存执行器或系统保存对话框。
- CAD-09 的真实权限拒绝、DWG 保存、重开编辑和文件夹打开仍需实机。安装、签名桥、OS 隔离和后台授权验证沿用独立 QA 的剩余项。本轮未操作生产或现有 MySQL，未部署或合并。
