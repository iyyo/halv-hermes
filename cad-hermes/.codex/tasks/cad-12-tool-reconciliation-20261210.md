# CAD-12 未知调用核对与本机启动证据

作者 wwj。依据需求 1.1 和 `C:/Users/drem/.codex/tmp/cad12-version-qa-task89b461/report.md`。

## 修改位置

- `DrawingJobController.java` 增加管理员核对入口，操作者来自现有安全主体。请求只提供任务、工具和调用 ID。
- `DrawingToolInvocations.java` 复用任务与版本关联、撤销检查、已有调用行和任务行锁。派发标识随认领保存。可信回执到达后在事务中重验并更新调用，原子写入操作者、回执编号、时间和结论。相同已核对操作重复提交回读成功；原调用只能回读，迟到执行响应无法覆盖已封存结果。历史未知记录缺派发标识时保持暂停，无回填。
- `DrawingTools.java` 向原版本 HTTPS 端点发送关联标识，核对用同端点只读 GET。终态回执须匹配派发标识，并明确确认停止以及最终审核结果。连接器必须履行该协议。`cad_hermes_drawing_tools.sql` 新增派发标识与核对审计表。后台管理文档记录协议。
- `DrawingToolHttpTest.java` 与 `DrawingToolInvocationsTest.java` 覆盖普通角色拒绝、无证据、撤销、并发和重复核对、Spring 上下文重启后恢复、完成结果回读、迟到响应及审计写失败时回滚到未知。

## 独立复测

```powershell
mvn -B -f ../cad-hermes-admin/pom.xml -pl ruoyi-admin -am '-Dtest=DrawingToolHttpTest,DrawingToolInvocationsTest' '-Dsurefire.failIfNoSpecifiedTests=false' package
```

最终 Maven 打包成功，真实回环 Tomcat HTTP 1 例，隔离 H2/JDBC 6 例通过。HTTP 回归使用身份和连接器传输替身，回执解析走实际校验。审计约束故障注入返回现有业务 500，调用状态继续 `unknown`。真实连接器终态协议、JWT/Redis、MySQL 表迁移及跨 JVM 并发仍待独立验收。管理页面和通用 MCP 仍未实现。

## 本机桌面实测

在 Node 24.22.3 下用 `pnpm run start:desktop`，分别设置独立 `DSH_HOME` 和 `DSH_DESKTOP_USER_DATA_DIR`，关闭调试工具自动打开并选择独立调试端口。本次 profile 为 `C:/Users/drem/AppData/Local/Temp/cad-visible-qa-da5f5e1c-ecba-4b30-a281-ffe4d5254feb/profile`。正常准备运行时并启动 Electron，显示正式「激活 HALV CAD」窗口。提交合成非凭据输入后显示「激活失败。请检查网络连接和本机凭据存储后重试。」截图 `C:/Users/drem/.codex/tmp/cad-visible-activation-20261210.png`，460×310，SHA-256 `C109FA070BF07B55333F8168E8494315B2AE265C112C818A740892B662607577`。

本机 `127.0.0.1:8080` 和 `6379` 未监听，Docker Desktop Linux Engine 管道不存在，未找到本机 Redis 可执行文件。真实激活依赖隔离 MySQL、Redis 和当次后台签发的有效设备码。AutoCAD 2026 PID 14848 存在，但当前无可抓取窗口。桌面 `apps/desktop/src/main.ts:534` 的正式 readiness 固定返回 `undefined`，真实 CAD 握手与试画仍需原生适配器。未打开或修改现有图纸、未操作既有库、未部署合并。
