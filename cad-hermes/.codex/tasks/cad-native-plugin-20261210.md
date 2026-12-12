# CAD 原生插件产品链独立 QA

作者 wwj，2026-12-11，task_bbb2e89605d5。业务源码只读，未启动 CAD、导入证书或操作图纸。

## 结论

当前源码链路将签名 Windows 发布构建中的 CadBridge.dll 作为 `resources/halv/cad-bridge/CadBridge.dll` 随安装资源交付，并由 afterSign 的递归 PE 签名流程覆盖。运行时从 Electron resources 和 userData 自动定位，不依赖普通用户设置 CAD 环境变量。正式安装包产物未在本轮实际构建或安装，故资源及签名链结论是配置和 hook fixture 证据，非实装包逐文件验收。

安装后 helper 用桌面可执行文件签名证书的 DER SHA-256 作为插件 signer pin，再要求插件签名有效且 signer 一致；另检查 AutoCAD Authenticode 和固定 R25.1 产品版本。任一检查失败均不连接、不取得绘图就绪状态。当前 `D:\AutoCAD\AutoCAD 2026\acad.exe` 实测 `HashMismatch`，CadBridge.dll 实测 `NotSigned`，因此真实 NETLOAD 不可作为通过项。

## 产品链证据

- `apps/desktop/scripts/electron-builder-config.mjs:114` 指定 Release DLL 源路径。201 行仅在 `windowsSigner` 存在时加入 `extraResources`，目标为 `halv/cad-bridge/CadBridge.dll`。CAD managed release 检查要求 Windows、签名配置和发布 origin，缺失即拒绝配置。
- 同配置 `beforePack` 在签名模式读取 DLL，缺失即失败。`afterSign` 对 `context.appOutDir` 调 `signWindowsCode`。该函数经 `windowsRuntimeCode` 递归枚举目录中的有效 PE，签名未签名文件并校验签名及证书 thumbprint，覆盖 `resources/halv/cad-bridge/CadBridge.dll`。
- `apps/desktop/src/main.ts:555` 将 `app.isPackaged`、`process.resourcesPath`、`app.getPath('userData')`、`process.execPath` 注入 CadNativeHost。`cad-native-installation.ts` 从资源路径定位 DLL，在 userData 创建 `cad-bridge` 私有 root，并返回首次初始化标记。Host 自动调用 resolver 和 launch，未读取 CAD 专用环境变量。
- helper 在首次初始化时保护 root ACL，只允许当前用户；比较桌面 exe 与插件证书的 signer pin，要求 AutoCAD 有效 Autodesk 签名和 R25.1 版本。静态检查位置在 `apps/desktop/src/cad-native-windows.ts` 的 Get-SignerPin、Protect-NewRoot 和 executable signature/version 检查段。
- 测试 `windows-asar-unpack.spec.ts` 对实际 builder 配置检查 signed extraResource 的源/目标，并执行 afterPack/afterSign hook fixture。`cad-native-installation.spec.ts` 检查资源定位、首次/再次 root 初始化、缺 DLL、非 packaged 拒绝。fixture 不是已签名 release installer。

## 状态 UI 和失败关闭

CAD discovery 保留候选的 signature 状态及 publisherVerified。当前 acad.exe 的 HashMismatch 显示为签名未通过并阻断绘图。`cad-native-host.ts` 把签名、版本、启动及 probe 错误归类到状态；`cad-native-readiness.ts` 在握手或 probe 失败时清空连接，不授权写操作。`cad-drawing-native.tsx` 对常见失败给可操作文案和支持码；panel 的刷新/重试调用 refresh-native，绘图表单仍 disabled，直到 cadReady 成立。界面测试覆盖 HashMismatch、签名、版本、启动、握手、probe 等状态文案和禁用提交。

后续修复了启动诊断分类。45 秒启动期限触发时，`cad-native-launch.ts` 现在抛出稳定错误 `cad_native_startup_timeout`，Host 状态为 `startup_timeout`，面板显示 CAD-TIMEOUT 并允许重试；用户主动取消不会误报为超时。`cad_pipe_peer_rejected` 单独映射为 `pipe_peer_rejected`，面板显示 CAD-PEER。两类失败都不建立就绪状态，绘图仍关闭。

## 本轮验证

