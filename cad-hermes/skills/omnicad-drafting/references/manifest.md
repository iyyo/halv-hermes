# OmniCAD 图元清单

顶层字段为 `version: 1`、`units`、`title`、`drawing_id`、`layers`、`sheet`、`entities`、`requirements`。桌面端使用 `title` 作为 DWG 和 PDF 文件名，清单省略标题时会从文字图元、图层或图形类型推导名称。DXF 交付可显式指定 `required_formats: ["dxf"]`。`layers` 以图层名为键，可设置 `weight`（百分之一毫米）、ACI `color` 和 `linetype`（`CONTINUOUS`、`CENTER`、`DASHED`）。图元坐标使用清单声明的单位。

带图框的图纸必须提供 `sheet.bounds: [left, bottom, right, top]`，坐标取图框左下角和右上角。宿主会在启动 AutoCAD 前校验图元，绘制后再读取 CAD 实体的真实包围盒复核，独立 PDF/DWG 路径也按相同范围校验和打印。无图框清单可省略 `sheet`，输出按图元范围适配纸张。

每个图元提供稳定的 `id`、`type`、`layer` 和 `source`。常用图元的其他字段如下。

| 类型 | 字段 |
| --- | --- |
| `line` | `start`、`end` |
| `circle` | `center`、`radius` |
| `arc` | `center`、`radius`、`start_angle`、`end_angle`（逆时针角度） |
| `polyline` | `points`、可选 `closed` |
| `text` | `insert`、`height`、`text` |
| `linear_dimension` | `start`、`end`、`base`、可选 `expected`（已确认的正数毫米值）、可选 `angle`（标注方向与 X 轴的夹角，单位为度，默认 0，竖向为 90） |
| `feature_control_frame` | `insert`、`height`、`cells`（符号格、公差值格、1 至 3 个基准格，分别使用 `symbol`、`value`、`datum` 与 `width`） |

线性标注的 `expected` 与两端点沿标注方向的投影长度核对。只有已确认尺寸才能填入该字段。

形位公差符号使用语义枚举：`straightness`、`flatness`、`circularity`、`cylindricity`、`profile_line`、`profile_surface`、`parallelism`、`perpendicularity`、`angularity`、`position`、`concentricity`、`symmetry`、`circular_runout`、`total_runout`。不得把形位公差框拆成普通文字猜符号。基准和公差值分别放入独立单元格，单元格宽度按内容确定。

每项 `requirements` 提供 `id`、`statement`、`source`、`scope` 和关联的 `entities` ID。使用 `required` 标记必验项。需要看图确认的项目写 `visual: true`，并按校验报告补充人工复核证据。
