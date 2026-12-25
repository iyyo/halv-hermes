# CAD Hermes 桌面管理

## 受管法兰尺寸审核

应用 `sql/cad_hermes_drawing_tools.sql` 后，由数据库迁移角色在 `cad_drawing_tool_version` 插入工具 `1` 的新版本，版本从 `2` 开始。端点存 HTTPS URL，`credential_ref` 存不可变的服务端凭据引用，可为空。运行账户仅需该表的 `SELECT` 权限，迁移仅追加版本。凭据通过 `cad.drawing.tool-credentials.<引用>` 提供，以 Bearer 头发送给该版本的端点。端点变更或更换凭据引用时追加版本并发布新修订。保留仍被旧任务引用的版本及其凭据。

管理员调用 `POST /cad/manage/drawing-profiles/default/publish`，配置 `toolIds: [1]` 和 `toolVersion` 选择已登记版本。回滚通过新修订重新选择历史版本，既有任务保留原修订。历史和绑定响应提供 `toolVersions`，旧客户端仍可读 `toolIds`。连接器接收 `outerDiameter`、`boreDiameter`、`holeDiameter`、`pitchDiameter`、`holeCount`，按 HTTP 200 返回 `{"approved":true}` 或 `{"approved":false}`。

旧部署属性 `cad.drawing.flange-review-url` 已退出派发路径。旧版本 `1` 的匹配历史结果仍可回读，新派发返回 HTTP 409 `cad_tool_version_unavailable`。缺少登记版本或服务端凭据时同样停止新派发。要使用新登记版本，请发布新修订并创建新任务。旧任务已有的未知结果继续等待核对。

管理员可调用 `POST /cad/manage/drawing-tools/1/revoke`，使现有任务和新任务均无法再使用此工具。已经派发的远程调用可能继续执行。调用记录以任务 ID 和调用 ID 为主键，保存工具版本、参数摘要、状态及可回读结果。`running` 和 `unknown` 状态会阻止同一任务再次派发，直到运维完成结果核对。

管理员通过 `POST /cad/manage/drawing-jobs/{jobId}/tools/{toolId}/invocations/{invocationId}/reconcile` 请求核对。随后后台使用原版本 HTTPS 端点及其凭据发起只读 GET，通过 `X-Cad-Dispatch-Id` 匹配派发时的同名头。连接器只可在实际完成、全部后续副作用已停止且结果可稳定回读时，返回带有相同 `dispatchId`、`state: "completed"`、`executionStopped: true`、`receiptId` 和布尔 `approved` 的 HTTP 200。管理员不能通过请求体指定结论。未实现该回执协议的连接器、没有派发标识的历史调用、撤销工具和不可确认的执行继续受原状态约束。核对成功时，同一事务记录操作者、回执编号、结论及时间，并封存原调用的结果以供回读。

绘图任务接口使用后台 Boot 自动配置的 Jackson 3 处理 JSON。绘图控制器收到不可读或不合法的请求时返回 HTTP 400 和 `code: 400`。已登录账号缺少撤销权限时返回 HTTP 403 和 `code: 403`。未登录的管理请求仍由后台统一认证入口处理。

后台与桌面端共用本仓库，后台使用独立的 MySQL 库与 Redis 服务。管理员通过“桌面端管理”菜单签发授权码和发布 Windows 更新。

## Windows 本地启动

### 1. 启动管理前后端

在仓库根目录运行，或双击 `cad-hermes-admin/start-local.cmd`。

```powershell
.\cad-hermes-admin\start-local.cmd
```

