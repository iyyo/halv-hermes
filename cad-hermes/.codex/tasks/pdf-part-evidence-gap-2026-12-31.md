# Q944F PDF 部件证据缺口分析

## 结论

当前真实 Q944F PDF 解析链**没有完成序号文字、引线和装配明细表的结构化提取**。

- **序号文字**：原始 PDF 文字层存在。`Q944F-40C DN80小样图 (2).pdf` 第 1 页能提取到 `序号`、`1～11` 以及阀体、球体、阀杆、垫片、阀盖、阀座、螺栓/螺母等文字。现有连接 PDF 解析器不保存这些文字 token。
- **引线**：PDF 路径中存在大量 `m/l/S` 线段，但当前代码只把它们当普通线段，没有箭头、折点、文字端点、目标轮廓或序号关联，输出中没有 `leaders` 字段。
- **明细表**：已有的是阀门“主要外形尺寸、连接尺寸”表，不是装配 BOM。当前可提取 `DN、L、L2、D、D1、D2、b、f、Z-d`，不能输出序号、零件名称、规格、材料、数量等明细行。

## 真实样本复核

样本为 `C:\Users\drem\Desktop\1202halv\Q944F-40C DN80小样图 (2).pdf`。

- 第 1 页有文字层，`pypdf` 实测约 627 个字符、134 个非空 token、38 个纯数字 token。
- 文字层包含序号和部件文字，说明数据在 PDF 中可读，当前缺口是结构化绑定。
- `valve_dimension_table(pdf)` 能返回 8 个尺寸字段和 `8-18` 孔组。
- `connection_page_anchor(...)` 能返回 PDF 锚点和比例。
- 用当前 `.codex/q944f-current-readback.dxf` 生成的连接几何调用 `section_vector_evidence(...)`，返回 1971 条线段，但 `contourCount=0`，17 条剖视线和 2 个区域均为 `unmatched`，`section-view` 与 `front-view` 仍为 `unresolved`。这部分不能作为部件语义识别结果。

## 现有输入输出

| 入口 | 输入 | 当前输出 | 能力边界 |
| --- | --- | --- | --- |
| `connection_page_anchor` | PDF、连接端几何、页码 | `pdfCenter`、`pointsPerUnit`、置信度 | 只定位同心圆锚点 |
| `section_vector_evidence` | PDF、DWG 连接几何、锚点、页码 | `segments`、`closedContours`、`bindings`、`regionBindings`、`viewPartitions` | 只处理矢量几何候选，不处理文字和引线 |
| `valve_dimension_table` | PDF | 固定尺寸字段和孔组 | 只识别尺寸表，不识别 BOM |
| `pdf_evidence` | PDF、目标数值 | 数值候选、标题证据、页文字存在标记 | 只保留目标数值，不保留完整文字 token |

## 可复用函数和证据位置

- [`cad_valve_connection_pdf.py:29-69`](../skills/omnicad-drafting/scripts/cad_valve_connection_pdf.py) 的 `_page_paths` 读取 `m/l/c/re/h` 路径。它没有处理 `BT/Tj/TJ` 文字操作。
- [`cad_valve_connection_pdf.py:116-148`](../skills/omnicad-drafting/scripts/cad_valve_connection_pdf.py) 的 `_pdf_section_paths` 可复用线段、闭合路径和去重逻辑。
- [`cad_valve_connection_pdf.py:209-303`](../skills/omnicad-drafting/scripts/cad_valve_connection_pdf.py) 的 `section_vector_evidence` 可作为部件证据的几何来源，但目前返回对象没有文本、引线和部件行。
- [`cad_valve_connection_pdf.py:306-337`](../skills/omnicad-drafting/scripts/cad_valve_connection_pdf.py) 的 `connection_page_anchor` 可复用页内坐标映射。
- [`cad_valve_connection_pdf_views.py:178-239`](../skills/omnicad-drafting/scripts/cad_valve_connection_pdf_views.py) 的 `partition_pdf_views` 可复用视图分区和 `needsConfirmation` 状态。
- [`cad_valve_connection_pdf_views.py:242-259`](../skills/omnicad-drafting/scripts/cad_valve_connection_pdf_views.py) 的 `select_pdf_view_evidence` 可复用证据裁剪和索引重映射。
- [`cad_valve_connection_pdf_contours.py:155-182`](../skills/omnicad-drafting/scripts/cad_valve_connection_pdf_contours.py) 的 `reconstruct_hatch_contours` 可复用填充线到近似轮廓的候选重建。
- [`cad_valve_table.py:38-90`](../skills/omnicad-drafting/scripts/cad_valve_table.py) 的 `parse_valve_dimension_table` 可复用“按文字坐标配对表头和值”的方法。
- [`cad_valve_table.py:93-117`](../skills/omnicad-drafting/scripts/cad_valve_table.py) 的 `_page_tokens` 和 `valve_dimension_table` 可复用 PDF 文字 token 读取入口。
- [`cad_pdf_evidence.py:50-127`](../skills/omnicad-drafting/scripts/cad_pdf_evidence.py) 已有文字位置映射、数值候选和资源限制处理。
- [`cad_dwg_precision.py:249-312`](../skills/omnicad-drafting/scripts/cad_dwg_precision.py) 是当前真实 DWG/PDF 证据的集成入口，目前只接入标题、数值、尺寸表和连接几何。

## 相关测试覆盖范围

- [`test_cad_valve_table.py:9-30`](../skills/omnicad-drafting/scripts/test_cad_valve_table.py) 用手工构造 token 验证尺寸表字段，不读取真实 Q944F PDF，也不验证 BOM。
- [`test_cad_dwg_precision.py:22-180`](../skills/omnicad-drafting/scripts/test_cad_dwg_precision.py) 用合成 PDF 验证锚点、线段、轮廓和视图状态，不验证序号、引线或部件明细。
- [`test_cad_pdf_contours.py:20-34`](../skills/omnicad-drafting/scripts/test_cad_pdf_contours.py) 只验证合成 135° 填充线能生成闭合候选。
- [`test_cad_pdf_evidence.py:14-28`](../skills/omnicad-drafting/scripts/test_cad_pdf_evidence.py) 的真实样本是 F04 数值证据，不是 Q944F 部件表。
- [`test_cad_precision_title.py` 的 PDF 用例](../skills/omnicad-drafting/scripts/test_cad_precision_title.py) 只验证图号和版次识别。

## 最小下一步建议

1. 增加一个只读 PDF token 层，复用 `_page_tokens` 和 `_origin`，保留 `page、text、x、y、originRatio`，不要先做语义猜测。
2. 在真实 Q944F 上按坐标行聚类，识别 `序号/名称及规格/材料/数量` 等表头，输出 `partRows`，每行保留原文 token 和证据位置。
3. 复用 `_page_paths` 的线段结果，在序号文字附近识别箭头端、折点和文字端，输出 `leaderCandidates`，先绑定到序号文字，不直接绑定部件轮廓。
4. 将 `partRows`、`leaderCandidates` 和几何轮廓组成 `partEvidence`，统一带 `needsConfirmation=true`、证据指纹和候选状态。
5. 增加真实 Q944F 回归测试，至少断言序号文字、部件名、材料、数量、引线候选和待确认状态。尺寸表测试继续独立保留。

本轮只完成分析文档，未修改业务源码、测试源码或删除任何临时文件。
