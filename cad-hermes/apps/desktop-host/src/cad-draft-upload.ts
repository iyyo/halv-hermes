import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import { z } from 'zod'
import { requestLocalCad } from './cad-local-request.ts'
import { drawingUpload } from './cad-draft-history.ts'
import { balloonGuide, pairedReminder, pairedReview } from './cad-draft-pair.ts'
import { revisedFlange } from './cad-draft-flange.ts'
import { additionalGroupsSchema, groupSelector, layout } from './cad-draft-groups.ts'
import { blindHoleSchema } from './cad-draft-blind-hole.ts'
import { counterboreSchema } from './cad-draft-counterbore.ts'
import { patternRecessQuestions } from './cad-draft-group-recess.ts'
import { countersinkSchema } from './cad-draft-countersink.ts'
import { raisedFaceSchema } from './cad-draft-raised-face.ts'
import { flatnessSchema } from './cad-draft-flatness.ts'
import { positionSchema } from './cad-draft-position.ts'
import { taperPinSchema } from './cad-draft-taper-pin.ts'
import { flangeParent, parseJson, savedDrawing, type DrawingRequest, type Parent } from './cad-draft-parameters.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'cad-draft-route': { kind: 'cad-draft-route'; form: 'instructions'; matched?: Parent }
  }
}

type Revision = Extract<DrawingRequest, { route: 'flange-revision' }>
const size = z.number().positive().max(1e6)
const recipe = layout.extend({
  units: z.literal('mm'), kind: z.enum(['blind', 'bored']).optional(),
  outerDiameter: size, boreDiameter: z.number().nonnegative().max(1e6), thickness: size.optional(),
  raisedFace: raisedFaceSchema.optional(), blindHole: blindHoleSchema.optional(), taperPin: taperPinSchema.optional(),
  counterbore: counterboreSchema.optional(), countersink: countersinkSchema.optional(),
  additionalGroups: additionalGroupsSchema.optional(), flatness: flatnessSchema.optional(), position: positionSchema.optional(),
}).strict().refine(item => [item.blindHole, item.taperPin, item.counterbore, item.countersink].filter(Boolean).length <= 1)
const result = z.strictObject({
  jobId: z.uuid(), flange: z.strictObject({ drawingId: z.uuid(), parentId: z.uuid().optional(), recipe }),
})

const fileReference = /^(?:请|麻烦)?(?:帮我|给我)?(?:把|将)?(?:这张|这个|这份|该|所附|上传的?|附件中?的?)?(?:原图|旧图|图纸?|(DWG|DXF)(?:文件|图纸?)?)?(?:中|上|里)?的?/iu
const selectFile = '请只上传一份 DWG 或 DXF 原图，并核对法兰孔组。'

/** A section is global. Never extract just the hole edit from a compound request. */
function uploadedSection(command: string, splitNumber: boolean): Revision['changes'] | undefined {
  if (!/全剖|补(?:充|上)?(?:法兰)?厚/u.test(command)) return
  if (/阀杆|垫片|阀体|轴段|不要|无需|是否|能否|如何|怎么|[？?]|^(?:别|读取?|检查|核对|解释|查看|分析|对比)/u.test(command)) return
  const normalized = command.replace(/^(法兰)?(?:画|出)(?=(?:一?[张个])?(?:法兰)?(?:A[-—–]A)?全剖)/iu, '$1生成')
    .replace(/(\d(?:mm|毫米)?)(?=(?:生成|补画|出|画)(?:A[-—–]A)?全剖)/iu, '$1，')
    .replace(/(全剖(?:视图?|图)?)(?=(?:补(?:充|上)?)?(?:法兰)?厚)/u, '$1，')
  const changes = splitNumber ? undefined : revisedFlange(normalized)
  if (changes?.fullSection && !changes.thicknessIssue) return changes
  if (!/补|加|生成|出|画|改|调整/u.test(command)) return
  const issue = changes?.thicknessIssue ?? '请单独提供法兰厚度（mm）并明确生成 A-A 全剖，不能同时改孔或指定孔组。'
  return { fullSection: true, thicknessIssue: issue }
}

