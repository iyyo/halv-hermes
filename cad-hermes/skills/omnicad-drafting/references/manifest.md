# OmniCAD 图元清单

桌面端 DWG/PDF 清单的顶层字段为 `version: 1`、`units: "mm"`、`title`、`drawing_id`、`layers`、`sheet`、`entities`、`requirements`。桌面端使用 `title` 作为 DWG 和 PDF 文件名，清单省略标题时会从文字图元、图层或图形类型推导名称。DXF 交付可显式指定 `required_formats: ["dxf"]`。`layers` 以图层名为键，可设置 `weight`（百分之一毫米）、ACI `color` 和 `linetype`（`CONTINUOUS`、`CENTER`、`DASHED`）。图元坐标使用清单声明的单位。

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
| `diameter_dimension` | 使用可编辑线性标注表达直径。必填 `targetId`、`center`、`start`、`end`、`base`，可选 `expected` 和 `angle`。`start/end` 跨过直径两端，`center` 为两端中点，图面显示 `Ø<>`。 |
| `angular_dimension` | 原生三点角度标注。桌面端必填 `center`（顶点）、`start`、`end`（两条射线上的点）、`base`（标注弧上点）、`height`（图面文字高度，正数，mm）、`expected`（已确认的全角，度） |
| `radius_dimension` | 本机原生半径标注（`DIM_RADIUS`）。使用 `layer: "DIMENSIONS"`，必填 `id`、`targetId`、`center`、`point`、`base`、`height`、`expected`。可选布尔值 `reference`，默认 `false` |
| `surface_finish` | 本机粗糙度符号。`targetId`、`edgeIndex`（仅多段线）、`point`、`base`、`height`、`parameter`、`value`、`unit`、`removal`（默认 `unspecified`） |
| `leader` | 本机形位公差引线。`targetId`、`edgeIndex`（仅多段线）、`point`、`base`、`height`、`annotationId`（本图形位公差框的 ID） |
| `datum_feature` | 本机基准标识。`datum`（1～2 个大写字母 A–Z）、`targetId`、`edgeIndex`（仅多段线）、`point`（三角形底边中点）、`base`（标识框中心）、`height`（字高） |
| `feature_control_frame` | `insert`、`height`、`cells`（符号格、公差值格、按原图填写的 1 至 3 个基准格，分别使用 `symbol`、`value`、`datum` 与 `width`）。无基准平面度用 `flatness` 和公差值两格。带基准位置度用 `position`，基准按原顺序逐格记录。 |

线性标注的 `expected` 与两端点沿标注方向的投影长度核对。只有已确认尺寸才能填入该字段。

三点角度标注的四个点均用 `[x, y]` 表示。以 `center` 为顶点，从 `start` 所在射线逆时针转到 `end` 所在射线，夹角须与 `expected` 一致，且 `0 < expected < 180`。`base` 须严格落在两条射线之间，到顶点的距离决定标注弧半径。桌面端 `expected` 最多保留 8 位小数。

正面锥形沉孔的 90° 标注示例（单个图元）如下。

```json
{
  "id": "countersink-angle-dimension", "type": "angular_dimension",
  "layer": "DIMENSIONS", "source": "flange.recipe.countersink.angleDegrees",
  "center": [0, 0], "start": [-10, -10], "end": [10, -10],
  "base": [0, -20], "height": 4, "expected": 90
}
```

**本机半径标注**的 `targetId` 须指向同一清单中唯一的 `arc` 或 `circle` 图元。`center` 与目标圆心一致，箭头点 `point` 须落在目标轮廓上。标注圆弧时，箭头须在该弧的起止角范围内。`base` 位于从 `center` 经 `point` 向轮廓外延伸的射线上，表示期望的引出文字位置。三个点均为 `[x, y]`。`height` 为正的图面字高（mm）。`expected` 须等于目标半径（mm），最多 8 位小数。

下例在右半圆弧上生成可编辑的自动文字 `(R4)`。省略 `reference` 或设为 `false` 时显示 `R4`。

