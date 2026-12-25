# HALV CAD 内置 SolidWorks 自动化技能

- [x] 核对上游 v2.2.0 技能 ZIP、发布摘要、目录结构和运行依赖。
- [x] 固定官方 ZIP，接入 Windows 安装包资源目录和现有技能发现入口。
- [x] Windows 打包配置测试 11 项通过。通过 `afterPack` 生成技能目录，按发布清单核对 291 个文件的大小和 SHA-256。
- 完整 Windows 解包构建在依赖收集阶段耗时较长，已停止这次额外构建。完整安装包尚未验证。
- 现有技能发现测试在 `fallback-root` 断言失败，前面的 bundled 技能发现与读取断言通过。

Windows 客户端使用会话技能 `/solidworks-automation`。原生 CAD 操作需要本机安装并许可 SolidWorks，按需准备 Python 3.10+ 与相应依赖。上游以 SolidWorks 2026 为原生验收目标。
