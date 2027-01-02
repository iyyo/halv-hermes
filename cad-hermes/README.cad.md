# CAD 出图

直接在对话中描述绘图需求。出图后，输入框上方可预览 PDF、下载图纸和打开所在文件夹。收到识别稿后显示「检查识别结果」，折叠时保留未保存的编辑。已有受管法兰任务的会话可从「历史法兰任务」查看或修改旧图。

桌面新会话可上传单页矢量 PDF 并输入自然语言还原要求，或直接输入明确尺寸新绘图。清单新绘图优先使用本机 AutoCAD 2019 无界面引擎转换，缺少该引擎时使用独立转换器。回读验证后交付 DWG 源文件和 PDF。会话输入区可分别下载两份文件或定位所在文件夹，重启后按会话恢复。清单绘图导出 PDF 失败时保留已验证的 DWG 并提示失败。桌面启动、清单绘制和下载均无需打开 AutoCAD 编辑器。文件位于用户电脑，隔离工作区的命令与 present 工具无法读取这些本机路径。PDF 工程比例及机械结构准确性以工具回读报告中的实际校核范围为准。

Windows 桌面启动时从 `%LOCALAPPDATA%/OmniCAD` 发现已安装的 Python、DWG 转换器和读取器，并传入宿主环境。显式配置的 `HALV_CAD_PYTHON`、`HALV_CAD_DXF2DWG` 和 `HALV_CAD_DWGREAD` 优先。

Windows 受管绘图面板显示 AutoCAD 连接状态。展开连接详情或签名提示可查看安装版本、位数和 Authenticode 验证结果。点击「连接 AutoCAD」或「重试连接」会尝试启动专用实例。受管法兰绘图需通过许可、桥接和隔离试画核验。

受管法兰尺寸审核按任务绑定的出图配置启用。桌面验证模型提案和几何后，仅向后台提交五项尺寸及调用 ID。结果未知时任务停在规划失败并保留 `cad_tool_result_unknown`，用户显式重试同一配方仍使用同一调用 ID。后台只回读已完成结果，仍在执行或结果未知时继续暂停。

Windows 安装版内置桌面 Agent 和 Node 运行时。用户激活后可选择后台启用的模型并直接对话。Windows 本地验收时，在打包终端设置 `$env:CAD_HERMES_LOCAL_INSTALLER = '1'`，再运行 `pnpm run package:desktop:win:x64:unsigned`。该测试 EXE 使用独立应用标识，管理 API 固定访问本机 `http://127.0.0.1:8080`。正式签名安装包使用打包时配置的管理服务地址。

选择独立执行环境后，可向会话上传普通文件并让 Agent 读取。`halv_import_attachment` 根据当前会话里的文件名和内容摘要，把已上传的原始文件复制到所选环境的可写工作区。导入受环境传输大小和会话写权限限制。

受管桌面的会话附件上传在本地存储后，通过设备鉴权发送管理服务，管理服务校验 SHA-256 后写入七牛华东浙江桶 `halv-cad`。对象路径为 `desktop/attachments/{userId}/{file|image}/{sha256}/{name}`。云端上传完成后才签发会话上传回执，失败可重试，本地副本用于 CAD 工具读取。普通文件保留原始字节，图片保存会话实际使用的标准化版本。

打包后的运行时自检使用与安装器相同的应用名称。在 `apps/desktop` 目录内，可以保留原打包环境并运行 `pnpm exec tsx scripts/smoke-packaged-runtime.ts --unsigned`，复查已解包的本地测试应用。

Windows 手动安装版使用独立应用标识 `com.halv.cad.manual`，通过 `https://49.232.56.91:18443` 完成设备激活。打包时设置 `CAD_HERMES_MANUAL_INSTALLER=1` 并运行 `pnpm run package:desktop:win:x64:unsigned`。安装包名称包含 `manual` 和 `unsigned`。从 0.0.5 起，进入工作区或点击「检查更新」时查询同一站点的安装包目录。发现更高版本后，可点击「下载更新」交给浏览器。下载完成后退出 HALV CAD 并运行安装包。0.0.4 及更早版本需先从下载页手动升级。Windows 安装安全策略和插件校验仍适用。受管 AutoCAD 桥接仍由正式签名构建交付。

