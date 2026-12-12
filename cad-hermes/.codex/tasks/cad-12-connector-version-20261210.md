# CAD-12 连接器版本开发自验

作者 wwj。依据需求 1.1 和 `C:/Users/drem/.codex/tmp/cad-12-jackson3-independent-qa-20261210.md`。

## 变更清单

- `cad-hermes-admin/sql/cad_hermes_drawing_tools.sql` 新增 `cad_drawing_tool_version`，以工具 ID 和版本号为主键，保存 HTTPS 端点及服务端凭据引用。版本 1 预留给历史数据。生产应用只读该表，迁移通过追加新版本完成。数据库管理员仍可直接修改数据，生产运行账号应只授予该表 `SELECT`。
- `DrawingProfileController.java` 的正式发布接口接受 `toolIds: [1]` 和 `toolVersion`，在现有发布事务内记录选定版本。回滚是发布一个选用历史连接器版本的新修订。历史接口返回 `toolVersions`。
- `DrawingJobController.java` 的任务绑定响应新增 `toolVersions`，继续提供 `toolIds`。任务通过固定出图配置修订锁定工具版本。端点、引用和密钥都留在后台。
- `DrawingToolInvocations.java` 按设备、任务、固定修订和版本认领调用，实际记录选定版本。续用原有参数摘要、去重和未知结果暂停。版本 1 及缺失配置可回读授权范围内匹配的已完成结果，缺少可信端点或凭据时新派发返回 409，保留原有未知记录。撤销作用于工具的所有版本。
- `DrawingTools.java` 使用选定端点和凭据，不再读取单一部署 URL。引用对应 `cad.drawing.tool-credentials.<引用>`，由运维维持其服务端语义。端点或凭据身份变更须登记新版本。
- `DrawingToolHttpTest.java` 与 `DrawingToolInvocationsTest.java` 更新隔离回归，`cad-hermes-admin/doc/desktop-management.md` 更新发布、迁移和兼容说明。

## 验证与独立复测

```powershell
mvn -B -f ../cad-hermes-admin/pom.xml -pl ruoyi-admin -am '-Dtest=DrawingToolHttpTest,DrawingToolInvocationsTest' '-Dsurefire.failIfNoSpecifiedTests=false' package
node --version
node node_modules/typescript/bin/tsc -b apps/desktop/tsconfig.host.json
node node_modules/vitest/vitest.mjs run apps/desktop/tests/cad-drawing-tool.spec.ts
```

Java reactor 打包通过，6 例通过，包含真实 Tomcat 回环发布、绑定、调用和撤销。测试覆盖版本 2 旧任务在版本 3 发布后仍使用原端点、新任务使用版本 3 和服务端凭据、回滚后第三个任务使用版本 2、旧版本 1 结果回读与新派发拒绝、缺版本和缺凭据拒绝发布。关闭并重启 Spring/Tomcat 上下文，保留隔离 H2 数据后，原 ID 回读零执行，新 ID 仍沿用原版本。Node 24.22.3 的 TS 引用构建通过，桌面工具 5 例通过。

本轮使用隔离 H2 和远程审核、用户身份替身，验证版本解析传给实际出站函数的配置。真实 TLS 发包、MySQL DDL/权限与跨 JVM 重启、真实 JWT/Redis 留待独立 QA。未操作既有库、未部署、未合并。通用 MCP、管理 UI 和未知结果人工解除仍待实现，桌面实际绘图仍依赖 CAD 就绪适配器。
