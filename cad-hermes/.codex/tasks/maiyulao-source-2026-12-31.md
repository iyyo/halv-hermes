# 卖鱼佬 CAD 业务源码集成

负责人 wwj

- [x] 查明桌面端通过 halv_maiyulao_cad 和自动审图共用外部内核。
- [x] 引入 maiyulao-family/maiyulao-cad 14.0.0，提交 60e78eaa4d46b808a717ba169669bab25aaa4957。842 个上游文件中 2 个 Rust 测试文件按本仓库要求补齐末尾换行。
- [x] 接通 Windows x64 开发启动、桌面工具、自动审图、检验视口和安装包资源。宿主新增 import-pdf，stats 兼容旧调用。
- [x] Rust ci 配置构建，doctor 返回 14.0.0-pure-rust-acadrust-0.6.9。桌面主进程类型检查、桌面与宿主打包、定向 oxlint 通过。9 个测试文件 189 项通过。
- [x] 通过 Node 模拟 Electron 开发启动标识，调用 runMaiyulao 和 auditValveDrawing 实跑新程序。法兰回读 8 孔及 12 孔，阶梯轴 6 段总长 220 mm，量算表、PDF、批注和红线生成。PDF 转 DWG 和 DXF 均可回读，单页 PDF 拒绝第 2 页。UC_001_07_04.dwg 回读 71、74、77、79 四个视口。cad-native-conversion.dwg 文件规范错误、警告和尺寸异常均为 0。
- [ ] 全仓 build:check 仍有宿主及客户端测试类型错误，包括夹具引用、zh 和 compact。Windows 安装包签名安装、桌面真机交互和管理端技能发布未验证。