CAD Operations 的 Windows 随包运行时包含 Python 和 LibreDWG，支持离线 DXF、DWG 转换。对应 LibreDWG 源码归档可在安装目录的 `resources/runtime/primary-runtime/cad-operations-dwg` 下找到。

Windows 打包预检会运行 `dotnet --version`，确认当前终端能找到构建桌面原生助手所需的 .NET SDK。

工作区宿主启动时读取管理后台当前启用的模型。后台停用全部模型后，重启桌面即可清空受管模型列表。

桌面无法解密已保存的激活码或授权复验超时时会打开激活页。重新激活成功后替换原有授权文件。

桌面端文档标题、侧栏和新会话首页使用 HALV CAD 品牌。激活后的桌面端在工作区宿主启动时加载后台启用的模型，并以 HALV CAD 提供方显示在模型选择器中。宿主重新启动时会重新读取后台配置。正常使用时，重启桌面端可主动更新列表。

通过 `pnpm run start:desktop` 启动本地桌面时，桌面宿主加载仓库中的 `skills` 目录。在新会话的输入框键入 `/` 可以查找技能，也可以直接输入 `/omnicad-drafting` 并附上出图要求。「插件 → 连接器」提供 MCP 管理，自定义服务器支持新增、编辑、启停、测试连接和删除。

从 `cad-hermes` 目录启动 `dsh`，加载 `cad-hermes.patch.yml`。该配置将项目内的 `skills` 目录注册到技能加载器。

## CAD Operations

Windows x64 安装包内置 `/cad-operations`、上游 v2.18.1 Python 包及锁定依赖。激活后在新会话输入 `/cad-operations`，有图纸时上传到当前会话。桌面宿主使用内置 Python 按需执行，输入和产物存放在应用数据目录下的会话专属目录。内置运行时支持 DXF 工作流。原生 DWG 读写需要额外的转换引擎，以工具的检测和回读结果为准。

开发桌面在 `apps/desktop` 运行 `pnpm run prepare:primary-runtime` 更新本机测试载荷，再从 `cad-hermes` 运行 `pnpm run start:desktop`。

## OmniCAD 源码运行

Windows x64 桌面安装包使用内置 Python 和 OmniCAD 生成 DXF。仓库中直接运行以下命令时，需要可用的 `dsh`、已配置的模型和安装了 OmniCAD 的 Windows Python。源码技能默认使用 `%LOCALAPPDATA%\OmniCAD\.venv\Scripts\python.exe`，也可将 `OMNICAD_PYTHON` 设为实际解释器路径。

```powershell
Set-Location E:\halv\cad-hermes
dsh --profile headless --patch ./cad-hermes.patch.yml '用 omnicad-drafting 技能，按内置法兰样例出图。样例尺寸已确认，生成可编辑的 DXF 和校验报告。'
```

使用额外的模型配置时，在任务文本前再传入一个 `--patch`。样例输出包括 `drawing.dxf` 和 `audit.json`，图纸草稿状态以报告为准。

## 本地独立出图验证

Windows 受管桌面的会话输入区提供「受管绘图」。面板通过 Electron preload 和主进程 IPC 读取会话任务、提交尺寸和确认修订。`CadDrawingSession` 在主进程选定的会话日志中保存配方、确认、批次和最终保存事件，支持按游标读回。宿主重开后，有草稿的未完成任务需要重新验证连接和保存标记。当前生产就绪检查在可信桥接接入前始终阻止新绘图。图纸卡片根据已保存回执显示图元。

连接重新就绪后，尚未下发批次的任务可恢复当前配方修订。下发前写入草稿 ID、批次序号和摘要。已下发任务在宿主重开后等待主进程可信桥接读回原草稿的完整保存标记。核对通过后补记丢失回执，或重新下发确认未落盘的批次。草稿无法读取或标记不匹配时保留草稿和已确认进度。