function uploadChanges(command: string) {
  const changes = revisedFlange(command.replace(/分度圆直径[（(]PCD[）)]/giu, 'PCD'))
  if (!changes) return
  const { holeCount, holeDiameter, pitchDiameter, counterboreDepth } = changes
  const allowed = ['target', 'throughOnly', 'blindOnly', 'taperOnly', 'holeCount', 'holeDiameter', 'pitchDiameter', 'counterboreDepth']
  if (Object.keys(changes).some(key => !allowed.includes(key))) return
  if ([holeCount, holeDiameter, pitchDiameter].filter(Boolean).length !== 1) return
  if (counterboreDepth !== undefined) {
    if (!holeDiameter || !counterboreDepth || changes.blindOnly || changes.taperOnly) return
    // 联合改动必须明确两项新值，不能把附带的原图尺寸也当作修改指令。
    const verbs = command.match(/(?:修改|更改|改|调整|换|设)(?:成|为|至|到)/gu)
    if (!command.includes('分别') && verbs?.length !== 2) return
  }
  return changes
}

export function uploadedRevision(content: UserMessage['content']): Revision | undefined {
  const file = drawingUpload(content)
  if (!file) return
  const source = content.filter(block => block.type === 'text').map(block => block.text).join('，')
  const splitNumber = /\d\s+\d/u.test(source)
  const text = source.replace(/\s+/gu, '')
  const prefix = fileReference.exec(text)
  const command = text.slice(prefix?.[0].length).replace(/^(?:这张|这个|该)(?=法兰)/u, '').replace(/^法兰图纸?的?/u, '法兰')
  const control = /平面度|位置度/u.test(command) && revisedFlange(command, source)
  const changes = control || uploadedSection(command, splitNumber) || (!splitNumber && uploadChanges(command))
  if (!changes) return
  const { format, digest } = file
  const named = prefix?.[1]?.toLowerCase()
  if (changes.thicknessIssue) {
    return { route: 'flange-revision', changes, upload: { format, issue: changes.thicknessIssue } }
  }
  const upload = digest && (!named || named === format) ? { format, digest } : { format, issue: selectFile }
  return { route: 'flange-revision', changes, upload }
}

/** 仅下一条用户消息可选择已匹配的孔组。附件及其他话题均结束追问。 */
export function uploadDialogue() {
  const pending = new WeakMap<Agent, Revision>()
  return {
    remember(agent: Agent, request: DrawingRequest) {
      if (request.route === 'flange-revision' && request.upload && request.parent?.additionalGroups?.length &&
          !request.changes.target && !request.changes.fullSection &&
          request.changes.flatness === undefined && request.changes.position === undefined) {
        pending.set(agent, request)
      }
    },
    claim(agent: Agent, content: UserMessage['content']) {
      const prior = pending.get(agent)
      pending.delete(agent)
      const [block] = content
      if (content.length !== 1 || block?.type !== 'text') return pairedReview(content) ?? uploadedRevision(content)
      if (!prior) return
      const answer = block.text.replace(/\s+/gu, '').replace(/[。！!]+$/u, '').replace(/^(?:选择|选|改|修改)/u, '')
      const group = groupSelector(answer.replace(/^(?:首组|主组|g1)$/iu, '第一组'))
      if (!group || group.rest) return
      const { ordinal, id } = group
      return { ...prior, changes: { ...prior.changes, target: { ordinal, id } } }
    },
  }
}

