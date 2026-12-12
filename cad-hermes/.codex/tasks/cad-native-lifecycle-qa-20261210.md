# CAD 生命周期独立复核

作者 wwj，2026-12-10。task_23593d805bbc，供 item36 汇总。业务源码只读。

## 执行结果

- Node v24.22.3，19:34:20 启动九文件定向 Vitest，49/49 通过，16.99 秒。覆盖 executor、journal、session、save、transport、readiness、panel、task、lifetime。
- host/client 使用 `pnpm exec tsc -b apps/desktop/tsconfig.host.json apps/desktop/tsconfig.client.json --pretty false` 定向检查。
- 默认 Program Files/dotnet 只有运行时。改用 `%TEMP%/cad-bridge-dotnet8-verified/dotnet.exe` SDK 8.0.419，CadBridge Release 指定 `-p:AutoCADDir=D:/AutoCAD/AutoCAD 2026`，零警告零错误，2.95 秒。WireSmoke Release 零警告零错误，1.73 秒。
- 新构建的 WireSmoke.exe 四项全部通过，输出 wire、draft registry、export path、writer lifetime passed。
- 所属生命周期七个源码/测试文件 `git diff --check` 通过。

## 调用与锁证据

`main.ts` 555–559 创建 CadNativeHost、调用 connect、在 will-quit 调 dispose。Host connect 等待上一 close，再 launch，attach 返回 false 或抛错均 await transport.close。进程所有者持有本次 spawn 的 ChildProcess，close 幂等并等 helper/editor 的真实 exit。四项生命周期测试中的子进程是实际 Node 进程，无关进程存活检查通过。attach 对象由测试替身提供。

launch 传入四项 CAD_BRIDGE 环境变量，HOST_PID 指向实际管道客户端 helper。helper 打开 editor 的 Process.Handle 后核对 MainModule 路径，连接后核对实际 pipe server PID、ACL 和已加载插件路径，finally 仅清理该 editor。正常关停使用本次 ChildProcess 和保留进程句柄，没有全局进程名清理。

Plugin 的 OnIdle 用 WriterLifetime.Run 包住完整同步 store.Run。HostExited、Serve finally、Terminate 共用 Stop。Stop 先拒绝后续 Run，再等待互斥区内工作结束，最后释放 lease。WriterLifetimeSmoke 在工作暂停期间启动 Stop，独立 WireSmoke 子进程争用同 root 必须返回 11，工作释放后另一子进程必须返回 0。此次重新构建后该探针通过，确认跨进程锁保持和释放。

## 仍需责任 worker 核对的退出窗口

`cad-native-launch.ts` 的 editor spawn 到 `exchange({ pid })` 之间存在宿主突然终止窗口。此时 helper 尚停在第二次 Read-Config，editor PID 尚未交给 helper；宿主 stdin EOF 会使 helper 退出，finally 中 `$editor` 尚未赋值，宿主自身的 ChildProcess exit 回调也随宿主终止而消失。因此该窗口中的专属 editor 缺少独立存活的清理所有者。

定位为 launch 的 editor spawn/owned.editor/第二次 exchange，以及 `cad-native-windows.ts` 的 `$target = Read-Config`、`$editor = $candidate` 和 finally。可复现步骤是在 editor spawn 成功后、向 helper 写第二帧前终止宿主，检查专属 editor 是否残留。当前签名材料缺失，正式启动路径在签名核验处拒绝，未执行该 AutoCAD 窗口实机复现。本项是源码可达退出缺口，现有四项生命周期测试未覆盖宿主硬退出且 helper 尚未接收 PID 的情形，交责任 worker 决定修复及补验。

## 实机边界

重建前 DLL Authenticode 状态为 NotSigned。缺受信签名 CadBridge.dll、对应证书 DER SHA256 pin，以及实际私有 bridge root 的部署配置。当前已有 AutoCAD PID 14848、22120、45372，本轮均未操作。

真实签名插件 NETLOAD、正式 PowerShell helper 全链路、在途 DWG 时 helper/host 退出、实际文档恢复和同 root 专属 AutoCAD 重连均未验收。此次 Node 子进程和无 CAD smoke 仅证明各自已执行范围。