```json
{
  "version": 1, "units": "mm",
  "entities": [
    {
      "id": "slot-arc", "type": "arc", "layer": "OUTLINE", "source": "slot.width",
      "center": [0, 0], "radius": 4, "start_angle": 270, "end_angle": 90
    },
    {
      "id": "slot-r", "type": "radius_dimension", "layer": "DIMENSIONS", "source": "slot.width",
      "targetId": "slot-arc", "center": [0, 0], "point": [4, 0], "base": [16, 0],
      "height": 2.5, "expected": 4, "reference": true
    }
  ]
}
```

**独立 DXF ZIP**（`kind=manifest`、`destination=archive`）使用 OmniCAD 1.3.0。含 `angular_dimension` 或 `radius_dimension` 的归档清单须用 `version: 2`，提供 `title`、`drawing_id`、`units`、`layers`、`entities` 和至少一项关联的 `requirements`。归档器按整图标注样式确定字高，单个标注的 `height` 对该样式无效。以毫米为单位、比例 1:1 时，默认字高为 2.5 mm。要使用 4 mm 字高，在清单顶层设置 `"drafting":{"profile":"mechanical","style":{"dimtxt":4}}`。

归档半径标注用 `center`、`radius` 和 `angle`（从 +X 轴逆时针量取的度数）确定箭头位置，`expected` 等于半径。与上例对应的普通半径标注图元如下。

```json
{
  "id": "slot-r", "type": "radius_dimension", "layer": "DIMENSIONS", "source": "slot.width",
  "center": [0, 0], "radius": 4, "angle": 0, "expected": 4
}
```

归档器忽略半径标注的 `targetId`、`point`、`base` 和 `reference`。即使 `targetId` 无法解析，归档审计也可能通过。`reference: true` 仍输出 `R4`，`display: "(<>)"` 输出 `R(4)`，`display: "(R<>)"` 输出 `R(R4)`。需要 `(R4)` 时应核对交付格式和实际标注文字。

形位公差符号使用语义枚举：`straightness`、`flatness`、`circularity`、`cylindricity`、`profile_line`、`profile_surface`、`parallelism`、`perpendicularity`、`angularity`、`position`、`concentricity`、`symmetry`、`circular_runout`、`total_runout`。不得把形位公差框拆成普通文字猜符号。基准和公差值分别放入独立单元格，单元格宽度按内容确定。

**本机粗糙度、形位公差引线与基准标识**使用 `layer: "DIMENSIONS"`。三者均须提供唯一 `id` 和指向本图轮廓的 `targetId`。目标为 `polyline` 时必填整数 `edgeIndex`，从 0 计，第 0 边连接前两个点。其他目标省略边号。`point`、`base` 均为 `[x, y]`，`height` 为正的图面字高 h，单位 mm。

```json
{
  "version": 1, "units": "mm",
  "entities": [
    {"id":"profile","type":"polyline","points":[[0,10],[90,10],[90,-20],[0,-20]]},
    {"id":"left","type":"line","start":[0,-20],"end":[0,10]},
    {"id":"hole","type":"circle","center":[75,-5],"radius":5},
    {
      "id":"finish","type":"surface_finish","layer":"DIMENSIONS","targetId":"profile","edgeIndex":0,
      "point":[30,10],"base":[40,25],"height":2.5,"parameter":"Ra","value":1.6,
      "unit":"μm","removal":"unspecified","source":"上表面原注法"
    },
    {
      "id":"datum-a","type":"datum_feature","layer":"DIMENSIONS","datum":"A","targetId":"profile",
      "edgeIndex":2,"point":[45,-20],"base":[45,-30],"height":2.5
    },
    {
      "id":"datum-b","type":"datum_feature","layer":"DIMENSIONS","datum":"B","targetId":"left",
      "point":[0,-5],"base":[-10,-5],"height":2.5
    },
    {
      "id":"frame","type":"feature_control_frame","insert":[108,16],"height":8,
      "cells":[{"symbol":"position","width":8},{"value":"0.02","width":16},{"datum":"B","width":8},{"datum":"A","width":8}]
    },
    {
      "id":"lead","type":"leader","layer":"DIMENSIONS","targetId":"hole",
      "point":[75,0],"base":[100,20],"height":2.5,"annotationId":"frame"
    }
  ]
}
```

