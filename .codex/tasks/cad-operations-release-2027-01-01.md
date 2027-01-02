# CAD Operations 随 Windows 安装包交付

- [x] 核对正式安装包 Python 载荷、桌面宿主注册和受管工具权限。
- [x] 把上游 v2.18.1 技能、MIT 许可和锁定依赖纳入 Windows x64 打包流程，移除开发机 HTTP 接入。
- [x] 接通受管宿主，按会话隔离输入和产物。
- [x] 在打包准备阶段生成的 Python 3.12 载荷上，使用独立用户目录验证 34 项工具、污水厂样例 DXF 出图、文件链接、上传文件回读及跨会话拒绝。依赖检查通过。
- [x] 在 Electron 实际打包的 `win-unpacked/resources` 核对技能、MIT 许可及运行时摘要。用其中的 Python 在独立用户目录重跑宿主桥接，出图、114 个图元回读及跨会话拒绝通过。
- [x] 构建 Windows x64 未签名测试安装包，打包后的桌面宿主自检在独立用户目录通过。
- [ ] 在另一台电脑上走正式签名版的安装、激活和对话验收。
- [x] 检查连接生产的手动安装版。技能文档和 Python v2.18.1 已打包，技能页未登记，实际打包的桌面宿主缺少 CAD Operations 工具。
- [x] 接通内置技能目录、聊天技能入口及宿主开关。技能相关 46 项用例通过，实测成品校验拦截当前缺少宿主工具的安装包。
- [x] 确认截止阀法兰坐标已声明为定长元组。桌面宿主类型检查和截止阀出图的 5 项测试通过。
- [ ] 构建并验收包含目录修复的 Windows 安装包。

本地安装包 `cad-hermes/apps/desktop/.desktop-build/lanes/cad-operations-package/win-x64/unsigned-artifacts/halv-cad-local-0.0.2-win-x64-unsigned.exe`，396020198 字节，SHA-256 `5CD01CFCE8C263F0DB4006EA944D8F11EFB889E1F1218DBD3DA6630C56B22CDB`。

内置 Python 在隔离配置下回读 114 个 DXF 模型空间图元。`setup-dwg --check-only` 返回 `not_ready`，LibreDWG 和 ACadSharp 读写均不可用。生产签名、发布及更新另行执行。