最后一批落盘后，主进程通过可信执行器选择 DWG 目的地。取消选址保留待保存状态。导出经执行器重开验证后进入 `completed`，卡片从日志读取同一成品并提供所在文件夹入口。确认导出失败后进入 `failed`，保留图元和原草稿，可重新选址。保存超时或结果未知时进入 `reconciling`，停止重复保存。恢复要求核对同一草稿的完整批次，并由当前可信连接确认旧保存已停止及其结果。无法确认时继续待核对。用户已请求取消时，记录在途结果后进入 `cancelled`，保留草稿和已确认的成品。

主进程打开会话时按版本解析日志，校验事件序号、状态转换、批次摘要、图元和 DWG 路径。历史日志中缺少草稿标识的任务可读回并显示待核对。日志损坏或版本不受支持时，面板显示读取失败并保留原日志供检查。

运行 `pnpm exec vitest run apps/desktop/tests/cad-drawing-session.spec.ts apps/desktop/tests/cad-drawing-task.spec.ts apps/desktop/tests/cad-drawing-card.spec.tsx apps/desktop/tests/cad-drawing-panel.spec.tsx apps/desktop/tests/cad-drawing-save.spec.tsx apps/desktop/tests/preload-app.spec.ts` 验证几何、回执、磁盘回放及 preload 到图纸卡片的保存流程。测试通过模拟就绪、回执和导出执行器驱动。生产主进程仍待接入原生 CAD 桥接，签名安装版的 DWG 保存、重开和编辑需实机验收。

在仓库根目录运行以下命令。将 `$wheelDirectory` 设为包含 `omnicad_skill-1.3.0-py3-none-any.whl` 的目录。容器通过标准输入接收样例，通过标准输出返回包含 DXF 和审计报告的 ZIP。此入口用于本地隔离联调，桌面对话尚未接入。

```powershell
docker build --build-context "omnicad-wheel=$wheelDirectory" -f skills/omnicad-drafting/isolation/Dockerfile -t halv-cad-draft:local skills/omnicad-drafting
cmd /c 'docker run --rm -i --network none --read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp:rw,nosuid,nodev,size=128m halv-cad-draft:local recipe < skills\omnicad-drafting\examples\flange-demo.json > artifacts.zip'
```

设置 `$env:HALV_CAD_DRAFT_IMAGE = 'halv-cad-draft:local'` 后从同一终端启动开发桌面。OmniCAD 技能的 PowerShell 入口通过已存在的本地镜像运行出图。该模式支持配方和清单，暂不接收独立工程审查文件。容器调用失败时技能报错。此设置只作用于 OmniCAD 出图。

本机出图服务可在开发终端联调。为服务和桌面启动终端设置相同的 `HALV_CAD_DRAFT_TOKEN`，从具备 Docker 访问权限的终端运行 `python skills/omnicad-drafting/isolation/draft_service.py`。服务只监听 `127.0.0.1:19611`，从请求读取 JSON，返回 DXF 和审计报告。令牌使用随机值，至少 32 个字符。桌面宿主使用 `halv_cad_draft` 工具调用服务，并将 ZIP 写入当前可写会话的工作区。

本机出图服务接收最多 2 MiB 的输入 JSON。容器和桌面宿主均限制返回 ZIP 为 16 MiB。

开发桌面可通过 `HALV_DESKTOP_ENVIRONMENT_PATCH` 加载额外的本地 Cordis 配置文件。隔离环境配置可以使用仓库现有的 [SSH 环境提供方](packages/experimental/environment-ssh/README.zh.md) 与 [会话工具绑定](packages/experimental/tool-environment/README.zh.md)。该配置入口供开发联调，通用文件、终端及附件的端到端隔离待验收。

`halv_cad_draft` 把 ZIP 保存到当前会话的工作区。本地会话使用本机工作区，隔离会话使用目标环境的工作目录和写入权限。目标环境不可用时，调用失败。
