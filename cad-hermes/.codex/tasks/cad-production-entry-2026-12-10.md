# HALV CAD 正式桌面入口

- 正式桌面 Web 启动加载桌面自有绘图资源。React 面板通过现有会话和 composer 标记挂载，读取受管客户端状态。Electron preload 转发到主进程 `DESKTOP_IPC.cadDrawing`，仅允许所属应用顶层窗口调用。命令按会话隔离，落盘路径由主进程从会话 ID 派生。通用聊天、模型消息提交和 DXF 工具路径沿用原入口。
- 当前签名插件缺失，生产 `main.ts` 实例化 `CadDrawingIpc` 时的 `readiness.current()` 始终返回未就绪。将来由主进程可信桥接管理器提供已通过独立试画、保存和重开检查的连接标识。原生任务执行器可调用 `CadDrawingIpc.nextBatch(sessionId, jobId, documentId)` 和 `acknowledge(sessionId, receipt)`。渲染器 IPC 只允许状态、任务列表、提交、读取和确认操作。宿主重启后等待 CAD 草稿标记核对，再接续批次。
- AutoCAD 2016 x64 / 2020 x64、各版本 AutoCAD Managed .NET SDK、对应目标框架、可用许可证及受信任部署签名仍缺。2026 `acmgd.dll` 已发现，版本 `25.1.60.0.0`，上次原生调用 COM `busy`，授权与编辑器就绪未证实。
- 集成覆盖生产 preload、主进程分发实现、磁盘任务日志和会话标记面板。测试替身只在测试注入，所用已保存回执为模拟。正式应用视觉、CAD 实机落图和原生文件证据待验证。
- 定向结果为五文件 40 项、面板挂载 1 项、主进程 IPC 来源校验 1 项通过。新增模块严格类型检查和面板 Vite 内存打包通过。扩大运行 `main-startup.spec.ts` 时另有 12 项账户窗口、授权和平台存储清理失败，含一个清理拒绝未处理，尚未取得基线对照。
