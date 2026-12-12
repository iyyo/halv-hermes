# 建图核对重试与成品保存范围

日期 2026-12-10，作者 wwj。派单 task_94a66295fbbd，实施完成，正式实机验收待执行。

## 需求与实现

- [x] 对照 CAD-DEVELOPMENT-REQUIREMENTS.md v1.1 的 CAD-07、CAD-09、CAD-13。CAD-09 允许用户选择目标位置，私有 root 约束仅保留于内部草稿和恢复注册。
- [x] 建图前先持久化 draft_pending。建图失败、超时、取消及宿主重启保留待核对状态。卡片提供核对重试并复用现有错误展示。
- [x] retry-draft 先调用认证连接的 inspectDraft。仅 writerStopped=true 且 result=absent 才重新创建，found 复用 documentId，unknown 保持待核对。运行中拒绝重试，事件序号变化拒绝旧核对结果。
- [x] 原生建图使用任务派生的固定草稿文件名。无注册但已有相应 DWG 时返回未知，避免创建重复图纸。取消后核对只收敛状态。
- [x] 成品可保存到私有 root 外的规范绝对 DWG 路径。父目录必须存在，保留设备名、非法字符、尾点空格、链接路径校验，禁止覆盖已有目标。中间文件位于目标父目录，保存失败允许重新选址。
- [x] 宿主与客户端分别类型检查。纯 CadNativeStatus 类型独立，客户端无需加载 Windows discovery 的 Node 实现。

## 协议与兼容

inspectDraft 请求 payload 为 {jobId}。已找到草稿响应为 {jobId,writerStopped:true,result:'found',documentId}，确认不存在为 {jobId,writerStopped:true,result:'absent'}。无法确定时 result 为 unknown，宿主保持 pendingDraft。原生串行执行及私有 root 独占 writer 锁共同保证核对发生于旧写入结束后。

新增持久事件 draft_pending、draft_checked，当前 version 1 读取器支持历史日志。旧程序的严格读取器无法读取包含新事件的日志，回退旧程序前须保留原始日志并使用相应新读取器。

## 正式入口核对

main.ts 537–559 组装 CadNativeReadiness、CadNativeSaveRunner、CadNativeExecutor、CadNativeHost，启动 connect 并在 will-quit dispose，874 行将已授权绘图 IPC 交 cadHost.invoke。CadNativeHost 使用最终 launchDedicatedAutoCad({pluginPath,signerSha256,bridgeRoot,signal})，返回 pipe 交 native.attach，attach 返回失败或抛错均关闭专属 transport。

传输配置由 HALV_CAD_PLUGIN_PATH、HALV_CAD_SIGNER_SHA256、HALV_CAD_BRIDGE_ROOT 提供。真实 helper 的 ACL、连接 PID、插件加载及签名验证归传输模块负责。传输 worker 报告其 5 项测试与 host 类型检查通过，本轮独立复跑 transport 所在回归集合。

## 验证证据

- Node v24.22.3，使用 npm-cache 下 c9870267d9e0f935/node_modules/node/bin/node.exe。
- Vitest 4.1.11，19:03:05 开始，8 文件 45 项通过，5.81 秒。覆盖 cad-native-executor、cad-drawing-journal、cad-drawing-session、cad-drawing-save、cad-native-transport、cad-native-readiness、cad-drawing-panel、cad-drawing-task。
- 定向新增场景覆盖建图 found/absent/unknown/运行中重试、取消迟到结果、日志重启、按钮禁用及取消后隐藏。
- Node24 执行 tsc -b apps/desktop/tsconfig.host.json apps/desktop/tsconfig.client.json --pretty false，退出 0。
- .NET SDK 8.0.419，Release CadBridge 构建零警告零错误。WireSmoke、DraftRegistry smoke、ExportPath smoke 均通过，路径探针包含 root 外中文路径和非法路径。
- Node24 执行 desktop tsdown --config-loader native，退出 0，main 402ms，welcome 1.80s，drawing panel 1.11s。
- 所属源码、原生目录与客户端配置 git diff --check 通过。

## 文件边界

桌面改动涉及 cad-drawing-events/journal/task/session/ipc、cad-native-executor/host、cad-native-status、cad-windows-discovery、client/cad-drawing-panel 与 cad-drawing-native，以及 tsconfig.client。测试涉及 executor、journal、panel。原生改动涉及 DrawingStore、ExportPath、README、WireSmoke 项目和 ExportPathSmoke；其余传输及后台文件由其他 worker 负责。

## 验收边界

本轮验证为定向自动化、类型、构建及无 AutoCAD 加载的原生 smoke。卡片实际渲染截图、签名插件 NETLOAD、真实认证管道、跨目录 DWG 保存和关闭重开仍待正式实机验收。插件签名材料待 owner，安装 HashMismatch 继续作为诊断记录。业务范围内没有操作用户图纸、数据库或部署环境。