- Node 24.22.3 下执行八个关联测试文件，Windows builder/ASAR、installer packaging、安装定位、readiness、状态 UI、launch owner、transport、lifetime。结果 8 文件，64 项通过、2 项失败、3 项跳过。
- 两项失败均为 `cad-native-lifetime.spec.ts` attach false/throw。新 `CadNativeHost.connect()` 调 `this.native.clearFailure()`，该测试传入的 readiness 替身只实现 current/attach/disconnect，导致 `TypeError: this.native.clearFailure is not a function`，在 attach 场景前退出。测试 fixture 未随 Host API 更新，需修测试后重跑。
- Host/client `pnpm exec tsc -b apps/desktop/tsconfig.host.json apps/desktop/tsconfig.client.json --pretty false` 退出 0。
- 3 项 skip 都在 `windows-asar-unpack.spec.ts:382,390,401`，它们在 Windows 上跳过，因为测试依赖 Unix/POSIX 文件系统语义，适用于 Unix 文件系统上的运行。第 382 行验证 ASAR link 拒绝并创建符号链接，Windows 环境下该链接能力可能受权限限制；第 390 行验证归档记录与解包文件的可执行权限一致，使用 POSIX `chmod` 位；第 401 行验证组用户可执行位被归档保留，同样依赖 POSIX 模式位。Windows helper 签名拒绝测试及 launch-owner Windows 测试不属于这 3 项。
- 只读检查当前 `acad.exe` 返回 Authenticode `HashMismatch`，当前 CadBridge.dll 返回 `NotSigned`。未运行该 CAD 进程或改动证书。

## readiness 诊断复测

Host 会把专属启动 45 秒期限映射为 `startup_timeout`，pipe peer PID 不匹配映射为 `pipe_peer_rejected`。状态 UI 分别显示 CAD-TIMEOUT 和 CAD-PEER，可通过现有重试按钮再次连接；两种错误都保持 `cadReady=false`。生命周期 attach 测试替身补齐 `clearFailure`、`currentFailure` 和 `reportFailure`，并增加 Host 错误分类断言。

Node 24.22.3 复测命令：

```powershell
$env:PATH = 'D:\nvm\v24.22.3;' + $env:PATH
pnpm exec vitest run apps/desktop/tests/installer-packaging.spec.ts apps/desktop/tests/windows-asar-unpack.spec.ts apps/desktop/tests/cad-native-installation.spec.ts apps/desktop/tests/cad-native-readiness.spec.ts apps/desktop/tests/cad-drawing-panel.spec.tsx apps/desktop/tests/cad-native-launch-owner.spec.ts apps/desktop/tests/cad-native-transport.spec.ts apps/desktop/tests/cad-native-lifetime.spec.ts
pnpm exec tsc-compat -b apps/desktop/tsconfig.host.json apps/desktop/tsconfig.client.json --pretty false
```

Vitest 结果为 8 文件通过、70 项通过、3 项跳过；Host/Client 引用类型检查退出码为 0。3 项 skip 均由 `windows-asar-unpack.spec.ts` 对 `process.platform === 'win32'` 的条件产生，不是“Windows 专属跳过”：`rejects ASAR links` 要验证符号链接记录，Windows 创建此类链接可能需额外权限；`checks packed executable records and physical unpacked permissions` 用 POSIX `chmod` 位检查物理解包文件；`rejects group-only executable files whose ASAR record loses that permission` 检查 POSIX 组执行权限位。这些用例在非 Windows 平台运行。

## AutoCAD 安装与发布签名只读核查

2026-12-11 只读核查 Windows Autodesk 登记、D 盘安装目录、登记安装源、Autodesk ODIS 缓存及仓库签名配置，没有启动 AutoCAD 或安装器，没有执行修复，也没有操作 DWG。