function sizeIssue(parent: Parent, { target, holeDiameter, pitchDiameter, counterboreDepth }: Revision['changes']) {
  if (!holeDiameter && !pitchDiameter) return
  const groups = parent.additionalGroups ?? []
  if (groups.length && !target) return
  const primary = !target || (target.ordinal === 1 && !target.id)
  const group = primary ? parent : target.id ? groups.find(item => item.id === target.id) : groups[target.ordinal - 2]
  if (!group) return
  const diameter = holeDiameter ?? group.holeDiameter
  const pitch = pitchDiameter ?? group.pitchDiameter
  if (!diameter || !pitch) return '请核对原图孔径与分度圆直径。'
  const counterbore = group.counterbore && { ...group.counterbore, depth: counterboreDepth ?? group.counterbore.depth }
  if (counterboreDepth && !counterbore) return '指定孔组没有已确认的圆柱沉孔，请核对孔型。'
  const errors = patternRecessQuestions({ ...group, holeDiameter: diameter, counterbore }, parent.thickness)
  if (errors.length) return '修改后与原图沉孔冲突，请核对' + errors.join('、') + '。'
  const envelope = counterbore?.diameter ?? group.countersink?.diameter ?? diameter
  if (pitch <= (parent.boreDiameter ?? 0) + envelope || (parent.outerDiameter && pitch + envelope >= parent.outerDiameter)
    || (group.holeCount && group.holeCount > 1 && pitch * Math.sin(Math.PI / group.holeCount) <= envelope)) {
    return '修改后孔与法兰边界或相邻孔相交或相切，请核对孔径和分度圆直径。'
  }
}

const count = z.int().nonnegative()
const fileSizeIssue = z.strictObject({ issue: z.enum(['cad-too-large', 'pdf-too-large']) })
const summary = z.strictObject({
  dimensions: count, conflicts: count, pending: count, views: count,
  incomplete: z.boolean(), panel: z.enum(['dimensions', 'views', 'none', 'flange', 'scale', 'pair', 'balloons']), canRebuild: z.literal(true).optional(),
  groupCount: z.int().min(2).max(8).optional(), connectionDraft: z.literal(true).optional(),
}).refine(({ dimensions, conflicts, pending, views, panel, canRebuild, groupCount, incomplete, connectionDraft }) => {
  if (pending > dimensions || conflicts > dimensions) return false
  if (groupCount && (panel !== 'flange' || incomplete)) return false
  if (connectionDraft) return ['none', 'pair', 'balloons'].includes(panel) &&
    !incomplete && !conflicts && !pending && !views && !canRebuild
  if (panel === 'pair' || panel === 'balloons') return !conflicts && !pending && !views && !canRebuild
  if (panel === 'scale') return !dimensions && !views && !canRebuild && !incomplete
  if (panel === 'dimensions') return dimensions > 0
  if (panel === 'flange') return canRebuild && !conflicts && !pending && !views
  if (panel === 'none' && canRebuild) return false
  return !pending && (panel === 'views' ? views > 0 : views === 0)
})

function groupHint({ ordinal, id }: NonNullable<Revision['changes']['target']>) {
  // 组序号和原图 ID 是不同依据，不能据此推断分度圆排序。
  if (id && (ordinal !== 0 || !/^g\d+$/iu.test(id))) return
  const number = id ? Number(id.slice(1)) : ordinal
  if (!Number.isInteger(number) || number < 1 || number > 999999) return
  return id ? `G${number}` : `第${number}组`
}

function rebuildRequest(digest: string, changes: Revision['changes']) {
  if (changes.fullSection) {
    if (Object.keys(changes).some(key => key !== 'fullSection' && key !== 'thickness')) return
    const change = changes.thickness === undefined ? { fullSection: true } : { thickness: changes.thickness }
    return { digest, change, target: undefined }
  }
  const target = changes.target && groupHint(changes.target)
  if (changes.target && !target) return
  const keys = Object.keys(changes).filter(key => key !== 'throughOnly' && key !== 'target')
  const [key] = keys
  if (keys.length !== 1 || (key !== 'holeCount' && key !== 'holeDiameter' && key !== 'pitchDiameter')) return
  const value = layout.shape[key].safeParse(changes[key])
  if (value.success) return { digest, change: { [key]: value.data }, target }
}

