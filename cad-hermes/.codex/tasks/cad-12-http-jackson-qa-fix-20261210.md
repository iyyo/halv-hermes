# CAD-12 QA-T01、QA-T02 修复报告

作者 wwj。依据 `C:/Users/drem/.codex/tmp/cad-12-managed-tool-qa-20261210.md`。

## 修复前后证据

使用工作区外已有的 `Cad12HttpProbe` 在 Java 17.0.17 复现。设置 `CAD12_OMIT_MAPPER=1` 时 Spring 启动失败，报告缺少 `com.fasterxml.jackson.databind.ObjectMapper`。探针提供旧 Mapper 后，真实 Tomcat 请求仍抛 `HttpMessageConversionException`，Jackson 3 报 `InvalidDefinitionException`，无法构造 `Invocation.arguments` 的 Jackson 2 抽象 `JsonNode`。没有进入设备校验。

旧探针缺少后台通用异常 advice，未处理的 MVC 异常触发容器将请求派发到 `/error`。生产安全链要求该路径认证，认证入口按现有约定写 HTTP 200、业务码 401，遮蔽原始转换异常。探针中普通用户撤销同样在 `/error` 得到 HTTP 200/401。完整后台的全局 advice 也可能直接将异常转换成 HTTP 200 的业务错误。此次在绘图控制器就地处理已知请求和权限错误，保留全局安全链和认证入口。

| 场景 | 修复后 HTTP / 业务码 | 证据 |
| --- | --- | --- |
| Spring 装配 | 成功 | 自动配置提供 `JsonMapper`，实际工具和调用组件可注入 |
| 合法 JSON，缺少或无效设备凭据 | 401 / 401 | `cad_tool_unauthorized`，执行次数为零 |
| 坏 JSON、无效调用 ID、空值、数组或缺尺寸 | 400 / 400 | 转换、Bean Validation 和工具参数验证均通过真实 HTTP |
| 合法设备与任务调用 | 200 / 200 | `data.approved=true`，连接器替身执行一次 |
| 相同调用 ID 改参数 | 409 / 409 | 保留第一次调用结果 |
| 旧摘要和 `approved=false` 的持久结果 | 200 / 200 | 摘要与旧规范化字节匹配，回读旧结果且无新增执行 |
| 匿名撤销 | 200 / 401 | 沿用后台统一认证响应，撤销表零行 |
| 普通账号撤销 | 403 / 403 | `cad_drawing_forbidden`，撤销表零行 |
| 管理员撤销、撤销后调用 | 200 / 200、403 / 403 | 后续调用未新增执行 |

## 修改清单与命令

- 后台 `DrawingJobController.java` 使用 Jackson 3 请求树，局部返回 400 和 403。`DrawingTools.java` 和 `DrawingToolInvocations.java` 注入 Boot 的 `tools.jackson.databind.json.JsonMapper`，沿用原参数顺序、十进制规范化和持久结果结构。
- `DrawingToolInvocationsTest.java` 对齐 Jackson 3 类型。新增 `DrawingToolHttpTest.java`，用临时 H2、真实 Boot MVC 转换、Tomcat 随机回环端口、生产安全链、方法鉴权及设备 JDBC 校验。身份读取和远程审核为替身，使用合成测试值。管理文档记录绘图 HTTP 响应。

```powershell
mvn -B -f ../cad-hermes-admin/pom.xml -pl ruoyi-admin -am '-Dtest=DrawingToolHttpTest,DrawingToolInvocationsTest' '-Dsurefire.failIfNoSpecifiedTests=false' package
node --version
node node_modules/typescript/bin/tsc -b apps/desktop/tsconfig.host.json
node node_modules/vitest/vitest.mjs run apps/desktop/tests/cad-drawing-tool.spec.ts apps/desktop/tests/cad-drawing-session.spec.ts apps/desktop/tests/cad-drawing-save.spec.tsx apps/desktop/tests/cad-drawing-journal.spec.ts apps/desktop/tests/cad-model-provider.spec.ts
pnpm --filter @deepseek-ai/dsh-desktop run bundle
```

Node 24.22.3 的安装目录置于 `PATH` 首位，受影响 TS 引用构建与桌面 bundle 通过，Vitest 5 文件 18 例通过。Java 17.0.17 首次 Maven `test` 和最终 `package` 均为 6 例通过，最终生成重新打包的 `ruoyi-admin.jar`。生产 MySQL、真实 JWT/Redis、真实远程 HTTPS、完整桌面与 CAD 就绪仍无本轮验证。继续保留 QA 报告中工具配置版本锁定和未知结果人工解除的缺口。未使用既有 MySQL 或部署。
