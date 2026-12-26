# CAD Hermes 管理后台

本目录包含 Spring Boot 管理 API 和 Vue 3 管理前端，为 CAD Hermes 桌面端提供密钥管理和 Windows 更新发布。

- [本地启动、桌面密钥与 Windows 更新](doc/desktop-management.md)
- [管理前端](ruoyi-ui/README.md)

## 桌面附件七牛存储

管理服务通过 `cad.desktop.attachments.qiniu.bucket`、`cad.desktop.attachments.qiniu.access-key` 和 `cad.desktop.attachments.qiniu.secret-key` 读取配置。默认桶为华东浙江 `halv-cad`。AK/SK 通过服务端私有配置注入。`PUT /cad/desktop/attachments/{file|image}/{sha256}?name=文件名` 使用桌面设备授权，校验原始字节摘要后保存，成功返回 HTTP 204。单文件上限为 1 GiB，云端失败返回 502，凭证缺失返回 503。

Windows 本地启动脚本从 `%LOCALAPPDATA%/HALV-CAD/qiniu-attachments.dpapi` 读取当前 Windows 用户加密的七牛配置，并注入管理服务环境变量。解密后的 JSON 包含 `bucket`、`accessKey`、`secretKey`。

基础框架源自 RuoYi-Vue，保留原有 [MIT 许可证](LICENSE)。
