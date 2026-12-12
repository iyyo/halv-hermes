# 启动所有权独立复核

作者 wwj，2026-12-10，task_420794e2d4b6，供 item36 汇总。

## 结果

本次已独立复现并确认，上轮提出的 editor PID 尚未交给 helper 时宿主退出的缺口，在已发布 PID、未发送 connect 帧的验收场景中得到修复。业务源码只读，新增独立 QA 探针和本报告。

## 生产路径

- `cad-native-launch.ts:66` 将实际 Node 宿主 PID 传给 helper，72 行请求启动，75 行才发 connect 帧。Node 不再 spawn editor。
- `cad-native-windows.ts:19` 的 StartOwned 打开宿主句柄，创建 editor 并保留 editor.Handle，31 行设置 KILL_ON_JOB_CLOSE 并执行 AssignProcessToJobObject。失败时 Kill/WaitForExit 后抛出 cad_editor_ownership_failed。成功后建立宿主退出 watcher。
- helper 101 行接收 StartOwned 返回的实际 Process，103 行核对 MainModule.FileName，104 行发布 PID，105 行等待 connect。PID 发布前已持有句柄和绑定 Job。
- 连接后仍核对实际管道服务端 PID、当前用户 ACL 和已加载插件路径。finally 使用保留的 Process 对象清理该 editor，没有新增按名称或全局 PID 枚举清理。
- Node 正常 close 关闭 helper.stdin 并等待 helper 真实退出。Relay 在输入 EOF 或管道关闭时返回，finally 关闭专属 editor。正常 Relay 结束路径本轮为源码核对，实际探针覆盖的是 connect 前 EOF。
- Plugin/WriterLifetime 本轮未改，原写锁与同步 Run 停止等待仍由既有 smoke 覆盖。

## 独立 Windows 探针

执行 `D:/node-v24.22.3-win-x64/node.exe .codex/tasks/cad-launch-owner-qa-probe.mjs`。探针提取当前生产 helper 的 C# 定义、启动段及 finally，使用无害 Node 常驻进程替代 AutoCAD，全部五轮复用同一新建临时目录，结束后删除该目录。签名、ACL、NETLOAD 和管道连接未进入本探针。

| 场景 | helper PID | editor PID | 实测 |
| --- | --- | --- | --- |
| 发布 PID 后未发 connect，强杀 Node 宿主，第一轮 | 27868 | 44704 | 两者退出 |
| 同 root 重复上述操作，第二轮 | 9380 | 20524 | 两者退出 |
| connect 前关闭宿主输入 EOF | 18624 | 31240 | 两者退出，host_eof |
| 发布 PID 后强杀 helper | 22184 | 47920 | Job 清理 editor，两者退出 |
| 将 AssignProcessToJobObject 的 Job 参数定向换为零句柄 | 22468 | 42940 | cad_editor_ownership_failed，两者退出 |

Job 失败探针仅在内存脚本中替换调用参数，并在创建 editor 后输出测试 PID，用于独立确认失败分支清理。探针没有修改业务实现。所有退出检查使用 OS PID 存活查询，最多等待五秒。记录的 helper/editor 全部退出，无残留测试进程。

## 定向检查

- Node 24.22.3，Vitest 4.1.11，19:59:08 开始，8.00 秒完成。launch-owner、lifetime、transport、readiness、executor 五文件 35/35 通过。
- `pnpm exec tsc -b apps/desktop/tsconfig.host.json apps/desktop/tsconfig.client.json --pretty false`，退出 0。
- 既有 Release WireSmoke.exe 四项通过，包含跨进程 writer 锁持有与释放检查。本轮未重建原生，前轮独立构建证据见 cad-native-lifecycle-qa-20261210.md。
- 本轮所属 launch、windows、launch-owner.spec 文件 git diff --check 通过。

## 签名后实机缺口

当前 CadBridge.dll Authenticode 为 NotSigned。仍需受信签名 DLL、相应 signer SHA256 pin 和私有 root 部署配置，才能执行正式 helper 全链路。

本轮未启动 AutoCAD，未操作用户实例或图纸。真实 NETLOAD、正式 ACL/模块核验、在途 DWG 时宿主/helper 退出、正常 Relay 结束和同 root AutoCAD 恢复重连仍待实机验收。替身进程证明已执行的 Windows 进程所有权与 Job 清理场景，无 CAD smoke 证明其覆盖的锁行为。