- **基准顺序**按公差框的 `cells` 从左至右读取。上例先引用 B，再引用 A。标识图元在 `entities` 中的排列不决定主次。清单显式含任一 `datum_feature` 时，标识的 `datum` 值须全图唯一，每个简单基准格须按字母对应一个标识，同一公差框禁止重复引用同一基准。旧清单可省略全部基准标识，此时仅保留基准格和原顺序，原图的基准对应关系待核。
- **基准几何**只支持水平或垂直的 `line` 或 `polyline` 边。从 `point` 到 `base` 的连线须垂直于目标边，长度至少 3h。空心三角形底宽 1.2h，底边须完全落在该边内，高 h，尖点朝向标识框。引线从尖点延伸至框的近侧。框宽 `(datum.length + 1) × h`、高 2h，使用 CADSymbols 居中绘制大写基准字母。
- **引线**用于 `surface_finish` 和 `leader`。箭头点 `point` 落在指定的 `line`、`polyline` 边、`circle` 或 `arc` 上。折点 `base` 与箭头点不同高、相距至少 h。引线须避开与直边重合或与圆、圆弧相切。箭头长 0.8h、半宽 0.15h。`leader` 从折点水平向右延伸到 `annotationId` 指向的公差框左侧中点，水平段至少长 h。
- **粗糙度**使用 `parameter: "Ra"` 或 `"Rz"`，`0 < value ≤ 1000000`，最多 6 位小数，`unit: "μm"` 中的 μ 为希腊小写字母 U+03BC。文字由参数、空格和去掉小数尾零的普通十进制数值组成，如 `Ra 1.6`。折点水平向右 2h 到符号尖点。以尖点为原点，V 形两臂端点为 `(-h/√3, h)` 和 `(2h/√3, 2h)`。右端水平向右延长 `(text.length × 0.8 + 0.8) × h`，文字左下角在右端向右 0.4h、向上 0.5h 处。
- **材料去除**由 `removal` 表示。缺省 `unspecified` 画基本符号。`required` 表示要求去除材料，在尖点上方 h 处加横杠连接两臂。`prohibited` 表示禁止去除材料，加圆心在尖点正上方 0.6h、半径 0.3h 的圆。

每项 `requirements` 提供 `id`、`statement`、`source`、`scope` 和关联的 `entities` ID。使用 `required` 标记必验项。需要看图确认的项目写 `visual: true`，并按校验报告补充人工复核证据。

桌面参数化法兰交付时在同目录写入 `图纸特性.json`。其中 `drawing` 保留本清单，`flange.recipe` 保存毫米参数，`inspection` 保存图号、图版、父版本、规则版本、视图、特征、实例及检验特性。旧记录可缺少 `inspection`。

盲法兰须同时指定 `"kind":"blind","boreDiameter":0`，中心连续，省去内孔图元、尺寸和检验项。带孔法兰的 `boreDiameter` 为正数，可显式指定 `"kind":"bored"`。孔位从 +X 轴按 `startAngleDegrees` 定位首孔，再按 `direction` 编号。规格代号不能代替实测或确认的尺寸。

**法兰同组盲孔**用 `flange.blindHole` 表示分度圆上的整组孔。中心孔由 `kind` 和 `boreDiameter` 独立确定。带内孔法兰和盲法兰均可设置盲孔组，也可带凸台密封面。下例对应「带内孔法兰端视图和A-A全剖，单位mm，外径100，内孔40，4个Ø8盲孔均布在Ø75分度圆上，首孔在正X轴，逆时针编号，基体净厚16，正面盲孔圆柱深8，钻尖深2，正面凸台密封面Ø50高1」。

