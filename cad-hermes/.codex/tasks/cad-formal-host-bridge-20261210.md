# Formal CAD host bridge

## 状态

- 已核对 v1.1 CAD-01、03、07、09、13。
- 宿主 readiness、执行器、保存 runner、专属启动与恢复入口已接线。原生插件和签名交付由协调者另行安排。
- Node 24.22.3 定向回归、host 类型检查和 desktop bundle 已通过，签名管道与真实 DWG 恢复等待实机验收。

## 原生协议

单连接 UTF-8 NDJSON，请求为 `{id, operation, payload}`，响应为 `{id, result}` 或 `{id, error}`。所有 result 必须包含 `connectionId` 和 `pid`。hello payload 包含 token、challenge，响应另含 protocolVersion=1、product、version、pluginBuild。token 仅使用一次。宿主连接前验证当前用户 ACL、peer PID、受信插件签名。

probe payload 为 challenge，响应重复 challenge，并给出 saved/reopened/verified/disposable=true。仅 hello 成功不能写图。

probe 复用 hello 的 challenge。applyBatch 成功 result 直接包含批次回执字段，与原生当前实现一致。

createDraft payload 为 jobId，响应 jobId/documentId，必须创建项目专属隔离草稿。applyBatch payload 为 DrawingBatch，包含 jobId/documentId/batchId/sequence/payloadHash/operations。响应 receipt，只有事务内实体、批次标记与草稿保存均完成才返回 checkpointSaved=true，entityCount 必须等于操作数。

save payload 为 attemptId/jobId/documentId/path，响应重复这些字段，含 result=saved|failed、writerStopped=true。saved 还须 reopened/verified=true。取消或超时仅停止等待，不能推断旧写入已停止。inspect 用相同保存字段查询已停止的最终结果，未知结果不得自动重发。cancel payload 为 jobId/documentId，仅请求停止后续工作，在途事务结果仍须核对。

## 证据边界

AutoCAD COM 上轮隔离试画证据仅说明实机 COM 能力。宿主模拟集成、原生签名管道集成和最终桌面验收分别记录。acad.exe HashMismatch 作为安装诊断，插件信任规则按 v1.1 执行。

## 已验证

Node 24.22.3 路径为 `C:/Users/drem/AppData/Local/npm-cache/_npx/c9870267d9e0f935/node_modules/node/bin/node.exe`。首轮 readiness/executor/session/save 四文件 16 项通过，耗时 42.41 秒。host `tsc -b apps/desktop/tsconfig.host.json --pretty false` 退出 0。

## 剩余接线

main 已通过 CadNativeHost 调用 cad-native-launch 的最终入口。部署环境提供 HALV_CAD_PLUGIN_PATH、HALV_CAD_SIGNER_SHA256、HALV_CAD_BRIDGE_ROOT，分别指定插件绝对路径、签名证书 SHA256 和已配置当前用户独占 ACL 的专属目录。全部缺省时保持未就绪，部分缺失时报 cad_launch_configuration_incomplete。刷新原生诊断会重试连接，退出终止等待并释放宿主管道。

原生 inspectBatch 已返回 writerStopped/receipt，持久注册及独占 writer 锁由原生模块负责。宿主在正式 list 入口核对全部已提交及在途检查点，并核对待定保存尝试，只有连接、PID、文档、摘要、顺序和日志游标均匹配才 reconcile。未知、仍写入或损坏保持暂停。恢复继续使用已绑定文档，不再创建另一草稿。取消任务核对后进入取消终态。

Node 24.22.3 六文件 33 项通过，耗时 6.96 秒，包括正式确认到三批执行、最终保存打开、超时、取消、迟到回执、错 PID、错文档、断线、Windows 设备路径拒绝和五种恢复结果。扩大到九文件并通过 CadNativeHost 正式调度后，39 项全部通过，耗时 6.68 秒。host tsc 退出 0，调用命令耗时 7.72 秒包含一条协调消息发送，未单独测量编译耗时。desktop tsdown bundle 退出 0，main 1.33MB、主 bundle 1.967 秒，welcome Vite 5.19 秒、drawing panel Vite 1.04 秒。上述工具均直接使用已记录 Node 24.22.3 绝对路径启动。

实现选择为主界面列表重开自动只读核对，已验证停止后继续剩余批次。配置从宿主环境读取，渲染器不能指定插件或签名字段。签名插件真实加载、正式窗口截图及真实 DWG 跨原生进程恢复待验证，本轮测试使用模拟原生传输，不能据此宣称实机通过。尚存具体缺口为 createDraft 在首批 dispatch 前失败时，现有日志 pause 无在途写入可记录，卡片缺少失败后重试入口，需在 drawing 事件/执行器/卡片共同增加明确状态。保存目的地仍受原生专属 root 约束，系统选址 root 外会被拒绝，界面尚未呈现 root 范围提示。

最终加入启动期间退出的资源释放处理后，host tsc 再次退出 0。最终 desktop bundle 再次退出 0，命令总耗时 4.69 秒，main 415ms，welcome 1.91 秒，drawing panel 950ms。本轮未生成实机截图。局部 git diff --check 通过，全仓检查发现其他 worker 管理端文件既有空白问题，未修改这些文件。
