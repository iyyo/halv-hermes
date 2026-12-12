# 宿主硬退出清理修复

## 实现

专属 editor 改由 PowerShell helper 创建。发布 editor PID 前，helper 保留实际进程句柄、核对执行文件路径，并将 editor 加入 KILL_ON_JOB_CLOSE 的独立 Windows Job。helper 同时持有宿主进程句柄并监听退出。Node 正常清理关闭输入并等待 helper 退出，保留签名、ACL、管道服务端 PID 与已加载插件核验。原生 WriterLifetime 与在途同步 Run 的停止等待保持原实现。

## 文件范围

- apps/desktop/src/cad-native-launch.ts
- apps/desktop/src/cad-native-windows.ts
- apps/desktop/tests/cad-native-launch-owner.spec.ts
- apps/desktop/native/cad-bridge/README.md

## 验证

新增 Windows 跨进程回归执行生产 helper 的启动、进程归属和 finally 代码，以无害 Node 进程代替 AutoCAD。在收到 editor PID、尚未发送 connect 帧时强杀中间 Node 宿主，确认 editor/helper 均退出，在同一临时目录连续两次启动。19:54 单测通过，两轮共 1.89 秒。初次只有 EOF 清理的实现被该回归检出遗留，加入 Windows Job 后通过。

最终 Node 24.22.3 回归于 19:55 执行，14 文件 68 项全部通过，耗时 7.64 秒。host/client tsc -b 与所属文件 git diff --check 退出 0。调试失败期间留下的四个无害 Node 测试进程已按记录 PID、绝对 exe 和完整测试命令逐项核对并清理。

测试隔离替换了签名、ACL 和管道连接部分。真实签名插件加载及 AutoCAD DWG 实机仍由独立验收执行，本轮没有启动用户 AutoCAD 或操作图纸。同目录启动回归确认进程清理，原生同目录 writer 锁与在途 Run 释放继续由既有跨进程 smoke 覆盖，本轮未修改该部分。
