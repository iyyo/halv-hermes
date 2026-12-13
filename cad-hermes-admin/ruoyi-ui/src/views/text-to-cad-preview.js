// SHA-256 published with the official earthtojake/text-to-cad v0.11.25 release asset.
const digest = '6efc3071a89b948b8dc15bdbe7b2363a7a21c9d12fbfaa2867ec6f2458532920'
const previews = {
  'skills/cad/SKILL.md': ['CAD 建模与检查', '用 build123d 创建、编辑和检查参数化零件、装配、机构及二维切割轮廓，支持实时预览、动画、CAD 格式转换和可制造性检查。'],
  'skills/engineering-drawing/SKILL.md': ['工程图', '从三维零件投影生成 PDF 工程图，包含带尺寸的正投影视图、孔标注、注释和标题栏。'],
  'skills/fea/SKILL.md': ['有限元静力分析', '评估零件或粘结装配在静载荷下的强度和变形，报告峰值应力、屈服安全系数及挠度。'],
  'skills/implicits/SKILL.md': ['隐式建模', '用有符号距离场（SDF）创建或编辑隐式模型，可在查看器中实时预览并用滑块调节参数。'],
  'skills/pcb/SKILL.md': ['PCB 与原理图', '设计和审查 KiCad 电路板及原理图，支持布局布线、电气及设计规则检查，输出制板文件、BOM、网表和 STEP。'],
  'skills/print3d/SKILL.md': ['3D 打印切片', '用 OrcaSlicer 将 STL、3MF 或 OBJ 切片为 G-code，支持常见 FDM 打印机，并可将任务交给 Bambu Lab 应用。'],
  'skills/render/SKILL.md': ['写实渲染', '用 Blender 将 text-to-cad 模型、STEP 或 xbf 渲染为写实产品图、转台展示或运动视频。'],
  'skills/robot-simulation/SKILL.md': ['机器人与场景描述', '根据 CAD 模型关节编写或审查面向 ROS、MoveIt 和 MuJoCo 的 URDF、SRDF 或 MJCF 描述文件。'],
  'skills/sendcutsend/SKILL.md': ['SendCutSend 下单检查', '按 SendCutSend 的订购规格检查 DXF 或 STEP，确认材料、厚度、切割、折弯、攻牙、五金及表面处理要求。'],
}

export async function getTextToCadPreview(file) {
  if (!globalThis.crypto?.subtle) return
  try {
    const bytes = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
    const hash = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
    if (hash === digest) return { version: '0.11.25', defaultEntry: 'skills/cad/SKILL.md', previews }
  } catch {
    // A preview can still show the original metadata if hashing is unavailable.
  }
}
