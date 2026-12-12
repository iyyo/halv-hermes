# 专属 CAD 生命周期修复

作者 wwj，日期 2026-12-10。task_5ece380972ff，ctx_7a53c2fbbecc。实现交付，等待独立 QA。

## 根因与处理

此前 attach 失败只关闭 PowerShell helper，专属 editor 被 unref 后继续运行。插件 HostExited 仅取消管道等待，writerLease 仍由存活进程持有。此次清理覆盖启动失败、attach 返回 false、attach 抛错、helper 退出、宿主取消及卸载。

cad-native-process.ts 记录本次 spawn 返回的 helper/editor 子进程对象。close 幂等并等待两者 exit，专属 editor 不再 unref。helper 意外退出触发该 editor 清理。CadNativeHost 在清理完成后才结束失败连接或启动同 root 后继连接。没有进程名枚举、全局 PID 扫描或用户实例清理。

Windows helper 对本次收到的专属 editor PID 打开进程句柄并核对 exe 路径，再进行管道连接身份校验。宿主崩溃关闭 stdin 后 Relay 结束，helper finally 关闭管道并清理该句柄对应的 editor。插件独立处理 helper 消失，即使 editor 无法退出，也会停止后续写入并在当前同步 Run 结束后释放锁。

WriterLifetime 用停止标记阻止后继 Run，用互斥区覆盖完整同步原生操作。Stop 在操作返回后释放 lease，重复 Stop 幂等。Plugin 的 HostExited、Serve finally 和 Terminate 共用 Stop，关闭命令接收通道。已经排队但未开始的请求无法越过停止标记。

## 精确文件范围

- 桌面源文件 apps/desktop/src/cad-native-launch.ts、cad-native-process.ts、cad-native-windows.ts、cad-native-host.ts。
- 桌面测试 apps/desktop/tests/cad-native-lifetime.spec.ts。
- 原生源文件 apps/desktop/native/cad-bridge/Plugin.cs、WriterLifetime.cs。
- 原生测试 tests/WriterLifetimeSmoke.cs、RegistrySmoke.cs、Program.cs、WireSmoke.csproj，以及该目录 README.md。

原生范围由 coordinator 消息 msg_8f2543528163 确认授予，其他 worker 改动保留。

## 实际验证

- Node 24.22.3、Vitest 4.1.11，19:28:36 执行九文件 49 项通过，11.03 秒。原有八文件 45 项加生命周期四项，覆盖返回 false/抛错 attach 清理等待和重连、helper 退出、真实 Node 子进程退出及无关子进程保留。
- 最终幂等调整后，19:30:25 再跑生命周期四项全通过，746ms。
- Node24 host/client tsc -b 均退出 0，最终修改后重跑通过。
- .NET SDK 8.0.419，CadBridge Release 构建零警告零错误，7.19 秒。
- Wire、DraftRegistry、ExportPath、WriterLifetime 四项 smoke 通过。WriterLifetime 探针在同步写入中启动 Stop，并用独立进程尝试同 root 锁，写入结束前返回冲突 11，结束后新进程成功取得锁返回 0，停止后的 Run 被拒绝。
- 所属文件 git diff --check 通过。

## 待独立复验

四项生命周期测试的 attach 身份为测试替身，真实 Node 子进程清理及跨进程文件锁使用实际操作系统进程。真实签名插件 NETLOAD、AutoCAD 在途 DWG 操作和正式 helper 全链路仍待签名材料及独立实机验收。本轮未启动 AutoCAD 或触碰任何现有图纸。

清理等待采用实际 exit 确认，没有把超时视为进程已停止。若 OS 拒绝结束专属实例，连接清理保持等待，后继同 root 启动不会跳过此状态。强制结束专属 CAD 后的在途结果继续由既有日志与 DWG 标记核对。