async function reviewUpload(digest: string, changes: Revision['changes'] | { pdfDigest: string },
  signal: AbortSignal, sessionId: string, balloons = false) {
  const paired = 'pdfDigest' in changes
  const retry = paired ? '外图审阅未完成，请核对两份原图后重试。禁止出图或套用最近版本。'
    : '外图审阅未完成，请核对原图版次和孔组后重试。禁止套用最近版本。'
  try {
    signal.throwIfAborted()
    const request = paired ? undefined : rebuildRequest(digest, changes)
    const input = paired ? JSON.stringify({ digest, pdfDigest: changes.pdfDigest }) : request ? JSON.stringify(request) : digest
    const raw = await requestLocalCad(input, signal, sessionId, 'review-upload')
    signal.throwIfAborted()
    const result = parseJson(raw)
    const issue = fileSizeIssue.safeParse(result).data?.issue
    if (issue === 'cad-too-large') return 'DWG 或 DXF 超过 128 MiB，请精简图纸后重新上传。禁止出图或套用最近版本。'
    if (issue === 'pdf-too-large') return paired
      ? '配套 PDF 超过 32 MiB，可先单独审阅 CAD，或压缩 PDF 后重新上传两份原图。禁止出图或套用最近版本。' : retry
    const data = summary.parse(result)
    const { dimensions, conflicts, pending, views, incomplete, panel, canRebuild, groupCount } = data
    const section = request && ('thickness' in request.change || 'fullSection' in request.change)
    if (section && canRebuild && (panel !== 'flange' || incomplete)) return retry
    if (!paired && panel === 'pair') return retry
    // 只读审阅不返回重建孔组数，指定孔组时仍可核对原图。
    if (canRebuild && (!request || (request.target && !groupCount))) return retry
    if (panel === 'scale') {
      return '原图使用分解标注。请打开“原图审阅”核对法兰比例、外径、孔径与分度圆。有侧视图时另核对厚度、凸台直径和高度。换算值仅供比对，禁止直接改图或用于检验。'
    }
    const counts = panel === 'balloons' && !dimensions ? '已识别可标泡的图面读数。'
      : `尺寸 ${dimensions} 项，冲突 ${conflicts} 项，待核对 ${pending} 项，跨视图候选 ${views} 项。`
    const entry = panel === 'dimensions' ? '尺寸冲突确认' : '原图审阅'
    const connection = data.connectionDraft
      ? '如需改孔，请引导用户进入「原图审阅 → 从连接端新建法兰」，先确认 D2 是否为中心孔直径，选「其他直径」时填写实际中心孔直径。'
        + '核对首孔和编号方向，点「确认均布通孔并生成首版」，生成独立参数化首版后再改孔。本轮禁止宣称改孔成功。' : ''
    if (paired) return pairedReminder(data, counts, connection, balloons)
    const message = '未唯一匹配当前会话的法兰版本。仅作只读审阅，禁止套用最近版本、宣称出图或人工核对完成。'
    if (connection) {
      const group = changes.target && groupHint(changes.target)
      const intent = group ? `用户指定“${group}”。连接端仅支持单圈孔，请先核对目标孔组，禁止自动套用。` : ''
      return message + counts + intent + connection + (panel === 'balloons' ? balloonGuide : '')
    }
    const action = panel === 'balloons'
      ? balloonGuide + '如需改版，请回到原会话，上传该会话生成的法兰 DWG 并说明改动。仅有外图时，可核对尺寸后按完整参数新绘法兰。'
      : panel === 'dimensions' || panel === 'views' ? '请引导用户打开“' + entry + '”。' : ''
    if (section && canRebuild) {
      const groups = groupCount ? '逐组确认 ' + String(groupCount) + ' 组孔均为均布通孔' : '确认原图孔组为均布通孔'
      const thickness = request.change.thickness === undefined ? '填写法兰厚度（mm），禁止猜测厚度'
        : '核对法兰厚度 ' + String(request.change.thickness) + ' mm'
      return message + counts + '请引导用户在“法兰端视图重建”面板' + thickness + '，' + groups +
        '，确认孔序（首孔和编号方向）后，再生成独立端视图与 A-A 全剖草稿。禁止模型直接出图。'
    }
    const target = request?.target ? '用户指定“' + request.target + '”。' : ''
    const rebuild = groupCount
      ? `${target}识别到 ${groupCount} 组孔，优先按已核实的原图组号排列，其余按分度圆直径从大到小列出，禁止按排序推断原图组号或自动选组。`
        + '请引导用户在“法兰端视图重建”手选对应孔组，逐组确认首孔和编号方向后生成独立端视草稿。'
      : canRebuild ? '请引导用户在“法兰端视图重建”确认原图孔组、首孔和方向后生成独立端视草稿。' : ''
    const evidence = incomplete || panel === 'none' ? '证据不足，请核对原图版次和孔组。' : ''
    return message + counts + action + evidence + rebuild
  } catch {
    return signal.aborted ? '外图审阅已取消。禁止套用最近版本。' : retry
  }
}