- 卸载登记与 `HKLM\SOFTWARE\Autodesk\AutoCAD\R25.1` 指向 AutoCAD 2026 简体中文、版本 `25.1.60.0`，安装目录为 `D:\AutoCAD\AutoCAD 2026`，安装源登记为 `E:\百度网盘\CAD2026 V60\Setup`。该源目录存在已签名的 `Setup.exe`（版本 `2.13.0.9`，Authenticode `Valid`，签名者 Autodesk），同时其父目录存在独立 `Crack` 目录，因此只能确认有 Autodesk 签名的安装器文件，不能确认整套介质来自 Autodesk 官方渠道。
- 安装目录 `acad.exe` 版本 `R25.1.60.0.0`，Authenticode `HashMismatch`，SHA256 为 `C04DAC3E931AAF79C758D7A6FAC4703D0FEDF5A865BABF7DD809C1E98E28D5E4`。这证明文件内容不匹配其嵌入的 Autodesk Authenticode 摘要；本机没有第二份 `acad.exe` 或 Autodesk 官方逐文件哈希可确定差异来源和完整原版基线。ODIS 元数据仅含本机安装清单/版本映射，`C:\Autodesk\WI` 只发现其他 Autodesk 组件缓存，没有 CAD 主程序文件。
- Autodesk Access 的维护程序 `C:\Program Files\Autodesk\AdODIS\V1\Installer.exe` 存在，版本 `2.24.0.38`，Authenticode `Valid`；ODIS AutoCAD 产品卸载/维护登记和本机安装元数据也存在。它们提供维护入口，不证明当前主程序完整性，也没有实际打开该入口或执行维修。
- 正式 bridge DLL 构建产物存在，当前状态 `NotSigned`，SHA256 为 `B66CD77E61E32D2F88369FF37E38DE6D87BC645A05BA4DB2E211D3F8865B8548`。仓库 Windows 签名配置路径 `.env.windows`、`packaging/secrets/windows-signing.env`、本地 `windows-signing.env` 均不存在；`DSH_PACKAGING_CONFIG_DIR`、`DSH_PACKAGING_PRESET`、发布证书文件、SignTool、key container、Token PIN 和 supervised packaging run 环境变量均未配置。未发现匹配的 Windows packaging runner 进程、服务或计划任务，故本机不能完成正式签名构建。上述只记录配置存在性，不读取凭据内容。
- 产品链路已接入 `electron-builder`：签名发布配置将 `CadBridge.dll` 放入 `resources/halv/cad-bridge`，`beforePack` 缺文件即失败，`afterSign` 对完整 `appOutDir` 递归签名 PE 并校验当前发布证书 thumbprint。Autodesk 安装完整性应在应用启动自检中独立判定，签名/哈希不匹配时失败关闭并给出 Autodesk 官方安装或维护建议；发布 bridge 签名仍由产品发布环境负责，不要求最终用户配置证书。

后续实机验收需要从 Autodesk 可信渠道获取完整安装介质并核对其来源，对隔离安装副本完成文件完整性确认；在已授权的 Windows 发布 runner 上构建并通过签名 preflight，确认安装包内 `CadBridge.dll` 的发布签名；再仅在隔离 AutoCAD 实例和临时 DWG 上验证 NETLOAD、当前用户命名管道握手、probe 及 save/reopen。当前 Authenticode `HashMismatch` 仅能确认已安装文件与其内嵌签名摘要不一致，无法单凭本机 ODIS 清单证明原始字节或修改原因。

## 待实机验收

需有效签名的 Release CadBridge.dll 和签名桌面安装包。之后验证安装目录资源实物、证书 pin 匹配、NETLOAD、真实 helper ACL/peer 检查、版本拒绝、握手/probe 失败提示与重试，以及隔离图纸试画和保存。当前未签名环境下不得计为 NETLOAD 或 DWG 通过。

## 2026-12-11 开发修复复测

- Node `v24.22.3` 使用本报告指定的八文件命令复跑，8 文件通过，70 项通过，3 项跳过，21.71 秒。此前两个 lifetime attach 用例的 `clearFailure` 替身问题已消失。
- 新增/更新用例覆盖 `cad_native_startup_timeout` 到 `startup_timeout`、`cad_pipe_peer_rejected` 到 `pipe_peer_rejected`。UI 文案测试分别要求 CAD-TIMEOUT、CAD-PEER，提交绘图仍以 `cadReady` 作为禁用门槛。HashMismatch 界面测试确认显示签名完整性失败且不要求用户调整信任设置。
- `pnpm exec tsc -b apps/desktop/tsconfig.host.json apps/desktop/tsconfig.client.json --pretty false` 退出 0。所涉及 status、launch、host、UI、测试文件局部 `git diff --check` 退出 0。
- Windows 实测 `D:\AutoCAD\AutoCAD 2026\acad.exe` 仍为 `HashMismatch`，CadBridge.dll 为 `NotSigned`。未启动 AutoCAD、未打开或操作图纸，真实签名包、NETLOAD 和 DWG 实机仍未验收。
- 3 项跳过仍是 `windows-asar-unpack.spec.ts:382,390,401` 的 Unix/POSIX 语义测试，在 Windows 下跳过。分别涉及符号链接归档记录和 POSIX 执行权限位，不是 Windows 专属测试被跳过。