```json
{
  "flange": {
    "units": "mm", "outerDiameter": 100, "boreDiameter": 40,
    "holeCount": 4, "holeDiameter": 8, "pitchDiameter": 75,
    "startAngleDegrees": 0, "direction": "counterclockwise", "thickness": 16,
    "blindHole": {"face":"front","depth":8,"tipDepth":2,"original":"正面盲孔圆柱深8，钻尖深2"},
    "raisedFace": {"face":"front","diameter":50,"height":1}
  }
}
```

- 盲孔组沿用 `holeDiameter`、`holeCount`、`pitchDiameter`、首孔方向和编号方向。加工面 `face` 取正面 `front` 或背面 `back`，与凸台工作面分别确认。只有同面盲孔需要避开凸台。基体净厚 `thickness` 必填，凸高另计。
- `depth` 为从基体加工面算起的有效圆柱深，须大于 0。`tipDepth` 为圆柱底部至钻尖的轴向深度，钻尖深须大于 0，明确平底时填 0。两项均为 mm，最多 3 位小数，`depth + tipDepth < thickness`。上例底部余量为 6 mm。可选 `original` 保留 1～256 字符的原注法。只给“深8”“总深10”或钻尖角时须追问，缺项禁止退回通孔或端视草稿。
- 改图在 `flange` 中提供 `parentId` 和 `holeCount`。省略 `blindHole` 整体继承父版，修改时给完整对象。改通孔传 `"blindHole":null`。同组 `blindHole`、`counterbore`、`countersink` 互斥。由圆柱沉孔改背面平底盲孔时，同时提交 `"counterbore":null,"blindHole":{"face":"back","depth":8,"tipDepth":0}`。切回沉孔时同时提交 `"blindHole":null` 和目标沉孔参数。
- 孔径图元为 `hole-dimension`，文字 `blind-hole-note` 记录数量、加工面及平底或钻尖要求。圆柱深图元 `blind-depth-dimension` 对应需求 `blind-depth` 和参数 `blindHole.depth`。仅 `tipDepth > 0` 时生成 `blind-tip-depth-dimension`，对应需求 `blind-tip-depth` 和参数 `blindHole.tipDepth`。检验特性沿用 `featureId: "holes"` 和角向孔位实例 `hole-x-of-y`，按孔位逐孔记录。

指定 `thickness` 后生成端视和 A-A 全剖。该值为基体净厚，凸台高度另计。示例 `"raisedFace":{"diameter":100,"height":2,"face":"front"}`。正面（front）在剖面下方，背面（back）在上方。凸台直径必须大于内孔直径，且凸台与该面螺栓孔边缘间须留有间隙。同面圆柱沉孔按沉孔大径校验，异面按通孔直径校验。端视凸台圆放在 `RAISED_FACE` 层，背面用虚线。改版传入 `parentId`、`holeCount` 和变更参数，省略的特征继承原值，显式传入 `raisedFace:null` 或 `counterbore:null` 才移除对应特征。

法兰剖视图优先标注首孔的对径孔，无对径孔时标注首孔。`center` 取锥壁延长线的交点，`start` 和 `end` 取锥口两端，`base` 位于角平分线上。正面开口朝 −Y，`start` 在左。背面开口朝 +Y，`start` 在右。`expected` 取 `flange.recipe.countersink.angleDegrees`。

带剖面的法兰交付清单以 `inspection.characteristics[].positions[].id` 为键保存 `positionViews`。每个孔位的 `projections` 给出视图 `viewId`、名称 `name`、投影类型 `kind` 及清单图元 `entityIds`。`end` 为端视圆，`axis` 为过轴剖切，`offset` 为偏切，`detail` 为整组共用的孔轴详图。`sectionMissed: true` 表示该测点所对应的直径未进入 A-A，仍可在端视图或共用详图定位。偏切弦长不能用于代替实测孔径。旧清单缺少索引时按原版孔位、剖切方向和图元重算。跨视图保持同一测点 ID，气泡编号沿用特性及孔位标识。

