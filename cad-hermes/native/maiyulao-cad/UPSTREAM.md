# Maiyulao CAD 14.0.0

来源 [maiyulao-family/maiyulao-cad](https://github.com/maiyulao-family/maiyulao-cad/tree/60e78eaa4d46b808a717ba169669bab25aaa4957)，提交 `60e78eaa4d46b808a717ba169669bab25aaa4957`，版权归 Maiyulao CAD Contributors，许可 [AGPL-3.0-only](LICENSE)。

HALV 使用 Rust CLI、领域插件、CAD 虚拟机、接口声明及示例。桌面端提供界面，构建时采用上游支持的无 Web UI 资源包模式。上游独立 Web 前端、示例截图和其他平台的发布脚本由原项目维护。

在 cad-hermes 目录执行 `pnpm --dir apps/desktop run build:maiyulao`。Cargo 按 Cargo.lock 构建，启用 cli 和领域插件。HALV 桌面端通过独立进程调用，参数、图纸副本和交付路径由桌面端管理。
