# CAD-09／CAD-13 Windows 设备路径回归

作者：wwj。对应独立 QA 报告 `C:/Users/drem/.codex/tmp/cad-journal-recovery-qa-20261210.md` 中的 QA-J01。

- 修复前，用 Node 24.22.3 执行独立 QA 探针，输出 `PATH_RESERVED_DEVICE_ACCEPTED true`，且日志解析成功。新增测试在正式 IPC 的保存和日志读取两个入口均复现，5 项中 2 项失败。单独的 PowerShell 内联探针因引号转义失败，复现证据来自独立 QA 探针和测试。
- `apps/desktop/src/cad-drawing-journal.ts` 的共享校验按 Win32 命名规则逐个检查盘符或 UNC 根目录下的文件和目录段，拒绝保留设备名、大小写和带扩展名变体，以及文件或目录名末尾的空格和点。`.`、`..` 路径标记和 UNC 根保留原有语义。[Microsoft Win32 命名规则](https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file)
- `cad-drawing-journal.spec.ts` 验证保存入口返回 `invalid_cad_save_path`、执行器调用数为零、原日志未改写，日志恢复返回 `invalid_cad_journal`。正常中文名、盘符绝对路径、UNC 和版本 1 历史草稿均能读取。`cad-drawing-save.spec.tsx` 验证真实 preload 和卡片显示保存错误，任务仍待保存。

```powershell
$node = 'C:/Users/drem/AppData/Local/npm-cache/_npx/c9870267d9e0f935/node_modules/node/bin/node.exe'
& $node --version
# 以下独立 QA 探针用于修复前复现，内含接受保留名称的旧断言。
& $node --import tsx C:/Users/drem/.codex/tmp/cad-journal-independent-20261210.ts
& $node node_modules/vitest/vitest.mjs run apps/desktop/tests/cad-drawing-journal.spec.ts apps/desktop/tests/cad-drawing-save.spec.tsx apps/desktop/tests/cad-drawing-session.spec.ts apps/desktop/tests/preload-app.spec.ts
& $node node_modules/typescript/bin/tsc --noEmit -p apps/desktop/tsconfig.host.json
& $node node_modules/typescript/bin/tsc --noEmit -p apps/desktop/tsconfig.client.json
```

修复后，4 个测试文件共 40 项通过，桌面 Host 和 Client 类型检查均退出 0。系统保存对话框、真实 CAD 执行器和候选 CAD 的原生 DWG 仍待独立 QA 验收。本轮未操作数据库、部署或合并。