需求 `countersink-angle` 同时关联 `DIMENSIONS` 层的 `countersink-angle-dimension` 和注法文字 `countersink-note`，文字随当前孔数、加工面、大径和全角更新，原始输入保留在 `countersink.original`。旧清单中 `countersink-angle-dimension` 若为 `text` 且没有 `countersink-note`，按原文字读取，角度无原生回读值。

`characteristics[].id` 由图号和参数名组成。孔组改版按分度角匹配实例，`positions[].id` 按特性和实例关联测量位置。孔径逐孔测量，分度圆直径按组记录。实测值归属具体图版。缺少原始要求、公差或检验方法时对应字段保留为空，状态待核。

桌面阶梯阀杆用 `stem.segments` 表达从左到右的轴段，各段长度、轴径精确到整微米，配合代号区分大小写。下例为 S02、S03、S04 自建试件，全部加工尺寸均需用户提供或确认。

```json
{
  "stem": {
    "units": "mm",
    "segments": [
      {"length":50,"diameter":30,"square":{"side":14,"length":18,"angleDegrees":0,"original":"□14"}},
      {
        "length":90,"diameter":40,"designation":"k6",
        "slot":{"width":8,"totalLength":36,"depth":4,"offset":20,"face":"front"},
        "roughness":{"parameter":"Ra","value":1.6,"unit":"μm","removal":"unspecified","original":"第2段外圆粗糙度Ra1.6μm"}
      },
      {"length":40,"diameter":24,"thread":{"kind":"internal","diameter":8,"pitch":1.25,"grade":"6H","hand":"right","length":12,"drillDiameter":6.8,"drillDepth":16,"tipDepth":0}}
    ]
  }
}
```

- 每段在 `square`、`thread`、`slot`、`centerHole`、`chamfer` 中至多选一项。方头和轴向螺纹仅用于首末段，分别从左端、右端向内。方头角度沿 +X 方向看逆时针记录，范围 [0°, 90°)，边长为对边。长圆键槽限定正面、轴向，`offset` 从本段左端至槽最左外缘，`totalLength` 包含两端圆弧。只给圆心距时须确认长度定义，再加槽宽得到总长。
- 端部外圆倒角限定 45°。左端示例为首段 `{"length":55.001,"diameter":30,"chamfer":{"size":2,"angleDegrees":45,"original":"C2"}}`。轴向和径向各切去 2 mm，段长量至端面。`size` 为正数，精度为 0.001 mm，须小于段长和半径。右端填末段，两端可分别指定。改图省略时沿用父版，改值保留原注法，移除时传 `chamfer:null`。
- 检验时分别核对倒角尺寸和角度。首段 `stem-detail-1-chamfer-size-dimension` 关联 DWG 线性尺寸，`stem-detail-1-chamfer-note-1` 关联详图文字 `2×45°`，角度的独立回读值留空。两项各自登记测点，现场实测由检验人员填写。
- `roughness` 只标该段外圆，可与上述任一加工同段。参数、数值、单位及材料去除要求同 `surface_finish`，可选 `original` 保留 1～500 字符的原注法。段号、表面、参数、数值或单位不明确时先询问。端面、槽底、螺纹面等要求须另行确认。改图省略 `roughness` 沿用父版，明确删除时只将该段的 `roughness` 设为 `null`。
- 新绘示例「画阶梯阀杆，单位mm，从左到右Ø30长50，Ø40k6长90，Ø24长40，第2段外圆粗糙度Ra1.6μm」。改图示例「把阀杆第2段外圆粗糙度改为Rz6.3μm」。
- 桌面端从 `slot.width / 2` 推导长圆键槽参考半径，最多 4 位小数。输入 `slot` 时无需另传半径。上例第 2 段槽宽 8 mm，详图的 `stem-detail-2-slot-radius-dimension` 指向右端圆弧 `stem-detail-2-slot-right-arc-plan`，以 `reference: true` 显示 `(R4)`。槽宽是检验尺寸，参考半径不增加测点或气泡。
- 用户明确选用方头企标时，新绘在 `stem` 内附 `"ruleScope":{"series":"V1","operation":"精铣","end":"left"}`。系列、工序、加工端取自本次确认，端侧为 `left` 或 `right`。仅该端的 `square.side` 可留给主进程查表。用户已给的对边值须原样提交，冲突先核对。改图提交 `parentId` 和轴段，主进程继承原规则版本。
- 示例输入「画阶梯阀杆，单位mm，从左到右Ø30长50、Ø40 k6长90、Ø24长40，系列V1，工序精铣，左端方头按企标长18转角0°」。
- 内螺纹 `length` 为有效深度，`drillDepth` 为底孔完整圆柱深度，`tipDepth` 为附加钻尖深度，平底明确填 0。外螺纹示例 `{"kind":"external","diameter":24,"rootDiameter":21,"pitch":2,"grade":"6g","hand":"left","length":16}`，公称直径与本段直径相等。保留 `original` 原注法，螺距、精度、旋向、小径及孔底形式均按确认值填写。这里只校验输入及几何，制式和加工适用性待工程复核。
- 改图把当前会话工具返回的阀杆版本 ID 放入 `stem.parentId`，提交完整段列，保留原顺序、原编号和配合代号。省略的加工特征继承所选父版。整组提供新值才能变更，明确取消时仅把对应字段设为 `null`。复杂复合结构需另用完整通用清单保留实际几何。