- MySQL 使用本机 `127.0.0.1:3306/ry-vue`。启动前确保 Windows MySQL 服务正在运行。首次启动按提示输入数据库凭据，验证后由 Windows 加密保存。更换凭据或库名时运行 `.\cad-hermes-admin\start-local.cmd -ConfigureMySql -Database ry-vue`。
- Redis 默认使用 `6379`。脚本复用已运行的 Redis。端口空闲时，可通过 `CAD_LOCAL_GARNET_HOME` 指向已有的 Garnet 目录，其中需有 `net10.0/GarnetServer.exe` 和 `runtime/dotnet.exe`。
- 管理前端为 [http://127.0.0.1:5173](http://127.0.0.1:5173/)，后端为 `http://127.0.0.1:8080`。前端自动代理到本机后端。
- 脚本使用 NVM 安装的 Node.js 24.22.3。前端依赖缺失时执行 `npm ci`，JAR 缺失时用 Maven 打包。修改后端源码后加 `-Build`。启动窗口会打印日志目录，按 Ctrl+C 停止本次启动的进程。

首次创建空库时，先导入 `sql/ry_20261117.sql`，再按依赖顺序执行 CAD 业务表和菜单脚本。已有后台数据库只执行所需增量 SQL。无启动脚本的环境可通过 Spring Boot 外部配置传入 MySQL、Redis 和登录令牌配置，再用 Maven 打包并启动 JAR。

### 2. 启动 HALV CAD 桌面端

保持管理后端运行，另开一个 PowerShell，在仓库根目录执行。也可双击 `cad-hermes/start-halv-cad.cmd`。

```powershell
$env:CAD_HERMES_ADMIN_URL = 'http://127.0.0.1:8080'
.\cad-hermes\start-halv-cad.cmd
```

首次启动会准备 Electron 运行时。出现「激活 HALV CAD」后，在本地管理后台的「桌面端管理 → 授权码管理」签发授权码，再填入桌面激活窗口。桌面端通过本地后端校验授权并读取启用的模型。

## 桌面授权码

管理员可在授权码列表中删除记录。删除需二次确认，记录无法恢复，桌面端下次校验时将拒绝该授权码。

授权码在详情中显示。新授权码同时保存 SHA-256 摘要和通过 AES-GCM 加密的密文，摘要用于验证，密文用于管理员查看。密钥默认从 RuoYi 的 `token.secret` 派生，也可通过 `CAD_DESKTOP_KEY_ENCRYPTION_SECRET` 配置专用密钥。已有记录未保存密文，无法回显原码，需要重新签发才可在详情查看。

在“桌面端管理”选择用户、设备备注和期限，生成激活码。按年授权从发码日起算。同一用户可有多个激活码，每个码首次激活时绑定当前 Windows 安装的设备标识。桌面端在激活窗口接收激活码，通过 Windows 凭据加密保存，并在启动和查询更新时校验。停用或到期后，下一次校验拒绝访问。

本机联调设置 `CAD_HERMES_ADMIN_URL=http://127.0.0.1:8080` 后启动桌面。制作客户安装包时，将 `CAD_HERMES_RELEASE_ORIGIN` 设为管理 API 的 HTTPS 源地址。签名 Windows 构建将该地址写入安装包，客户安装后直接输入激活码。

## 本地管理 API 联调

升级 AI 对话日志前，先执行 `sql/cad_hermes_chat_turns.sql`，再更新管理后台和桌面端。桌面端在用户对话成功结束后归档本轮文本问题及最终文本回答。管理后台列表读取按轮归档的数据，旧请求级日志保留在原表。

管理前端开发服务器默认代理到 `http://127.0.0.1:8080`。需要联调其他本地 API 实例时，可在启动 Vite 前设置 `CAD_HERMES_ADMIN_API_URL`，例如 `http://127.0.0.1:18085`。该变量只影响开发代理，不进入前端构建产物。

桌面端使用 HALV CAD 激活码登录。激活后直接打开工作区，重启时向管理 API 校验已保存的激活码并获取启用模型。桌面端「设置 → 模型」只读展示后台下发的目录，模型和密钥在管理后台配置。桌面端使用独立的会话目录。

## 模型管理

执行 `sql/cad_hermes_models.sql` 创建模型表，再执行一次 `sql/cad_hermes_model_provider.sql` 增加上游配置字段。在「桌面端管理 → 模型管理」维护显示名称、桌面模型标识、上游模型标识、完整 HTTPS 聊天补全地址、API 密钥和启用状态。桌面目录只返回启用项。密钥加密保存在数据库中，管理列表只返回是否配置密钥。编辑时留空保留原密钥，更改地址需要重新填写密钥。

模型未单独填写上游地址时，使用服务端 `CAD_DESKTOP_INFERENCE_URL` 和 `CAD_DESKTOP_INFERENCE_API_KEY`。启用前必须具备单模型配置或完整的服务端默认配置。推理接口按目录将桌面标识转换为上游模型标识，并将流式响应转发给已激活的桌面端。桌面在启动时读取目录，增删模型后需要重启桌面。

## 本地隔离执行

本地联调使用 `halv-cad-environment:local`。守护进程使用与桌面一致的 Electron 44.11.5 Node 模式，以匹配 V8 序列化格式。将 `ruoyi-admin/src/main/resources/docker/desktop-environment` 下的 `Dockerfile` 和 `terminal.py` 复制到临时构建目录，再放入从 Electron 官方发布页下载的 `electron-v44.11.5-linux-x64.zip`。构建会校验归档摘要。进入该目录运行以下命令。

终端传输使用 `/cad/desktop/environment?workspace=<会话摘要>&terminal=1`。该连接使用与工作区相同的设备授权，且要求该工作区已有活动容器。每个工作区允许一个终端连接，连接的二进制消息承载 PTY 的 JSON 行协议。

本地 unsigned 安装测试默认连接 `http://127.0.0.1:8080`。启动测试安装包时可设置进程环境变量 `CAD_HERMES_ADMIN_URL` 指向另一个 `127.0.0.1` 端口。该选项只用于本地测试安装包，其他绑定地址会被拒绝。

```powershell
docker build -t halv-cad-environment:local .
```

后台从 `HALV_CAD_ENVIRONMENT_DAEMON_PATH` 读取已构建的桌面仓库 `packages/experimental/environment/lib/daemon.js`。从后台仓库根目录启动时可使用默认的相邻仓库路径。桌面通过管理 API 的 WebSocket 连接到会话工作区。容器断开后退出，命名卷保留会话文件以供恢复。

受管桌面把 Agent 的 Bash、文件操作和 OmniCAD 出图发送到会话容器。Windows 文件通过用户选择的附件导入，出图 ZIP 可从工作区文件面板另存为。连接器在「插件 → 连接器」中配置，使用 Streamable HTTP。受管桌面禁用本机 stdio MCP、Agent 插件安装和宿主 PTC 执行。用户终端在同一会话容器内启动 Bash，Agent 命令通过 Bash 工具执行。

联调时在已激活的桌面新建会话，确认后台模型能回复。再导入附件、调用 OmniCAD 技能并下载生成的 ZIP。在同一会话中调用已配置的 Streamable HTTP MCP，确认接口收到工具调用。另开会话检查工作区彼此隔离。需要从已安装的 EXE 复验时，使用同一批次的桌面 Host 和后台构建。

## 发布 Windows 更新


升级已有数据库时，先重新执行可重复运行的 `sql/cad_hermes_desktop.sql`。新版本记录发布账号，旧记录的作者显示为「未记录」。列表显示最近一次上架、下架的时间，下架版本从桌面自动更新清单中移除。管理员仍可在版本列表手动下载安装包。

安装包下载交由浏览器管理。内置安装包静态路径支持 HTTP `Range` 字节分段，请求指定区间时返回 `206 Partial Content`，浏览器可以从已下载的字节位置继续。代理或外部安装包服务须保留 `Range`、`If-Range` 及 `206`、`Content-Range` 响应语义。

HALV CAD 客户端从 `0.0.1` 起独立编号。每次正式发布前，将 `cad-hermes/apps/desktop/scripts/desktop-release-environment.mjs` 中的 `HALV_CAD_VERSION` 补丁位加 1，依次使用 `0.0.2`、`0.0.3`。旧版 `0.2.3-alpha.*` 的版本排序高于新版本线，首次切换需手动安装。旧版仍在线时，更新清单将继续优先提供旧版，切换时需在版本管理中将旧版本下架。

在「桌面端管理 → 版本管理 → 发布版本」填写与安装包一致的正式版本号，选择已签名的 Windows EXE（最大 1 GB），点击「上传并发布」。后台保存安装包并自动生成 HTTP 下载地址、SHA-512 和文件大小。每个版本号只能发布一次，更新清单提供已发布的最高版本。首次发布前，已授权的更新请求返回 HTTP 204。桌面沿用内置发布者身份和 SHA-512 校验。下载请求无需携带桌面授权码。

## 三维建模

将 `cad-hermes/skills/parametric-modeling/` 内的 `SKILL.md` 和 `skill.json` 打包到 ZIP 根目录。在后台侧栏打开「技能管理」，点击「导入技能 ZIP」，核对宿主工具为 `halv_parametric_modeling`。点击「应用此版本」上架，可在「详情 → 中文名称」修改展示名，点击「下架」撤回。桌面端刷新技能目录并启用后，可在对话中调用「三维建模」。

本机需要 Windows、有效的 SolidWorks 授权，以及上游 v2.2.0 的执行环境。可将安装目录通过环境变量 `HALV_PARAMETRIC_MODELING_HOME` 传给桌面端并重启，默认目录为桌面客户端用户数据下的 `cad-runtimes/parametric-modeling`。

```powershell
git clone --branch v2.2.0 --depth 1 https://github.com/wzyn20051216/solidworks-automation-skill.git parametric-modeling
Set-Location parametric-modeling
python -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -r requirements.txt -r mcp-server/requirements.txt
& .\.venv\Scripts\python.exe scripts/cad_doctor.py
$env:HALV_PARAMETRIC_MODELING_HOME = (Get-Location).Path
```

从设置了该环境变量的会话启动 HALV CAD。运行前桌面会重新校验技能上架和启用状态，执行操作需在本机确认。上游产物目录配置为用户「文档」下的 `HALV-3D`。上游源码按 MIT 授权使用。

需要导出 STEP 等开放格式时，安装 `requirements-occt.txt`。上游 v2.2.0 在 Windows 的 MCP 模式下会把标准输入传给 OCCT 子进程，导致导出超时。在执行器仓库根目录运行 `git apply <HALV 仓库路径>/cad-hermes/skills/parametric-modeling-occt-stdin.patch`，再启动客户端。技能 ZIP 仍只包含该技能目录内的文件。

安装包存放在 `ruoyi.profile` 的 `desktop-installers` 子目录，部署时将该目录放在持久卷。正式部署设置 `CAD_DESKTOP_DOWNLOAD_ORIGIN` 为客户端能够访问的 HTTP 源地址，并让该地址提供 `/profile/desktop-installers/` 下载。本机默认 `http://127.0.0.1:8080`。若管理 API 前面有代理，上传请求限制至少为 1025 MB，并为大文件配置足够的传输时间。
# 本地管理后台 API 联调

管理前端开发服务器默认代理到 `http://127.0.0.1:8080`。需要联调其他本地 API 实例时，可在启动 Vite 前设置 `CAD_HERMES_ADMIN_API_URL`，例如 `http://127.0.0.1:18085`。该变量只影响开发代理，不进入前端构建产物。
## 对话日志与图纸记录

升级环境先执行 `sql/cad_hermes_desktop_activity.sql`，再部署后台服务、管理前端和桌面客户端。管理员在「桌面端管理」的「AI 对话日志」和「图纸记录」中按用户、模型或图纸名称、日期查询。

对话日志按模型请求记录最近的用户文本、模型可见回复、模型、耗时和结果。图纸按授权用户归档，DWG 可下载，预览使用现场生成的 PDF 或原生 CAD 已确认的图元。单个文件上限 8 MiB，数据库 `max_allowed_packet` 应大于 16 MiB，并保留协议开销。

归档从部署后的新请求和新保存开始。归档失败时桌面保留本机图纸，日志记录归档失败。
