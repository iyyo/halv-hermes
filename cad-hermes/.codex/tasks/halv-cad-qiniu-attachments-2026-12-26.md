# CAD 桌面端附件存入七牛云

负责人 wwj

- [x] 确认目标桶 `halv-cad` 与桌面端附件入库入口。
- [x] 将 `halv-cad` 桶设置为私有，七牛密钥使用当前 Windows 用户 DPAPI 加密保存。
- [x] 接入设备鉴权、服务端存储与桌面上传回执。
- [x] 验证成功、拒绝与失败路径，后端 4 项测试、桌面与上传相关 47 项测试通过，定向 lint 通过。
- [x] Windows 本地启动脚本读取加密配置，本地管理服务已加载七牛凭证。
- [x] 线上管理服务发布，凭证以 0600 私有环境文件注入容器。
- [x] 线上 HTTPS 入口验证文件、图片、重复上传、摘要错误和未授权路径。
- [x] 补齐现有打开图纸模块缺失的 TypeScript 项目引用，完整 artifacts 与 check 均通过。
- [x] 当前开发桌面已重启，文件选择入口实际上传成功，界面显示 `TXT 61B`，管理服务写入七牛后返回 204。
- [ ] 发布包含本次接入的 Windows 安装包。

2026-12-26 收尾已在七牛控制台确认实际桌面测试文件位于 `desktop/attachments/101/file/c613ae04b0ba4dad8dcb8f11555742df6946fbb869206d85e557fe7c6fef3ae3/qiniu-desktop-verification.txt`，大小 61 B，时间 14:49:26。控制台任务已归还用户。

Windows 手动安装包打包已尝试。使用现有临时 .NET 8 SDK 后完整本地构建通过，原生纹理模块编译通过，随后 Windows CUA helper 因项目要求 C# 14 而失败，报 CS1617。当前构建机可用 SDK 为 8.0.428，新安装包尚未生成及发布。打包记录位于 `apps/desktop/.desktop-build/packaging-runs/2026-12-26T06-56-32.019Z-tIbczK`。

用户已完成七牛账户及短信验证。桶为私有，Windows 加密配置位于 `%LOCALAPPDATA%/HALV-CAD/qiniu-attachments.dpapi`。

代码覆盖本次接入后的会话上传。普通文件保存原始字节，图片保存会话标准化字节，本地副本供现有 CAD 工具使用。现有历史附件迁移未包含在本次实现中。

后端定向测试 4 项、桌面相关 Vitest 47 项及定向 lint 通过。全量 Maven 测试 27 项中，既有 `SkillPackagesTest.importsMultipleSkillsAndPublishesVersionsIndependently` 报“技能引用了未注册的宿主工具”。使用附件定向测试执行 Maven package 成功，生成可执行 JAR。

2026-12-26 最终 `build:artifacts` 8 项门禁通过，耗时 416 秒，`build:check` 2 项通过，耗时 283 秒。

本地 50 字节验证文件连续两次上传返回 204。线上 `https://49.232.56.91:18443` 验证 1,179,698 字节中文文件名二进制附件与 68 字节 PNG，均连续两次返回 204，摘要错误返回 400，无授权返回 401。测试用临时设备授权记录已删除，桶内保留明确命名的验证对象。

线上回滚副本位于 `/opt/halv-cad/manual-backup/qiniu-attachments-20261226`。管理容器通过 `/opt/halv-cad/qiniu-attachments.env` 读取凭证，权限 0600。出口代理仅增加 `up.qiniup.com`、`upload.qiniup.com` 的 HTTPS 连接许可，实际 TLS 配置 `/opt/halv-cad/manual-https.conf` 增加附件上传入口与 600 秒超时。

当前桌面开发版使用本地管理服务 `127.0.0.1:8080`。通过实际文件输入选择 `qiniu-desktop-verification.txt`，桌面显示已完成附件 `TXT 61B`。本地管理服务日志确认 `PUT /cad/desktop/attachments/file/c613ae04b0ba4dad8dcb8f11555742df6946fbb869206d85e557fe7c6fef3ae3` 返回 204。验证文件留在新会话草稿中，未发送模型请求。
