# OmniCAD 图元清单

顶层字段为 `version: 1`、`units`、`title`、`drawing_id`、`layers`、`entities`、`requirements`。DXF 交付可显式指定 `required_formats: ["dxf"]`。`layers` 以图层名为键，可设置 `weight`（百分之一毫米）、ACI `color` 和 `linetype`（`CONTINUOUS`、`CENTER`、`DASHED`）。图元坐标使用清单声明的单位。

每个图元提供稳定的 `id`、`type`、`layer` 和 `source`。常用图元的其他字段如下。

| 类型 | 字段 |
| --- | --- |
| `line` | `start`、`end` |
| `circle` | `center`、`radius` |
| `arc` | `center`、`radius`、`start_angle`、`end_angle`（逆时针角度） |
| `polyline` | `points`、可选 `closed` |
| `text` | `insert`、`height`、`text` |
| `linear_dimension` | `start`、`end`、`base`、`expected`（实测目标值）、可选 `angle` |

每项 `requirements` 提供 `id`、`statement`、`source`、`scope` 和关联的 `entities` ID。使用 `required` 标记必验项。需要看图确认的项目写 `visual: true`，并按校验报告补充人工复核证据。
