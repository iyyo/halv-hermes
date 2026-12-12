# CAD-02/03 只读发现与握手开发自验

作者 wwj。依据需求 1.1 及 `C:/Users/drem/.codex/tmp/cad-native-qa-task-e5a8174ebe57.md`。

- `apps/desktop/src/cad-windows-discovery.ts` 读 HKLM Autodesk AutoCAD 的 64/32 位注册表，按安装记录读取 `acad.exe` 的文件版本、PE 位数和 Authenticode 状态。出版者要求有效签名和 Autodesk 组织名。失败显示原签名状态，或文件缺失、验证失败。扫描使用系统 PowerShell，设超时及输出上限。输出仅含诊断字段。
- `apps/desktop/src/cad-native-readiness.ts` 定义当前用户限定、经原生可信适配器验证的传输接口。只读 hello 校验随机挑战、产品、版本、对端 PID、插件构建、连接 ID、协议版本。断连通知清空诊断状态，切换使旧握手失效。此次以替身传输验证，尚未编写或挂载生产 Windows 管道服务端与 ACL/对端验证适配器。
- `apps/desktop/src/main.ts`、`cad-drawing-ipc.ts` 和 `client/cad-drawing-panel.tsx` 从现有受信窗口 IPC 读取诊断并支持重查，使用现有事件传递连接状态变化。握手只提供诊断，`CadNativeReadiness.current()` 始终未就绪，绘图创建门控关闭。
- `apps/desktop/tests/cad-native-readiness.spec.ts` 和 `cad-drawing-panel.spec.tsx` 验证诊断、重查、身份及协议错误、失效通知、迟到握手和任务门控。

## 复测

在仓库根目录，把 Node 24.22.3 的目录放在 `PATH` 首位。

```powershell
node --import tsx/esm --input-type=module -e "import { discoverWindowsCad } from './apps/desktop/src/cad-windows-discovery.ts'; console.log(await discoverWindowsCad());"
node node_modules/typescript/bin/tsc -b apps/desktop/tsconfig.host.json
node node_modules/vitest/vitest.mjs run apps/desktop/tests/cad-native-readiness.spec.ts apps/desktop/tests/cad-drawing-panel.spec.tsx apps/desktop/tests/cad-drawing-save.spec.tsx
pnpm --filter @deepseek-ai/dsh-desktop run bundle
```

真实 Windows 扫描返回一个候选 `AutoCAD R25.1 (ACAD-9101:804)`，版本 `R25.1.60.0.0`、64 位、`HashMismatch`、出版者校验失败。未启动 CAD、未读写图纸、未修改后台。未实测签名有效的 2016/2020。生产插件签名、仅限当前用户的管道 ACL 及对端校验、许可、独立试画和真实 Electron 工作区视觉验收仍待完成。面板本轮通过 DOM 回归检查。

首次类型构建报两个 TS2322，修正可清空的连接状态字段后，Node 24.22.3 下桌面 Host 类型构建、桌面 bundle 与 3 个测试文件共 9 例通过。
