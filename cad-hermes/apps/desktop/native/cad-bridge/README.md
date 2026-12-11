# AutoCAD 2026 原生桥接插件

项目面向 Windows x64 和 .NET 8，引用 AutoCAD 2026 安装目录的 `accoremgd.dll`、`acdbmgd.dll` 与 `acmgd.dll`。Autodesk 程序集由目标机器提供。

```powershell
$env:DOTNET_GENERATE_ASPNET_CERTIFICATE = 'false'
dotnet build apps/desktop/native/cad-bridge/CadBridge.csproj -c Release '-p:AutoCADDir=D:/AutoCAD/AutoCAD 2026'
dotnet run --project apps/desktop/native/cad-bridge/tests/WireSmoke.csproj -c Release
```

Signed Windows releases build this project on the release runner with `CAD_BRIDGE_AUTOCAD_DIR`, which points to the AutoCAD 2026 managed assemblies. The build output is packaged at `resources/halv/cad-bridge/CadBridge.dll` before the existing Windows `afterSign` hook signs every PE under the final application directory. End users do not configure plugin paths, signer pins, certificates, or bridge storage. The desktop resolves the installed DLL and derives its publisher pin from the signed desktop executable. Missing or invalid signed resources keep CAD unavailable with a visible readiness error.

## 专属实例与协议

宿主须创建专属 AutoCAD 实例和独占的本地工作目录，并向子进程传入 `CAD_BRIDGE_PIPE`（裸管道名）、`CAD_BRIDGE_TOKEN`（由宿主随机生成的一次性令牌）、`CAD_BRIDGE_HOST_PID`（实际客户端 PID）、`CAD_BRIDGE_ROOT`（已存在的专属目录）。启动配置和令牌由插件读取后清除。宿主须验证 CAD 和插件签名、加载路径、管道 ACL 和服务端 PID。插件用 `CurrentUserOnly`、`FirstPipeInstance` 和 Windows 客户端 PID 校验限制连接，并在读取首条消息后消耗令牌。连接断开后需要新启动会话。

线路使用 UTF-8 NDJSON `{id, operation, payload}`，响应为 `{id,result}` 或 `{id,error}`。`hello` 返回挑战、协议版本、实际 `ProductName` 和 `FileVersion`、CAD PID、插件构建号和连接 ID。`probe` 使用同一挑战并在临时 DWG 中试画、保存、重开与读回。成功后开放 `createDraft`、`applyBatch`、`inspectBatch`、`save`、`inspect` 和 `cancel`。`applyBatch.payloadHash` 是线路中紧凑 `operations` JSON 字节的 SHA-256，小写十六进制。`inspectBatch` 使用批次身份字段，省略 `operations`，命中返回 `{connectionId,pid,writerStopped:true,receipt}`。缺少可信检查点时返回 `result: "unknown"` 或校验错误，宿主保持暂停。

CAD 主线程串行执行请求。插件全程持有专属根目录的独占写入锁，直到退出插件生命周期。草稿使用独立 DWG 数据库，按任务和文档 ID 绑定。当前法兰操作支持圆和旋转标注。批次实体与标记在同一事务写入，持久化后返回回执。取消持久化并阻止后续批次及保存，取消回执只记录任务与文档。最终保存接受用户选择的绝对 DWG 路径，目标目录必须存在且祖先目录无重解析点，已有文件禁止覆盖。临时成品写入目标目录，发布后按实际目标路径重开并核对标记，失败保留私有草稿并允许重新选址。

`inspectDraft` 接受 `{jobId}`，在原生串行队列内核对持久注册与草稿标记。结果为 `{jobId,writerStopped:true,result:"found",documentId}` 或 `{jobId,writerStopped:true,result:"absent"}`。注册失败后仍留有该任务确定路径的 DWG 时返回 unknown，宿主保持暂停。宿主在 createDraft 之前持久记录 draft_pending，回执或只读核对确认后记录 draft_checked，再继续首批。未知结果、身份变化及迟到回执均不能授权重建。

重启恢复使用同一个私有根、新管道名和新令牌。取得独占锁且草稿注册、文档身份和连续批次标记匹配后，核对才返回成功。已登记但无法验证目标 DWG 的保存尝试保持未知，同一 attempt 不再写入。缺少注册的旧草稿留待人工核对。进程切换时宿主还须依据自身日志和连接身份进行对账。

桥接宿主退出、连接结束或插件卸载时停止接收请求，等待正在执行的同步 CAD 操作返回后释放独占 writer 锁。停止后拒绝执行已排队写入。同 root 新进程必须重新获取锁。helper 创建专属 editor，核对 exe 路径并保留句柄，在发布 PID 前加入关闭即终止的 Windows Job。helper 持有宿主进程句柄并监听退出，输入流结束或宿主退出后清理该实例。桌面正常关闭等待 helper 退出后才允许重连。

## 签名与验收

将 Release 产出的 `CadBridge.dll` 交给代码签名所有者。沿用现有 EV 签名流程时需要公开 X.509 叶证书 `.cer`、获授权的 SafeNet 私钥容器及签名 runner。签名端用 SHA-256 Authenticode 和 RFC 3161 时间戳，发布前运行 `signtool verify /pa /all /v CadBridge.dll`，记录签名者、时间戳与签名后文件 SHA-256。私钥和 PIN 由签名端持有。[Windows 签名说明](../../windows-signing/README.zh.md)

在签名合格的 Autodesk 安装与专属实例中验收启动、握手、试画、三批法兰、重开读回、断线和取消。此项目当前只提供独立 DWG 草稿，CAD 窗口实时显示、正式安装包和支持矩阵需要继续验收。
