# CAD-12 受管法兰审核开发自验

需求 1.1 要求规划只能使用任务授权的远程工具，最小化出站字段，按调用 ID 去重和回读，结果未知时暂停。此前独立 QA 报告 `C:/Users/drem/.codex/tmp/cad-windows-device-path-qa-20261210.md` 记录的是保存路径验收。本轮处理 CAD-12 工具授权与派发。

## 正常入口和修改位置

- `apps/desktop/src/cad-drawing-ipc.ts` 通过 `cad-drawing-planner.ts` 读取后台任务绑定。在 SSE 正常结束、尺寸与原始输入一致且几何检查通过后，才调用 `apps/desktop-host/src/cad-draft-tool.ts` 导出的受管审核，HTTP 实现在同包 `cad-managed-tool.ts`。只发送五项尺寸，调用 ID 由任务、工具和尺寸确定。未知结果沿既有规划失败事件持久化，显式重试同一配方沿用原 ID。独立工作区 DXF 工具继续使用现有路径。
- `tsconfig.base.json` 和 `apps/desktop/tsdown.config.ts` 分别解析源码和构建产物中的宿主入口，桌面主进程 bundle 内含实际调用代码。
- `cad-hermes-admin/ruoyi-admin/src/main/java/com/ruoyi/web/controller/cad/` 中，`DrawingProfileController.java` 在发布事务里写入工具版本，`DrawingJobController.java` 暴露任务绑定、工具调用和管理员撤销入口。`DrawingToolInvocations.java` 复用 `DesktopKeys` 校验设备授权，在任务的固定配置修订中校验工具版本。`DrawingTools.java` 实现 HTTPS 法兰审核连接器，设定完整响应截止时间和 4096 字节上限。
- `cad-hermes-admin/sql/cad_hermes_drawing_tools.sql` 新增三张 InnoDB 表。调用事务先锁任务行 `SELECT ... FOR UPDATE`，随后按 `(job_id, invocation_id)` 主键插入 `running` 认领。认领提交后才联系连接器。相同 ID 和参数回读已完成结果，参数冲突返回 409。一次执行未知或最终写入失败时，任务中现有的 `unknown` 或 `running` 会阻止新旧 ID 再次派发。撤销在派发前和结果返回前复查，已发出的调用可以继续执行。
- `README.cad.md` 和 `cad-hermes-admin/doc/desktop-management.md` 记录调用及撤销方式。`ruoyi-admin/pom.xml` 新增 H2 和 JUnit 测试依赖，测试直接调用 `DrawingJobController`，用真实 JDBC 和 Spring 事务管理器，替换远程审核服务。

## 独立复测命令

在 `E:/halv/cad-hermes` 使用 Node 24.22.3，明确将它的目录置于 `PATH` 首位，使 pnpm 启动的子进程继承同一版本。Java 使用 Temurin 17.0.17，Maven 3.9.11。

```powershell
node --version
node node_modules/typescript/bin/tsc -b apps/desktop/tsconfig.host.json
node node_modules/vitest/vitest.mjs run apps/desktop/tests/cad-drawing-tool.spec.ts apps/desktop/tests/cad-drawing-session.spec.ts apps/desktop/tests/cad-drawing-save.spec.tsx
pnpm --filter @deepseek-ai/dsh-desktop run bundle
mvn -B -f ../cad-hermes-admin/pom.xml -pl ruoyi-admin -am '-Dtest=DrawingToolInvocationsTest' '-Dsurefire.failIfNoSpecifiedTests=false' test
```

桌面回归覆盖正式 IPC、模型改参拦截、未配置工具、客户端不支持的工具、最小请求字段、连接中断及相同 ID 显式重试。Java 回归覆盖异设备、异任务、不同配置版本、同任务相同 ID 和不同参数、跨任务复用 ID、并行调用、撤销前后及执行中撤销、认领前持久化故障、远程故障和结果写入故障。

最终复跑通过。桌面 TS 项目引用构建退出码 0，Vitest 3 个文件共 8 例通过，桌面主进程、预加载和面板 bundle 退出码 0。Java reactor `BUILD SUCCESS`，5 例通过，结果在 `cad-hermes-admin/ruoyi-admin/target/surefire-reports/com.ruoyi.web.controller.cad.DrawingToolInvocationsTest.txt`。运行范围为受影响项目，未执行仓库全量测试或全量构建。

首次桌面类型检查出现 TS6305，原因是新增模块未发射声明。改用增量构建后发现 TS2878，已改为显式源码与产物别名。新增 IPC 测试首跑误把实际 `start` 的字符串返回当作对象，修正夹具后重跑。全工作区 `git diff --check` 报既有后端 UI 文件尾空格与 CRLF，按 CRLF 配置对本轮涉及的已跟踪文件定向检查通过。

## 留待独立验收

当前接入的是后台配置的单个 HTTPS 工具，ID 和版本均为 1。通用 MCP 注册及配置多版本连接器、管理界面选择及撤销操作、未知结果人工核对与解除暂停的入口仍待实现或验收。工具版本对应的连接器语义目前由部署配置维持。测试替身没有覆盖真实 HTTPS、Spring HTTP 路由和管理员鉴权、Redis 或候选 CAD。隔离 H2 验证了事务行为和仓储分支，生产 MySQL DDL、隔离级别、跨进程并发及断电恢复须在新建的独立环境复测。既有 MySQL、生产配置和部署均未操作。
