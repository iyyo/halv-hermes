---
name: omnicad-drafting
description: 根据已确认尺寸绘制二维 CAD 图纸，桌面端交付 DWG 和 PDF。支持 OmniCAD 图元清单及轴、法兰参数配方。
---

# OmniCAD 二维出图

根据用户要求和附件自动选择桌面工具。用户只需说清目标，无需选择技能。工具报告技能关闭时，引导用户启用后重试。

用户要求按上传的 PDF 还原、转 CAD 或照图出 DWG 时，优先调用 `halv_restore_cad_pdf`。用户只要求看图、解释或查尺寸时用 `halv_read_cad_pdf`。用户给尺寸要求新画时用 `halv_cad_draft`。先交付工具已验证的成果，区分纸面比例和模型实测尺寸。未校准的图先从页图找比例和尺寸，只有无法判断时再询问必要的基准尺寸。禁止把估算图或少量图元描述为整图还原。

1. 优先使用对话中已提供的图片内容和尺寸。图片不可见时，请用户重新附上图片或提供关键尺寸。明确单位、视图和关键尺寸。逐视图核对剖面线、尺寸界线与箭头、引出线、粗糙度符号、基准标记、形位公差框及标题栏。保留可辨认的符号语义，不得用相似文字代替标准符号。标明按图片比例估算的部分。
2. 在桌面端，用户同意「用样例」绘制法兰时，直接调用 `halv_cad_draft`，参数为 `{"kind":"sample","destination":"cad"}`。样例由宿主加载，无需先查找或读取文件。它使用演示尺寸，仅作绘图演示。
3. 桌面出图通过 `halv_cad_draft` 传入 `kind=manifest`、`destination=cad` 和已确认的图元 JSON。本机 AutoCAD 可用时，桌面会在新文档中绘制，显示已完成的图元数，并保存 DWG 和 PDF。未检测到 AutoCAD 时，桌面使用独立转换器出图。清单固定 `version=1`、`units=mm`，圆弧和标注角度为度。图纸包含图框时，必须在根对象提供 `sheet.bounds: [left,bottom,right,top]`，并将全部图元限制在此范围内；宿主会在绘图前后校验，并按同一范围打印。只有用户明确要求 DXF ZIP 时才使用 `destination=archive`。
   AutoCAD 拒绝调用且 3 次重试均耗尽时，桌面自动使用独立转换器出图。工具返回其他失败时告知失败阶段。

   形位公差使用 `feature_control_frame` 清单图元。根据参考图的符号、数值和基准分别填写单元格。示例中的 `≡ | 0.1 | A` 表示对称度，不能识别成平行度。

4. 调用本技能声明的宿主工具绘图，交付工具实际返回的 DWG 和 PDF 路径。遇到错误时说明失败阶段。调用前检查图元类型、坐标和单位。
   中文文字统一使用系统 SimHei 字体。AutoCAD 绘图设置当前图纸 `Standard` 样式，独立 PDF/DXF 路径设置相同字体；字体缺失时应明确失败，不能静默交付缺字图纸。可通过 `HALV_CAD_CHINESE_FONT` 指定其他已安装的中文 TrueType 字体。

无 AutoCAD 的桌面环境需要配置 `HALV_CAD_DXF2DWG` 和 `HALV_CAD_DWGREAD`，值为独立安装的 LibreDWG 工具绝对路径。PDF 导出使用装有 OmniCAD、ezdxf 和 Matplotlib 的 Python 环境，通过 `HALV_CAD_PYTHON` 或 `OMNICAD_PYTHON` 指定。工程发布前需由工程师核对尺寸与图形。
