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

按需参阅[实测与复测部署](#实测与复测部署)、[检验气泡草稿部署](#检验气泡草稿部署)和[检验报告草稿部署](#检验报告草稿部署)，补齐所需 SQL 并配置企业成员，再重新打包后端。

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


升级已有数据库时，先重新执行可重复运行的 `sql/cad_hermes_desktop.sql`。新版本记录发布账号，旧记录的作者显示为「未记录」。列表显示最近一次上架、下架的时间。下架版本从公开安装包目录移除。

安装包下载交由浏览器管理。内置安装包静态路径支持 HTTP `Range` 字节分段，请求指定区间时返回 `206 Partial Content`，浏览器可以从已下载的字节位置继续。代理或外部安装包服务须保留 `Range`、`If-Range` 及 `206`、`Content-Range` 响应语义。

HALV CAD 客户端从 `0.0.1` 起独立编号。每次正式发布前，将 `cad-hermes/apps/desktop/scripts/desktop-release-environment.mjs` 中的 `HALV_CAD_VERSION` 补丁位加 1。手动安装版只比较正式版本。旧版 `0.2.3-alpha.*` 用户首次切换到正式版需手动下载安装。

在「桌面端管理 → 安装包管理」点击「上传安装包」，填写与安装包一致的正式版本号，选择 Windows EXE（最大 1 GB），点击「上传并上架」。后台保存安装包并记录下载地址、SHA-512 和文件大小。每个版本号只能发布一次。

手动安装版从 0.0.5 起查询公开安装包目录，选择比本机更高的正式版本并提示下载。下载交由浏览器，完成后由用户退出 HALV CAD 并运行安装包。0.0.4 及更早版本需先从下载页升级。当前的 `latest.yml` 接口返回 HTTP 204。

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

安装包存放在 `ruoyi.profile` 的 `desktop-installers` 子目录，部署时将该目录放在持久卷。正式部署将 `CAD_DESKTOP_DOWNLOAD_ORIGIN` 设为客户端查询安装包目录所用的 HTTPS 源，协议、主机和端口必须一致，并提供 `/profile/desktop-installers/` 下载。更改部署配置后重新创建 API 容器，发布后从公开目录核对新版地址并验证分段下载。该配置用于新上传的安装包，已发布记录中的地址需单独核对。本机默认 `http://127.0.0.1:8080`。若管理 API 前面有代理，上传请求限制至少为 1025 MB，并为大文件配置足够的传输时间。
# 本地管理后台 API 联调

管理前端开发服务器默认代理到 `http://127.0.0.1:8080`。需要联调其他本地 API 实例时，可在启动 Vite 前设置 `CAD_HERMES_ADMIN_API_URL`，例如 `http://127.0.0.1:18085`。该变量只影响开发代理，不进入前端构建产物。
## 对话日志与图纸记录

升级环境先执行 `sql/cad_hermes_desktop_activity.sql`，再部署后台服务、管理前端和桌面客户端。管理员在「桌面端管理」的「AI 对话日志」和「图纸记录」中按用户、模型或图纸名称、日期查询。

对话日志按模型请求记录最近的用户文本、模型可见回复、模型、耗时和结果。图纸按授权用户归档，DWG 可下载，预览使用现场生成的 PDF 或原生 CAD 已确认的图元。单个文件上限 8 MiB，数据库 `max_allowed_packet` 应大于 16 MiB，并保留协议开销。

归档从部署后的新请求和新保存开始。归档失败时桌面保留本机图纸，日志记录归档失败。

## 实测与复测部署

1. **按顺序补齐 SQL。** 在已有 RuoYi 库上依次核对 `sql/cad_hermes_desktop.sql`（桌面授权）→ `sql/cad_hermes_desktop_activity.sql`（图版归档）→ `sql/cad_hermes_drawing_feedback.sql`（企业成员）→ `sql/cad_hermes_drawing_measurement.sql`（实测表 `cad_drawing_measurement`）。已有环境只执行缺少的增量，前三项已齐备时只需执行最后一项。
2. **先确认成员生效。** 建表后须单独配置成员。管理员核实企业归属后，在 `cad_feedback_member` 中为授权码绑定的 `user_id` 配置一个正数 `tenant_id`。账号须满足 `sys_user.status='0'`、`del_flag='0'`，生效时间须满足 `valid_from <= CURRENT_TIMESTAMP(3)`。普通实测成员可保留 `can_manage=false`。转企业时重设 `valid_from`，历史图版须单独核实归属，禁止倒签生效时间。
3. **重新打包并重启后端。** 部署新生成的 `ruoyi-admin/target/ruoyi-admin.jar`。本机已有 JAR 时启动脚本默认复用旧包，停止旧服务后从工作区根目录运行 `.\cad-hermes-admin\start-local.cmd -Build`。桌面端使用包含实测入口的配套版本。
4. **核对当前图版归档。** 成员生效后用已激活的设备出图，确认 `POST /cad/desktop/drawing-archive/{id}` 成功。`cad_desktop_drawing_archive.id` 须等于当前图版的 `jobId`，`user_id` 和 `device_fingerprint` 须与当前授权一致，且 `created_at >= valid_from`。同一图版重复上传会保留原归档时间。若旧图归档早于成员生效时间，联调时请生成新图版验证。

`POST /cad/desktop/measurements/history` 查询历史，`POST /cad/desktop/measurements` 保存首测或复测。两个接口的 HTTP 状态码与响应体 `code` 一致。

| HTTP 状态 | 核对步骤 |
| --- | --- |
| 200 | 选择已归档图版，在尚无实测记录的工序、批次、件号和测点下查询历史，应返回 `data.total=0`、`data.rows=[]`。保存后可查原始记录，企业规则签核前全部待复核。 |
| 401 | 收到「桌面授权无效」时，核对授权码绑定的用户、设备、有效期和撤销状态。 |
| 403 | 收到「请核对企业反馈权限」时，核对账号状态、企业成员映射和生效时间。 |
| 404 | 收到「图纸或反馈记录不可用」时，按 `jobId` 查归档结果、用户、设备和归档时间。若接口路径本身返回 404，先核对运行中的 JAR 是否已更新。 |

## 检验气泡草稿部署

1. **补齐增量 SQL。** 在已有 RuoYi 库上依次核对 `sql/cad_hermes_desktop.sql` → `sql/cad_hermes_desktop_activity.sql` → `sql/cad_hermes_drawing_feedback.sql` → `sql/cad_hermes_drawing_balloon.sql`。已启用实测的环境只需执行最后一项，创建 `cad_drawing_balloon` 表。每次保存追加一条修订，保留旧版布局。
2. **重新打包并重启后端。** 更新 `ruoyi-admin/target/ruoyi-admin.jar`，本机按上节使用 `-Build`。桌面端使用包含气泡入口的配套版本。企业规则签核前仅保存检验草稿。
3. **核对读写权限。** 读取、保存和重试都须携带 `X-Cad-Desktop-Key` 和 `X-Cad-Desktop-Device`。有效授权绑定的账号须为已生效的 `cad_feedback_member` 成员，普通成员可用 `can_manage=false`。按当前租户、用户和设备隔离草稿。`cad_desktop_drawing_archive.id` 须匹配当前图版 `jobId`，归档用户和设备须与授权一致，且 `created_at >= valid_from`。

| 接口 | 请求与回执 |
| --- | --- |
| `POST /cad/desktop/balloons/read` | 提交 `jobId`、`operation`（工序）和 `mode`（按组 `group` 或逐孔 `hole`）。各工序和模式独立修订。首次读取返回 `data.revision=0`、`data.rows=[]`，后续读取返回最新草稿。 |
| `POST /cad/desktop/balloons` | 增加当前 `revision`、`rows` 和本次提交的 `requestId`（UUID）。选取部分特性时附带 `itemIds`。成功后 `data` 返回完整草稿，修订号加一。回执丢失时原样重试，服务端返回该请求的原修订，保留后续修订。 |

**分次装夹。** 桌面端将装夹次序附在工序名末尾，如「20 铣削（第2次装夹）」。完整名称最多 64 个字符，气泡、实测、反馈与作业表使用同一名称。不分装夹时沿用原工序名。

**检验范围。** 使用部分特性前，先完成下节检验清单归档部署并更新后端与桌面端。`itemIds` 取图版清单里的 1～2048 个唯一特性 ID，每个最长 512 个字符。勾选特性后包含该特性的全部测点。省略字段表示全图。旧草稿的 `rows_json` 数组继续按全图读取，部分特性以 `{rows,itemIds}` 一并保存。历史无检验清单的图版只支持全图。服务端按已存修订核对出表范围，历史下载使用出表时的排布和范围。

两个接口的 HTTP 状态码与响应体 `code` 一致。401 核对授权码和设备绑定，403 核对账号及企业成员生效时间，404 核对图版归档及归属。

- **400** 核对图版 UUID、工序和模式。保存时提交 1～2048 行，每行包含 `key`、`number`、`signature`、`center`、`locked`、`retired`。标识和编号各自唯一，锁定项须有中心坐标。
- **409** 重新读取最新草稿并核对修订号。已有气泡须保留原编号，移除时保留该行并设置 `retired=true`。修改请求内容后使用新的 `requestId`。

## 检验报告草稿部署

1. **先执行增量 SQL。** 桌面授权、图版归档和企业成员就绪后，依次核对 `sql/cad_hermes_drawing_measurement.sql` → `sql/cad_hermes_drawing_balloon.sql` → `sql/cad_hermes_drawing_report.sql`。已部署报告的环境也须重跑最后一项。该脚本按需创建 `cad_drawing_inspection_archive`、`cad_drawing_revision` 和 `cad_drawing_report`。备份时一并保留图版主记录、父子版关系、检验清单、气泡排布和 Excel 二进制文件。
2. **先更新后端，再更新桌面端。** 重新打包并重启 `ruoyi-admin/target/ruoyi-admin.jar`，本机使用 `-Build`。新版桌面端会核对清单回执。企业规则和模板签核前仅生成检验草稿，未测、待复核及复验状态按原记录保留。
3. **核对权限。** 三个接口均使用 `X-Cad-Desktop-Key` 和 `X-Cad-Desktop-Device`，复用气泡的成员生效及图版归档校验。普通成员可在本人当前租户、设备和图版范围内操作。回看旧报告和重试创建时同样校验权限。

**出图归档。** 新版阀杆、法兰向 `POST /cad/desktop/drawing-archive/{id}` 发送 DWG、PDF 和 multipart 文件字段 `inspection`。附件 `inspection.json` 采用 UTF-8、`application/json`，最大 8 MiB。根字段为 `schemaVersion=1`、`jobId` 和 `items`。改版额外传 `parentId`，取自同版检验快照的直接父版标识，重试须保持一致。每项包含 `itemId`、共用的 `design` 和测点 `positions[{id,label}]`。全版保留 1～8192 个非参考测点。`design` 与实测设计字段一致，`positionLabel` 取各自的 `label`。

图纸、企标引用和清单在同一事务内保存。带附件时，成功回执须为 HTTP 200、`code=200` 且 `data.inspectionArchived=true`。原样重试按标注和测点核对，允许换序。同版更换文件、增删清单或改动测点会返回 409。历史无清单图版继续按既有气泡和实测规则校验。若需要独立核对，请按新版本出图。

三个接口均提交 `jobId`（当前图版）、`operation` 和 `mode`。成功时返回 HTTP 200、`code=200` 和 `data`。

| 接口 | 附加参数与结果 |
| --- | --- |
| `POST /cad/desktop/reports` | 提交已保存的 `revision`、`batch`、`piece`、`requestId`（UUID）和 1～8192 个 `points`。每点包含 `key`、`number`、`signature`、`itemId`、`positionId`、`change` 和 `design`。服务端锁定归档，核对当前布局并读取同工序、批次、件号下各测点的最新实测。回执含报告 `id`、范围、请求号、UTC 创建时间 `createdAt`、总点数 `pointCount` 和已测数 `measuredCount`。 |
| `POST /cad/desktop/reports/history` | 提交从 1 起的 `page`。返回 `rows` 和 `total`，包含该范围所有修订、批次和件号，最新在前，每页 10 份。 |
| `POST /cad/desktop/reports/read` | 提交报告 `id`。返回 `meta`、创建时冻结的 `plan` 和 Base64 编码的 `xlsx`。桌面端使用同版本地图纸和历史布局还原矢量气泡图。 |

首次联调可在保存排布后创建草稿，复测或重排后按原报告 ID 回看，核对 Excel 与布局仍为创建时的版本。回执丢失时原样重试可取回原回执。需要反映新实测或新排布时，以新请求号另建草稿。

Excel 有新增、待复验或停用号时附「改版清单」，按显示号排序。同一气泡的多个测点共用一条变更记录，测量状态逐点保留在「检验作业表」。停用号取自出表时的排布快照，旧键缺少特性依据时对应字段留空。报告按 ID 下载归档文件。联调时可在重排后另建报告，再按原 ID 下载核对旧版内容。

400 核对字段及重复测点，401 核对桌面授权，403 核对企业成员，404 核对图版归档和报告所属范围。生成报告返回 409 且顶层 `reason=INSPECTION_MISMATCH` 时，核对同版清单的测点、标注句柄、设计值和 CAD 回读。其余 409 核对修订、气泡覆盖、编号、签名、最新实测及请求号复用情况。413 核对单个归档文件 8 MiB 或 Excel 64 MiB 的大小限制。

## 图纸反馈修复版

1. 在已有图版归档和企业成员配置的库上重跑 `sql/cad_hermes_drawing_feedback.sql` 和 `sql/cad_hermes_drawing_report.sql`。前者按需创建工单修复快照表 `cad_feedback_repair`，后者按需创建父子版索引表 `cad_drawing_revision`。先升级后台，再更新管理端和桌面端。备份时连同反馈事件和检验清单一起保留。
2. 管理员需具备 `cad:feedback:manage` 和本企业有效的 `can_manage` 身份。打开原工单，认领后选择“提交验证 → 已修图”。系统从 `GET /cad/manage/drawing-feedback/{id}/repairs` 读取候选。两版须来自同一成员有效期内的同一账号和设备，均有检验清单，图纸族和零件类型一致，改版直接引用工单原版。两版可以乱序归档。历史记录缺父版或清单时，可从原图重新改版。对仅需说明的工单选择“未修图”。
3. 核对原图和修复版的孔数、尺寸、极限及注法变化，填写回归结果和处理说明。`POST /cad/manage/drawing-feedback/{id}/transitions` 的 `SUBMIT` 动作成对接收 `repairJobId`、`regression`（1～1000 字符）。后台重新核对候选并计算差异，将快照和事件写入同一事务。重试沿用原请求号和全部原字段。
4. 另一位处理人复核通过或退回。两端工单详情的 `events[].repair` 保存该次的 `jobId`、归档时间 `createdAt`、差异 `changes[{name,before,after}]` 和回归结果 `regression`。差异覆盖归档检验项，图层和图形排布需打开图纸复核。法兰原图及修复版均在本机会话中时，用户可从原工单打开联动对比。退回、重提或重开后可追溯每次记录。

## C05 孔数缺陷回归与绘图质量

1. 部署时依次执行 `sql/cad_hermes_drawing_feedback.sql`、`sql/cad_hermes_drawing_report.sql`、`sql/cad_hermes_drawing_regression.sql`。已完成上节升级的库只需执行最后一个脚本，创建回归样本表 `cad_feedback_regression`。先升级后台，再更新管理端。沿用「图纸反馈中心」权限 `cad:feedback:manage`，操作人须为本企业有效成员且 `cad_feedback_member.can_manage=true`。
2. 在「图纸反馈中心」查看已解决的「孔位」工单，进入「孔数缺陷回归审核」。修复版须经另一位处理人验证通过，原图与修复版须为同一用户、设备和图纸族的直接父子版，均有归档检验清单和完整回读。只核单组普通通孔法兰端视图。核对两版孔数、外径、中心孔径、分度圆直径、通孔直径、孔径回读及相对测点。工程师须另行打开两版图纸，确认缺陷确为孔数错误、仅改孔数、首孔角和旋向均未变，再勾选授权本企业使用脱敏样本，点「确认入集」。
3. 在「回归集」对「可用」样本点「下载 JSON」。每次验证通过的工单修订只能入集一次。重开工单后，旧样本保留为「已暂停」，停用下载。再次验证通过后，按新修订重新审核入集。
4. 旧清单未记录首孔角和旋向，脚本固定从 0° 起逆时针等分，独立重放两版，核对孔数、上述四项直径、孔径回读及相对孔位。实际首孔角和旋向以工程师核图为准。在 `cad-hermes` 目录用 Node.js 24.22.3 执行以下命令，将 `<样本.json>` 替换为下载文件路径。

   ```text
   node --import tsx/esm apps/desktop/scripts/cad-regression.ts <样本.json>
   ```

5. 在「图纸反馈中心」打开「绘图质量」，按本企业图版归档日期（含起止日，默认不限）和归档检验清单的 `design.ruleVersion`（精确匹配）筛选。点击分子或分母查看明细，分母为零时显示「暂无数据」。
   - 首版为 `jobId = drawingId` 且无父版的图版。取截至当前的最新评价，撤回计为未评价。首版评价覆盖率 = 已评价首版数 / 全部首版数，首次通过率 = 通过首版数 / 已评价首版数。
   - 反馈解决率 = 当前已验证解决的工单数 / 同批归档图版的有效工单数。按工单计数，重开后从已解决数中扣除。

## 企业知识与方头对边规则

1. 在已启用桌面归档和图纸反馈的库中，依次执行 `sql/cad_hermes_rule_source.sql`、`sql/cad_hermes_drawing_rule.sql`、`sql/cad_hermes_rule_usage.sql` 和 `sql/cad_hermes_rule_menu.sql`。同步部署管理端、后端和桌面端。备份包括资料原件、请求记录、候选、发布历史及图版引用。
2. 为本企业生效的 `cad_feedback_member.can_manage=true` 成员分配企业知识菜单 `cad:rule:list`，按岗位添加 `cad:rule:edit`（资料和候选）、`cad:rule:review`（审核）、`cad:rule:publish`（发布与回滚）。从图纸反馈中心转入还需 `cad:feedback:manage`。菜单脚本仅建权限项，角色由管理员配置。
3. 在「企业资料」导入单份不超过 8 MiB 的图框、企标或图纸。填写系列、版次、资料状态及原文位置。同企业按原件摘要去重。提取不到正文时可下载原件核对和重试解析。作废资料仅供查阅。
4. 在资料详情或已解决、已关闭的工单中提候选，填写工序、加工端、对边尺寸（mm）、原文、日期、例外、样图和回归结果。审核前核对当前值、重叠冲突和影响范围。驳回或编辑后另建候选重审。发布前再核对提交时的范围版本。回归依据及结论由经办人录入。
5. 桌面新绘示例为「画阶梯阀杆，单位mm，从左到右Ø30长50、Ø40长90、Ø24长40，系列V1，工序精铣，左端方头按企标长18转角0°」。使用激活账号的企业，按系列、工序和端侧精确匹配。规则有效期按北京时间自然日计算，含首末日。仅该范围最新发布版参与匹配。尺寸冲突需核对后重提，未命中时需提供对边值。
6. 「发布历史」按版本查看审核快照和使用记录。回滚选择历史有效尺寸或取消规则，提交生成新版本。旧图改版沿用原快照。若回退应用，先暂停新规则发布并保留各表和本机图版数据，避免旧客户端丢失企标来源。

| 接口 | 契约 |
| --- | --- |
| `/cad/manage/rule-sources` | GET 分页检索，POST multipart 导入。GET `/{id}` 查预览，GET `/{id}/file` 取原件，POST `/{id}/retry` 重试提取。 |
| `/cad/manage/rule-candidates` | GET 按状态分页，POST 提交。GET `/{id}` 返回候选、当前版本、冲突和同范围图版。POST `/{id}/reviews` 审核。 |
| `/cad/manage/rule-releases` | GET 发布历史，GET `/current` 查指定范围最新版。POST 提交候选 ID、基准版号和说明，`rollbackTo` 为空时发布，0 取消，正数恢复对应历史版。GET `/cad/manage/rule-usage?releaseId=…` 分页查看该版本命中图版。 |
| `POST /cad/desktop/rules/resolve` | 桌面授权和设备校验后按 `series`、`operation`、`end` 查询，返回 `data.rule`，无匹配时为 null。 |
| `POST /cad/desktop/drawing-archive/{id}` | multipart 可附 `ruleUsage` JSON，含范围、`releaseId`、`version`、`side`。命中时核对租户、版号和原尺寸，未命中时发布 ID 为空、版号为 0。图版和引用在同一事务归档。 |

管理端分页使用 `pageNum`、`pageSize`（1～50）。写操作携带 UUID 格式的 `requestId`。网络中断原样重试，收到 409 先刷新核对原件、冲突或基准版本。
# CAD 技能意图路由

在桌面管理端「技能发布 → 技能意图路由」维护技能组路由说明、成员技能版本和自动路由开关。草稿仅供管理员编辑和预览。发布绑定精确技能包版本，撤回后停止新自动路由。回滚将发布指针切换到指定修订，保留当前草稿。已上架过的版本在升级后仍可由发布中的组引用。手动下架某版本后，该版本停止参与路由。桌面端要求技能本机已启用且版本兼容。

## 首次部署

1. 备份数据库，执行 sql/cad_hermes_skill_releases.sql。该脚本创建技能发布历史和技能组修订表，并保留原技能包接口及记录。
2. 重新构建并部署 ruoyi-admin 后端和 ruoyi-ui 管理端。只更新后端 JAR 不会带上管理页面。
3. 构建和发布新版 Windows 桌面端，使其带有动态技能目录同步、精确版本下载和语义路由入口。现有桌面版本继续使用旧技能目录和手动入口。
4. 管理员打开技能意图路由，编辑默认技能组的典型任务、排除场景、组级和成员级自动路由及精确版本。确认成员工具已由客户端注册后发布。
5. 新设备安装正式桌面端、激活并在技能页启用相应技能。技能启用状态保存在本机，换电脑后需在新设备启用。在线发布目录刷新后，桌面端会下载并校验自动路由需要的技能版本。

## 接口

| 路径 | 用途 |
| --- | --- |
| GET /cad/manage/skill-groups | 管理员读取草稿、当前发布修订和历史修订。 |
| GET /cad/manage/skill-groups/{id}/revisions/{revision} | 读取指定修订或预览。 |
| PUT /cad/manage/skill-groups/{id} | 保存不可变草稿修订。 |
| POST /cad/manage/skill-groups/{id}/revisions/{revision}/publish | 校验并发布草稿修订。 |
| POST /cad/manage/skill-groups/{id}/revisions/{revision}/rollback | 恢复指定历史修订的发布状态。 |
| POST /cad/manage/skill-groups/{id}/withdraw | 撤回当前发布修订。 |
| GET /cad/desktop/skill-catalog | 设备鉴权获取发布的技能组与精确技能版本。 |

桌面端目录同步和设备验收必须使用已部署的新客户端。新组和新成员默认关闭自动路由。启用前先用自然语言验证命中、近邻排除、旧目录拒绝及宿主工具权限；目前生产服务器部署和干净电脑验收需在发布窗口完成。
