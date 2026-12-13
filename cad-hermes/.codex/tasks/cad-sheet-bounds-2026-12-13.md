# CAD 图纸出界修复

- [x] 识别图框并在 CAD 启动前校验可精确计算范围的图元。
- [x] AutoCAD 与独立 PDF/DWG 输出使用同一张图框范围。
- [x] 补充越界、圆弧边界和无图框兼容测试。
- [x] 定向测试 8 项通过，TypeScript build 通过，`git diff --check` 通过。
- [x] AutoCAD 2026 实测生成横向 A4 PDF，越框圆在保存前被拒绝；渲染复核 PDF 页面为 842 × 595 pt，图框及图元均在页面范围内。