阀杆随图清单含 `stem.recipe` 和 `inspection`。轴径和段长各自关联标注，括号内总长为参考尺寸。公差查表证据以 μm 记录，检验特性的极限尺寸以 mm 记录。S01 仅为待复核样例，未知代号和缺表项留空待核。

外圆粗糙度图元的 ID 由轴段 ID 加 `-roughness` 组成。上例的 `segment-2-roughness` 指向 `stem-profile` 上的第 2 段外圆边，`source` 为 `stem.segments[1].roughness.value`。检验特性“轴段 2 外圆粗糙度 Ra”的 `id` 为 `drawingId + "/" + dimensionId`，`parameter` 为 `roughness`，`featureId` 为 `segment-2`，`dimensionId` 为 `segment-2-roughness`，`viewId` 为 `longitudinal-profile`。名义值 `nominal` 为 1.6，单位 μm，`reference: false`，设一个测点。

法兰和阀杆交付后，桌面端将转换器的回读报告写入同版 `图纸特性.json` 的 `cadReadback`。此字段由交付流程生成。版本 `schemaVersion: 1` 包含实际 DWG 的 `dwgSha256` 和 `dimensions` 数组。每条记录保留 `dimensionId`、十六进制句柄 `handle`、读数 `value` 和文字中心 `anchor`（图纸坐标 X、Y，mm）。检验特性按 `inspection.characteristics[].dimensionId` 查找对应记录。线性标注和半径标注的 `value` 为毫米数，例如 `(R4)` 记为 `4`。三点角度标注的 `value` 为全角度数，例如 90° 记为 `90`。粗糙度记录取 `TEXT` 句柄，`value` 为 μm 数值，`anchor` 从文字左下角向右 `text.length × 0.4 × h`、向上 h/2 估算。

回读先核对标注类型和图层。线性标注按标注方向、尺寸界线起点和标注线位置匹配。半径标注按圆心、箭头点和文字中心分别匹配 `center`、`point` 和 `base`。AutoCAD 重生成时可能沿弧移动组码 10 定义点，因此三点角度按顶点、有序端点、扇区及弧半径匹配。组码 42 的角度缓存使用弧度，清单按度记录几何读数。旧版锥角文字在面板显示“锥角文字标注”，其余缺报告或本机缺清单摘要的尺寸显示“待回读”。现场实测按工件和测点另行登记。
