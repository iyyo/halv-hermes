# 本地图纸预览修复

- [x] 确认本机图纸错误走云端环境，服务器 daemon 缺失导致 WebSocket 1011。
- [x] 本机交付文件显式登记 Host 读取，启动时恢复已有图纸。
- [x] 定向回归测试通过，`read-all.spec.ts` 30 项通过。
- [x] `pnpm run build:check`、workspace Host bundle、桌面 TypeScript build 通过。
- [ ] 需要重新打包/重启桌面客户端后才会包含此修复，当前没有发布安装包或部署服务器。
- [ ] 桌面 UI 预览未做端到端验收。
