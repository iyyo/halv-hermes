/** Registers the CAD drafting operation for the selected workspace. */
import { randomUUID } from 'node:crypto'
import { access, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { requestLocalCad } from './cad-local-request.ts'
import { valveSchematics } from './cad-valve-schematics.ts'
import { registerLocalDrawingResult } from './cad-local-files.ts'
import { defineTool, EnvironmentUnavailableError, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { EnvironmentFiles } from '@deepseek-ai/dsh-fs-env'
import { remoteSandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import type { EnvironmentContext, EnvironmentRegistry } from '@deepseek-ai/dsh-environment'
import type {} from '@deepseek-ai/dsh-api-workspace-files'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-sandbox-policy'

// Managed reviews use a job-bound host call, outside the independent workspace DXF tool.
export { flangeReviewToolId, reviewManagedFlange } from './cad-managed-tool.ts'
export const cadDraftToolName = 'halv_cad_draft'
const skillManifest = z.object({
  skillId: z.string(), schemaVersion: z.literal(1),
  runtime: z.object({ kind: z.literal('host-tool'), tools: z.array(z.string()) }),
})

export async function drawingSkillEnabled(tool = cadDraftToolName): Promise<boolean> {
  const disabled = process.env.HALV_DESKTOP_DRAFT_DISABLED_FILE
  if (!disabled) return true
  const ids = process.env.HALV_DESKTOP_MANAGED_SKILL_IDS
  const missing = (error: NodeJS.ErrnoException) => error.code === 'ENOENT'
  if ((!ids || await access(join(ids, 'omnicad-drafting')).then(() => false, missing))
    && await access(disabled).then(() => false, missing)) return true
  const root = process.env.HALV_DESKTOP_MANAGED_SKILLS
  if (!root) return false
  const directories = await readdir(root, { withFileTypes: true }).catch(() => [])
  for (const directory of directories) {
    if (!directory.isDirectory()) continue
    try {
      const manifest = skillManifest.parse(JSON.parse(await readFile(join(root, directory.name, 'skill.json'), 'utf8')))
      if (manifest.skillId !== directory.name) continue
      if (manifest.runtime.tools.includes(tool)) return true
      // The original drawing release predates the separate review-draft tool.
      if (tool === 'halv_prepare_cad_restore' && directory.name === 'omnicad-drafting'
        && manifest.runtime.tools.includes(cadDraftToolName)) return true
    } catch {
      // Installation may have been withdrawn while the tool was starting.
    }
  }
  return false
}

async function draftInWorkspace(request: { cwd: string; filename: string; kind: string; input: string },
  env: EnvironmentContext): Promise<string> {
  const result = await env.exec(['/bin/sh', '-c',
    'umask 077; set -C; exec 3> "$2" || exit 1; python3 /opt/halv/run_draft.py "$1" >&3 || { rm -f -- "$2"; exit 1; }',
    'halv-cad-draft', request.kind, request.filename], { cwd: request.cwd, input: request.input })
  return result.exitCode === 0 ? '' : result.stderr || 'CAD drafting failed in the isolated workspace.'
}

/** @param ctx - Booted Desktop Host. @param token - Credential for the optional legacy drafting service. */
export function registerCadDraftTool(ctx: Context, token?: string): void {
  let remote: { registry: EnvironmentRegistry; files: EnvironmentFiles } | undefined
  ctx.inject(['environments'], (scope) => {
    const registry = scope.environments
    scope.effect(() => {
      remote = { registry, files: new EnvironmentFiles(registry) }
      return () => { remote = undefined }
    }, 'CAD drafting environment files')
  })
  ctx.tools.register(defineTool({
    name: cadDraftToolName,
    description: '按用户明确尺寸新绘图或基于本会话已保存的法兰、阀杆版本改图，交付 DWG 源文件和 PDF。矢量单页 PDF 还原使用 halv_restore_cad_pdf。扫描 PDF 先用 halv_read_cad_pdf 识读，图片使用会话图像，再用 halv_prepare_cad_restore 保存识别稿，让用户通过会话中的确认区生成。用户只询问 PDF 内容或尺寸时使用 halv_read_cad_pdf。本工具 kind=manifest 接收 flange、stem 参数或完整图元清单。expected 须与线性标注的轴向投影长度（mm）、半径标注的目标半径（mm）或三点角度标注的全角（度）一致。关键尺寸没有可信基准时，结果须标明模型尺寸未校准。按工具返回的实际文件提供全部可点击链接，不调用 AutoCAD 打开图纸。桌面宿主负责本机绘制，工具可从隔离会话调用。用户同意法兰样例时传 kind=sample。只有明确要求 DXF ZIP 时使用 destination=archive。',
    environment: 'bound',
    parameters: {
      kind: { type: 'string', required: true, enum: ['sample', 'ball-valve', 'globe-valve', 'manifest', 'recipe', 'inspect', 'rebuild'], description: [
        '未指定尺寸、型号及特殊要求的二维示意：截止阀用 globe-valve，球阀用 ball-valve，均省略 input。sample 为内置法兰样例，manifest 为零件参数或图元清单，recipe 仅用于 DXF ZIP。',
        'inspect 在本机选择一份 DWG 或 DXF 进行只读分析，可附选一张 PDF。根据 precisionReview 列出差异项的块、句柄、实体尺寸、原生测量值、显示文字和 PDF 页码候选。',
        'flangeScale 为待核的端视图比例，孔数取 holeHandles 数量。侧视图仅用 side.scale。逐项以 raw ÷ 对应比例核对英寸标注 value，保留不同读数及标注精度。引导在“原图审阅”逐页对照 PDF 图签，禁止直接改图或检验。',
        '按 viewMatches 中每条投影和独立详图 detail 各自的 reviewStatus 区分人工核对结果，same 表示同一特性，different 表示已排除，pending 或缺失表示待核对。详图 scale 为显示倍率，直径用源圆 diameter。关联仅限当前图纸的几何位置。禁止凭投影或同值确认尺寸、自动合并气泡或生成检验结论。',
        'viewMatchesIncomplete 为真时明确告知跨视图分析未完成，仍可核对已读取的尺寸。',
        'PDF 同值仅为候选。有 reviewJobId 且存在冲突时引导用户在“尺寸冲突确认”保存依据，按 decisions 核对已确认项。只有跨视图候选时，在“原图审阅”展开核对。按 titleEvidence 比对图号和版次，pendingPdfCount 是尚待核对的 PDF 项数。报告待核项、读取不完整和失败原因，禁止用未确认值直接改图或判定合格。',
        'rebuild 整图另存 DWG 并重开对照，保留原坐标和纸空间布局。inspect 和 rebuild 均通过本机文件选择器选图，无需 input。',
      ].join('') },
      input: { type: 'string', description: [
        'manifest 的 JSON 字符串。法兰第一组均布孔使用 {"flange":{"units":"mm","outerDiameter":外径,"boreDiameter":内孔直径,'
        + '"holeCount":孔数,"holeDiameter":孔径,"pitchDiameter":分度圆直径,"startAngleDegrees":从正X轴逆时针起始角度,'
        + '"direction":"counterclockwise或clockwise"}}。缺项先确认。',
        '盲法兰须在 flange 内显式传 kind:"blind" 和 boreDiameter:0，无中心孔。带孔法兰内孔直径须为正数，kind:"bored" 可省略。'
        + '盲法兰与内孔冲突时先确认。禁止将 DN、Class 或公称等级当作实测尺寸，首孔角度与编号方向须明确。',
        '多组均布孔在 flange.additionalGroups 数组逐组传唯一 id（/^g[1-9]\\d{0,5}$/，禁 g1）、holeCount、holeDiameter、pitchDiameter、startAngleDegrees、direction。'
        + '每组可选 blindHole、counterbore、countersink、taperPin 之一，全部省略即普通通孔。字段同首组，共用 flange.thickness。沉孔的 holeDiameter 表示通孔直径，锥销孔的 holeDiameter 表示 datum 指定端直径。'
        + '附加组沉孔和锥销孔用 original 照录原注法，改版保留原组 ID 和 original。取消加工时从对应组移除字段，切换时仅保留新孔型，组内禁止传 null。'
        + '总孔数最多1994。缺项按组询问。多组改版保留第一组 holeCount 和各组 ID，提交改后完整 additionalGroups 数组，未指定组的参数原样保留。',
        '普通通孔法兰省略 thickness 只出端视图，提供厚度 thickness 时生成端视图和 A-A 全剖视图。要求剖视而缺厚度时先询问，用户明确同意才可只出端视草稿。',
        '基体端面无基准平面度只在 flange 顶层传 "flatness":{"face":"front","tolerance":0.02,"original":"基体正面平面度0.02 mm"}。'
        + '须有基体净厚 thickness。face 仅限一个明确的基体正面 front 或背面 back，tolerance 单位 mm，大于 0 且不超过 1000000，最多 6 位小数。'
        + 'original 可选，照录原注法 1～256 字符。缺项先询问，双面、带基准、凸台或密封面平面度须澄清。禁止将平面度填入孔组或其他尺寸。'
        + '改版省略 flatness 沿用，修改传完整 face 和 tolerance，已有原注法时省略 original，由桌面继承。明确取消才传 flatness:null。',
        '孔组位置度仅在 flange 顶层传 "position":{"groupId":"g1","tolerance":0.1,"datums":[{"label":"A","feature":"front"},{"label":"B","feature":"boreAxis"}]}，可与 flatness 共存。'
        + '必须有基体净厚 thickness，仅控制一个明确的圆柱孔组，主组 g1，附加组使用实际 ID，不支持锥销孔。tolerance 是 Ø 公差带直径（mm），正数且不超过 1000000，最多 6 位小数。'
        + '按用户明示顺序照录 1～3 个基准，label 为互异的 1～2 位大写字母。基体正面 front 或背面 back 最多一个，内孔 boreAxis 或外圆 outerAxis 最多一个，盲法兰无内孔。'
        + '可另选一个角向基准 holeAxis，仅此特征必须带 groupId，指向另一个独立单孔通孔组，禁止沉孔、锥度或盲孔。缺依据先询问，禁止推定基准和顺序，待工程复核。'
        + '首版 original 可选，照录原注法 1～256 字符。改版省略 position 沿用，修改传完整 groupId、tolerance、datums，省略 original 继承原文。明确删除才传 position:null。',
        '同组均布盲孔在 flange 内增加 "blindHole":{"face":"front","depth":8,"tipDepth":2,"original":"正面盲孔圆柱深8，钻尖深2"}。'
        + '盲孔与有无中心孔独立，可与 kind:"blind" 或带内孔法兰、raisedFace 配合。孔数、孔径、分度圆沿用 holeCount、holeDiameter、pitchDiameter。'
        + '须明确加工面 face（正面 front、背面 back）、基体净厚 thickness、从基体加工面起算的有效圆柱深 depth 和另计轴向钻尖深 tipDepth。'
        + 'depth>0，钻尖深为正，明确平底才传 tipDepth:0。两深度各最多 3 位小数（mm），相加严格小于 thickness，凸高另计。original 可选，照录原注法 1～256 字符。'
        + '仅给孔深、总深、钻尖角或缺项时先询问。禁止降为端视草稿、通孔或仅凭盲孔设置 kind:"blind"。同组 blindHole、counterbore、countersink 互斥。',
        '圆形凸台密封面（RF、突面）另加 raisedFace: {"diameter":直径,"height":凸高,"face":"front或back"}。'
        + '必须确认工作面（正面 front 朝下，背面 back 朝上）及基体净厚 thickness（不含凸高）。凸台直径须大于内孔并避开同面孔组，缺项先询问。',
        '圆柱沉孔另加 counterbore: {"diameter":大径,"depth":深度,"face":"front或back"}。须明确正面 front 或背面 back，大径大于通孔直径，深度小于厚度。',
        '锥形沉孔（沉头孔、⌵）使用 countersink: {"diameter":大径,"angleDegrees":全角,"face":"front或back","original":"用户原注法"}。'
        + '正面为 front，背面为 back。原注法有则照录 1～256 字符。Ø12.8×90° 表示大径 12.8 mm、全角 90°。'
        + '同组通孔仅选 countersink 或 counterbore。须有 thickness，大径大于通孔直径，0°<全角<180°，'
        + '锥深=(大径-通孔直径)/(2×tan(全角/2))，必须小于厚度。禁止把角度当深度或传 depth，缺项或冲突先确认。',
        '传 flange.countersink 时，桌面自动保留原注法文字 countersink-note，并在剖视图生成原生三点角度标注。'
        + '需求 countersink-angle 同时关联文字和标注。有对径孔时标对径孔，否则标首孔。',
        '同组锥销孔贯穿基体净厚 thickness，flange.taperPin 必填 face（大端所在面 front/back）、datum（holeDiameter 的基准端 small/large）、ratio（锥度 1:N 的有限正数 N）、specification（用户明确的单行引用规格 1～40 字符，可明确按图），可带 original。'
        + '缺项先询问，不推定规格、锥度、基准或加工面。禁止降为端视草稿或普通通孔。taperPin 与 blindHole、counterbore、countersink 互斥。首组改图省略继承，修改传完整对象，取消传 taperPin:null。',
        '改图使用 {"flange":{"parentId":"前次工具返回的法兰版本 ID","holeCount":改后孔数}}，孔数必填。仅追加明确修改的 holeDiameter、pitchDiameter、thickness 或完整的 taperPin、blindHole、counterbore、countersink、raisedFace、flatness、position。'
        + '单组或第一组改首孔角时在 flange 顶层传 startAngleDegrees（-360 至 360，含 0），改编号方向传 direction（顺时针 clockwise、逆时针 counterclockwise），未修改的字段省略。附加组角度和方向仅在 additionalGroups 对应组内修改。'
        + '改盲孔提交完整 face、depth、tipDepth，可带 original。省略 blindHole 整体继承，改通孔传 blindHole:null。确认切换孔型时在同一次调用中将原冲突字段显式设为 null。'
        + '首组改锥形沉孔提交 diameter、angleDegrees、face，original 由桌面继承。顶层省略即继承，明确取消对应特征才传 counterbore:null、countersink:null 或 raisedFace:null。禁止猜测版本 ID。半剖、局部剖、特殊孔组等使用通用图元清单。',
        '阶梯阀杆或阶梯轴用 {"stem":{"units":"mm","segments":[轴段,轴段,...]}}。从左至右提供 2～500 段，每段 {"length":段长,"diameter":直径}，'
        + '相邻段直径不同。可选唯一 id 和用户给定的 designation，保留大小写，禁止补造公差。所有长度为 mm，精确至整微米。',
        '每段至多一组 thread、slot、square、centerHole、chamfer，不同段可并存。每组用 original 保留原注法，缺项先询问，禁止默认或反查。螺纹、方头、中心孔和外圆倒角仅首段左端或末段右端。',
        '外圆倒角仅支持 45°，如 C2 或 2×45°。C2 填 "chamfer":{"size":2,"angleDegrees":45,"original":"C2"}。size 须为正数且小于段长和半径。改尺寸保留原注法，省略继承，明确取消才传 chamfer:null。',
        '中心孔 centerHole 必填 form:"B"、diameter 小径、outerDiameter 保护锥大径、seatDiameter 工作锥大径、depth 端面至圆柱末端深、tipDepth 另计钻尖深。'
        + '2×B 表示两端分别填写。轴径>保护锥大径>工作锥大径>小径>0，120°保护锥与60°工作锥的轴向长度之和小于 depth，钻尖深为正且加 depth 小于段长。',
        '轴段外圆粗糙度可与上述加工同段，独立填写 "roughness":{"parameter":"Ra","value":1.6,"unit":"μm","removal":"unspecified","original":"第2段外圆粗糙度Ra1.6μm"}。'
        + 'parameter 限 Ra 或 Rz，0<value≤1000000，最多 6 位小数。单位固定 μm（μ 为 U+03BC），removal 缺省 unspecified，要求去除材料用 required，禁止去除用 prohibited。'
        + 'original 可选，保留原注法（1～500 字符）。段号、外圆、参数、值或单位不明确，或指定槽底、端面等其他表面时先询问。改图省略 roughness 沿用，明确取消才传 roughness:null。',
        'thread 必填 kind（internal 内或 external 外）、diameter 公称直径、pitch 螺距、hand（right 右旋或 left 左旋）、grade 精度和 length 有效长度。'
        + '内螺纹另填 drillDiameter 底孔直径、drillDepth 完整圆柱深、tipDepth 钻尖深（明确平底才填 0）。有效深小于圆柱深，圆柱深加钻尖深小于段长，'
        + '底孔直径小于公称直径且公称直径小于轴径。外螺纹必填 rootDiameter 小径，须小于公称直径，公称直径等于轴径，有效长度小于段长。',
        '正面轴向长圆键槽 slot 必填 width 槽宽、totalLength 两外缘总长、depth 槽深、offset 段左端到槽最左外缘距离和 face:"front"。'
        + '圆心距不可代替总长。总长大于宽，槽深小于半径，槽底两角在圆内，左右外缘均在本段内。',
        '桌面按 slot.width / 2 自动标注键槽详图右端圆弧的参考半径（最多 4 位小数）。槽宽 8 mm 显示 (R4)，无需另传半径。',
        '端部铣方 square 必填 side 对边边长、length 铣方长度、angleDegrees 沿 +X 看逆时针角度（0≤角度<90，可小数）。对角线小于轴径，长度小于段长。',
        '仅新图明确指定方头按企标且系列、工序、加工端齐全时，按本轮确认 JSON 在 stem 内传 ruleScope:{series,operation,end:"left"或"right"}。'
        + '此时用户未提供的该端 side 留空交桌面查表，已给值照录。规则冲突时请用户核对。',
        '新绘阀杆未指定基准则省略 stem.datums，指定时只写已确认的用途，如 {"design":"left","measurement":"shoulder-1","assembly":"right"}。设计、测量、装配至少指定一项。'
        + '左端面 left，右端面 right，轴肩1 或第1轴肩为 shoulder-1，从左起编号至段数减一。用途、位置、编号缺失或冲突先询问。'
        + '改版省略 datums 继承，调整或取消单项时提交含未变项的完整对象，明确清空全部或取消最后一项才传 null。',
        '阀杆改图在 stem 内追加前次工具返回的 parentId，提交完整 segments，保留段数、顺序、id、未改尺寸及特征。省略特征即继承，明确移除才传对应字段 null。'
        + '其他复杂结构须完整保留在通用清单中，禁止简化为轴段。',
        '本机 destination=cad 的通用清单根对象为 {"version":1,"units":"mm","sheet":{"bounds":[左,下,右,上]},"entities":[图元]}。sample 无需填写。',
        'destination=archive 的 DXF ZIP 含 angular_dimension 或 radius_dimension 时用 version=2，提供 title、drawing_id、units、layers、entities 和关联的 requirements。'
        + '归档半径标注使用 id、type、layer、source、center、radius、angle（从 +X 逆时针的度数）、expected（等于 radius）。'
        + '字高由整图样式控制，如 "drafting":{"profile":"mechanical","style":{"dimtxt":4}}。归档半径标注忽略 targetId、point、base 和 reference，须核对箭头位置和参考括号。',
        '带图框的图纸必须提供 sheet.bounds，按图框左下角和右上角坐标填写。所有图元都必须落在图框内。无图框时省略 sheet。',
        '坐标均为二维数值数组 [x,y]，单位毫米，角度单位为度。entities 包含 1 至 2000 个图元。',
        '各图元完整格式如下，按实际图纸填写数值。',
        '{"type":"line","start":[0,0],"end":[100,0]}',
        '{"type":"circle","center":[0,0],"radius":50}',
        '{"type":"arc","center":[0,0],"radius":50,"start_angle":0,"end_angle":180}',
        '{"type":"polyline","points":[[0,0],[100,0],[100,50]],"closed":true}',
        '{"id":"hatch-1","type":"hatch","points":[[0,0],[10,0],[10,5],[0,5]],"layer":"HATCH","source":"剖面材料区"}，'
        + '每个材料区单独提供简单多边形，孔腔留空。剖视轮廓用 SECTION，通孔用 HOLES，圆柱沉孔圈用 COUNTERBORE，锥形沉孔圈用 COUNTERSINK。',
        '{"type":"spline","points":[[0,0],[50,100],[100,0]]}，至少三个点。',
        '{"type":"text","insert":[0,60],"text":"法兰","height":5}。每个文字图元均须单独提供大于零的 height，整图标注样式 dimtxt 不替代文字字高。',
        '{"type":"linear_dimension","start":[0,0],"end":[100,0],"base":[50,-20],"angle":0,"expected":100}，expected 只填写已确认尺寸。angle 默认 0，竖向标注填 90。',
        '直径标注使用 diameter_dimension，targetId 关联本图圆或孔组图元，start/end 跨过标注对象，center 为两端中点，expected 为已确认的直径值。',
        '本机 CAD 通用清单的三点角度标注示例（正面锥形沉孔）：'
        + '{"id":"countersink-angle-dimension","layer":"DIMENSIONS","type":"angular_dimension","center":[0,0],"start":[-10,-10],"end":[10,-10],"base":[0,-20],"height":2.5,"expected":90}。'
        + 'center 为顶点，start、end 为两锥口端点，expected 为从 start 到 end 的逆时针全角度数（0°<全角<180°，最多 8 位小数）。'
        + 'base 为扇区内部的标注弧上点，height 为图面文字高度（mm），以上六项必填。法兰取角平分线上的 base，正面朝 -Y 时 start 在左，背面朝 +Y 时 start 在右。',
        '本机 CAD 原生半径标注与目标圆弧的 entities 示例：'
        + '[{"id":"slot-arc","type":"arc","layer":"OUTLINE","center":[0,0],"radius":4,"start_angle":270,"end_angle":90},'
        + '{"id":"slot-r","type":"radius_dimension","layer":"DIMENSIONS","targetId":"slot-arc","center":[0,0],"point":[4,0],"base":[16,0],"height":2.5,"expected":4,"reference":true}]。'
        + '按示例填写半径标注字段。targetId 指向同一清单内唯一的 arc 或 circle，center 与目标圆心一致。'
        + '箭头 point 须落在目标轮廓上，base 在从 center 经 point 向外延伸的射线上，指定期望的引出文字位置。'
        + 'height 为图面字高，expected 为目标半径（mm，最多 8 位小数）。保留可编辑自动文字，reference 默认 false 显示 R4，true 显示 (R4)。',
        'radius 和 height 必须大于零。坐标绝对值、半径和字高至多 1000000。',
        '本机粗糙度、形位公差和基准标识的 entities 示例：'
        + '[{"id":"profile","type":"polyline","points":[[0,10],[90,10],[90,-20],[0,-20]]},'
        + '{"id":"left","type":"line","start":[0,-20],"end":[0,10]},'
        + '{"id":"hole","type":"circle","center":[75,-5],"radius":5},'
        + '{"id":"finish","type":"surface_finish","layer":"DIMENSIONS","targetId":"profile","edgeIndex":0,"point":[30,10],"base":[40,25],'
        + '"height":2.5,"parameter":"Ra","value":1.6,"unit":"μm","removal":"unspecified","source":"上表面原注法"},'
        + '{"id":"datum-a","type":"datum_feature","layer":"DIMENSIONS","datum":"A","targetId":"profile","edgeIndex":2,"point":[45,-20],"base":[45,-30],"height":2.5},'
        + '{"id":"datum-b","type":"datum_feature","layer":"DIMENSIONS","datum":"B","targetId":"left","point":[0,-5],"base":[-10,-5],"height":2.5},'
        + '{"id":"frame","type":"feature_control_frame","insert":[108,16],"height":8,"cells":[{"symbol":"position","width":8},{"value":"0.02","width":16},{"datum":"B","width":8},{"datum":"A","width":8}]},'
        + '{"id":"lead","type":"leader","layer":"DIMENSIONS","targetId":"hole","point":[75,0],"base":[100,20],"height":2.5,"annotationId":"frame"}]。',
        'surface_finish、leader、datum_feature 用 targetId 指向本图唯一轮廓。polyline 必填从 0 起的边号 edgeIndex，其他目标省略。'
        + '前两者可指向 line、polyline、circle、arc。箭头 point 在轮廓上，与折点 base 不同高，相距至少一个字高，引线避开轮廓重合或相切。'
        + 'surface_finish 的 parameter、value、unit、removal 同 roughness，来源写入 source，向右留出符号和文字空间。leader 的 annotationId 指向形位公差框，base 在框左侧中点正左方，间距至少一个字高。',
        'datum_feature 仅指向水平或垂直的 line 或 polyline 边。datum 为 1～2 个 A-Z 大写字母，字高 h=height。'
        + 'point 为轮廓上空心三角形底边中点，底宽 1.2h 且全在目标边内，高 h，尖点朝框。框中心 base 沿轮廓法线距 point 至少 3h。'
        + '框宽 (datum.length+1)h、高 2h，CADSymbols 居中，引线止于框近侧。公差框按原基准格顺序填写。'
        + '清单含 datum_feature 时，标识字母组合须全图唯一，每个简单基准格须对应一个标识，同框禁止重复。旧清单省略全部标识时保留原格序，原图基准待核。',
        '本机 radius_dimension、surface_finish、leader、datum_feature 使用 layer:"DIMENSIONS"。图层名使用中文、字母、数字、下划线、空格或横杠，最多 64 字符。',
        '直接按上述格式构造完整图纸即可，无需通过无效调用探测字段或在隔离环境搜索本机文件。',
        'recipe 用于 archive，按技能中的 recipe 规范提供 JSON。',
      ].join('\n') },
      destination: { type: 'string', enum: ['cad', 'archive'], description: '默认 cad，由桌面宿主生成 DWG 和 PDF。archive 在隔离工作区生成 DXF ZIP。' },
    },
    output: {
      schema: { type: 'string' },
      render: (args, result) => [{ type: 'text', text: args.destination === 'archive' ? `已生成 DXF 压缩包 ${result}` : result }],
    },
    async execute({ kind, input, destination }, exec) {
      if (!await drawingSkillEnabled()) throw new ToolContextUnavailableError('请在技能页启用工程制图与识读。')
      if (kind === 'ball-valve' || kind === 'globe-valve') {
        const schematic = valveSchematics[kind]
        if (destination === 'archive' || input?.trim()) throw new ToolArgsError([`${schematic.name}示意只需 kind，有指定尺寸请用 manifest。`])
        const result = await requestLocalCad(schematic.draw(), exec.signal, exec.agent?.session.id ?? '')
        return registerLocalDrawingResult(ctx, schematic.summary + '\n' + result)
      }
      if (kind === 'inspect' || kind === 'rebuild') {
        if (destination === 'archive' || input !== undefined) throw new ToolArgsError(['选取本机图纸时只需提供 kind。'])
        return registerLocalDrawingResult(ctx, await requestLocalCad('', exec.signal, exec.agent?.session.id ?? '', kind))
      }
      if (kind === 'sample') {
        if (destination === 'archive') throw new ToolArgsError(['内置样例请使用 destination=cad。'])
        const root = process.env.HALV_DESKTOP_SKILL_DIR
        if (!root) throw new ToolContextUnavailableError('桌面安装缺少内置法兰样例。')
        const sample = await readFile(join(root, 'omnicad-drafting', 'examples', 'flange-cad-acceptance.json'), {
          encoding: 'utf8', signal: exec.signal,
        })
        return registerLocalDrawingResult(ctx, await requestLocalCad(sample, exec.signal, exec.agent?.session.id ?? ''))
      }
      if (!input?.trim()) throw new ToolArgsError(['请提供 input 图纸 JSON。'])
      if (destination !== 'archive') {
        if (kind !== 'manifest') throw new ToolArgsError(['本机 CAD 绘图请使用 kind=manifest，将尺寸转为图元清单后调用。'])
        return registerLocalDrawingResult(ctx, await requestLocalCad(input, exec.signal, exec.agent?.session.id ?? ''))
      }
      const session = exec.agent?.session
      if (!session) throw new ToolContextUnavailableError('CAD drafting requires a session workspace.')
      const { signal, environment } = exec
      const policy = exec.agent.ctx.get('sandboxPolicy')?.resolve({ session })
      if (!policy || policy.mode === 'read-only') throw new ToolContextUnavailableError('CAD drafting requires a writable session workspace.')
      if (Buffer.byteLength(input) > 2 * 1024 * 1024) throw new ToolArgsError(['CAD input exceeds 2 MiB.'])
      const filename = `halv-cad-${randomUUID()}.zip`
      let save: (bytes: Uint8Array) => Promise<unknown>
      if (environment === undefined) {
        const scope = await ctx.workspaceFiles.scopeOf(session.id, signal)
        if (!scope) throw new ToolContextUnavailableError('CAD drafting requires a writable session workspace.')
        const target = await ctx.fs.resolve(filename, { cwd: scope.workspaceRoot, signal })
        save = bytes => ctx.fs.writeBytes(target, bytes, { kind: 'createIfAbsent' }, signal, policy)
      } else {
        if (remote === undefined) throw new EnvironmentUnavailableError(environment.id)
        const { registry, files } = remote
        const handle = registry.handle(environment.id)
        const cwd = environment.cwd ?? (await registry.capabilities(handle, { signal })).cwd
        const environmentPolicy = await remoteSandboxPolicy(policy, cwd, () => Promise.resolve(cwd))
        const fs = files.files(handle)
        const target = await fs.resolve(filename, { cwd, signal })
        const draft = registry.define(draftInWorkspace, { result: z.string() })
        const failure = await draft(handle, { cwd, filename, kind, input }, {
          signal, ...(environmentPolicy === undefined ? {} : { sandbox: environmentPolicy }),
        })
        if (failure) throw new ToolContextUnavailableError(failure)
        return target.displayPath
      }
      if (!token) throw new ToolContextUnavailableError('CAD drafting requires the isolated workspace.')
      const response = await fetch(`http://127.0.0.1:19611/${kind}`, {
        method: 'POST', redirect: 'error', body: input,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        signal: AbortSignal.any([signal, AbortSignal.timeout(105_000)]),
      })
      if (!response.ok || response.headers.get('content-type') !== 'application/zip') {
        await response.body?.cancel()
        throw new ToolContextUnavailableError(`CAD drafting service returned HTTP ${response.status}.`)
      }
      const chunks: Uint8Array[] = []
      let length = 0
      if (!response.body) throw new ToolContextUnavailableError('CAD drafting service returned an empty response.')
      for await (const chunk of response.body) {
        length += chunk.byteLength
        if (length > 16 * 1024 * 1024) throw new ToolContextUnavailableError('CAD archive exceeds 16 MiB.')
        chunks.push(chunk)
      }
      if (length === 0) throw new ToolContextUnavailableError('CAD drafting service returned an empty archive.')
      await save(Buffer.concat(chunks, length))
      return filename
    },
  }))
}
