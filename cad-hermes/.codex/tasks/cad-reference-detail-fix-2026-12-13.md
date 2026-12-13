# CAD 参考图细节修复

## 目标

让本机 AutoCAD 和独立 PDF 按结构化清单绘制形位公差框，匹配参考图中的“对称度 | 0.1 | A”。

## 状态

- [x] 形位公差框按语义图元校验和绘制。
- [x] 支持多个基准格，并按全部单元格宽度绘制外框。
- [x] 将参考图符号确认为对称度 `≡`，更新示例和清单说明。
- [x] 运行 CAD 清单定向测试并检查独立 PDF 预览。
- [x] 将图元接入桌面端本机 AutoCAD 绘制通道，并在 AutoCAD 2026 实际绘制、保存 DWG 与导出 PDF。

## 验证

- `pnpm exec vitest run apps/desktop/tests/cad-local-drawing.spec.ts`，6 项通过。
- `deliver_drawing.py` 重新渲染 A4 横向 PDF，人工检查公差框显示为 `≡ | 0.1 | A`。
- `python -m py_compile skills/omnicad-drafting/scripts/deliver_drawing.py` 通过。
- AutoCAD 2026 实机绘制 249 个图元，验证文档可见、DWG 和 PDF 文件均已生成。
- 放大核对实机 PDF，形位公差框显示 `≡ | 0.1 | A`，与参考图圈注符号一致。
- 再次运行桌面端 CAD 定向测试，6 项通过。