/** 上传图版只按当前会话的文件摘要匹配。drawingId 是整条改版链的图号。 */
export async function revisionParent(session: Session, request: DrawingRequest,
  signal: AbortSignal, current: () => boolean): Promise<Parent | undefined> {
  if (request.route === 'pair-review') {
    if (request.pair && current()) {
      request.message = await reviewUpload(request.pair.digest, request.pair, signal, session.id, request.balloons)
    }
    return
  }
  if (request.route === 'stem-revision') return savedDrawing(session, '阀杆')
  if (request.route !== 'flange-revision') return
  const { upload } = request
  if (!upload) {
    delete request.parent
    delete request.reviewMatched
    try {
      const parent = await savedDrawing(session, '法兰', async (source) => {
        signal.throwIfAborted()
        if (!current()) return
        const raw = await requestLocalCad(JSON.stringify(source), signal, session.id, 'review-parent')
        signal.throwIfAborted()
        if (!current()) return
        const data = parseJson(raw)
        if (data === null) return null
        const match = result.parse(data)
        const reviewed = flangeParent(match.jobId, match.flange.recipe)
        if (reviewed) request.reviewMatched = true
        return reviewed
      })
      if (!signal.aborted && current()) return parent
    } catch {
      // A failed lookup cannot authorize an earlier chat version.
      return
    }
    return
  }
  if (upload.issue || !upload.digest) return
  if (upload.format === 'dxf') {
    if (!current()) return
    upload.issue = await reviewUpload(upload.digest, request.changes, signal, session.id)
    return
  }
  let parent = request.parent
  try {
    if (!parent) {
      signal.throwIfAborted()
      const raw = await requestLocalCad(upload.digest, signal, session.id, 'match-flange')
      signal.throwIfAborted()
      if (!current()) return
      if (raw === 'null') {
        upload.issue = await reviewUpload(upload.digest, request.changes, signal, session.id)
        return
      }
      const match = result.safeParse(parseJson(raw))
      if (match.success) parent = flangeParent(match.data.jobId, match.data.flange.recipe)
    }
  } catch {
    upload.issue = '未完成原图匹配，请核对当前会话的原图后重试。'
    return
  }
  const issue = parent ? sizeIssue(parent, request.changes) : '无法唯一匹配当前会话中的法兰版本，请在原会话选择已保存的原图或核对 DWG。'
  if (!issue) return parent
  upload.issue = issue
  delete request.parent
}

export function drawingReminder(request: DrawingRequest, text: string) {
  const matched = request.route === 'flange-revision' && (request.upload || request.reviewMatched) && request.parent
  if (matched && matched.additionalGroups?.length && !request.changes.target && !request.changes.fullSection &&
      request.changes.flatness === undefined && request.changes.position === undefined) {
    text += '请直接回复组序号（如“第二组”）或附加组 ID：' + matched.additionalGroups.map(group => group.id).join('、') + '。'
  }
  return createUserMessage({
    source: { kind: 'cad-draft-route', form: 'instructions', ...matched && { matched } },
    content: [{ type: 'text', text: '<system-reminder>\n' + text + '\n</system-reminder>' }],
  })
}
