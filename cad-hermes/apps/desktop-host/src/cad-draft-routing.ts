/** Scope direct CAD requests to the claimed turn and one successful delivery. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-user-questions/types'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { drawingReminder, revisionParent, uploadDialogue } from './cad-draft-upload.ts'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { cadDraftToolName } from './cad-draft-tool.ts'
import { sectionError, thicknessSummary } from './cad-draft-section-question.ts'
import { batchSummary } from './cad-draft-stem-batch.ts'
import { chamferMarker } from './cad-draft-stem-chamfer.ts'
import { flangeEndView, flangeReply, flangeText, revisedFlange } from './cad-draft-flange.ts'
import { hasGroup } from './cad-draft-groups.ts'
import { mentionsCountersink } from './cad-draft-countersink.ts'
import { blindMarker } from './cad-draft-blind-hole.ts'
import { taperMarker } from './cad-draft-taper-pin.ts'
import { prepareStem, stemAnswer, stemEditRequest, type StemQuestion } from './cad-draft-stem.ts'
import { centerReply, locatedFeatureAnswer } from './cad-draft-stem-reply.ts'
import { awaitingSlotTotal, featureMarker } from './cad-draft-stem-features.ts'
import { roughnessMarker } from './cad-draft-stem-roughness.ts'
import { ruleRequested } from './cad-draft-stem-rule.ts'
import {
  choosesEndView, flangeSection, needsSectionAnswer, questionReplySource, sectionAnswer,
  sectionQuestionId, sectionReply, type FlangeSection,
} from './cad-draft-section.ts'
import {
  drawingInstructions, drawingViolation, missingDrawingContext, parseJson, pendingSectionEdit, type DrawingRequest,
} from './cad-draft-parameters.ts'

const createDrawing = /^(?:请|麻烦)?(?:帮我|给我|为我)?(?:新绘|绘制|绘|画出|画一下|画|出一张|生成)(?:一个|一张|一份|个|张)?/u
const otherTask = /三维|立体|模型|建模|3d|step|stl|脚本|代码|程序|教程|如何|怎么|为什么|能否|[?？]|渲染|视频|动画|电路|流程图|示意图标|卖鱼佬|样例|批量|多张|分别(?:画|绘|生成)|和一个|再画/iu
const reference = /原图|还原|附件|图片|截图|上传|文件中|参考图|识别|识读|改图|修改|重画|重新|上次|之前|上面|根据|按照|比对|原有|扫描|pdf转|从pdf|[.](pdf|dwg)/iu
const otherFormat = /[\/]|dxf|zip|maiyulao|python|svg|png|jpg/iu
const centerPair = /(B\d+(?:\.\d+)?)\/(?=\d)/giu
const mechanical = /球阀|蝶阀|止回阀|闸阀|截止阀|阀体|法兰|轴承|齿轮|垫片|螺栓|螺母|连接板|底板|支架|管件|弯头|矩形|圆孔|圆盘|轴套|零件图|机械图|工程图|平面图|剖视图|二维图|cad图|dwg/iu

const stemPart = /阀杆|阶梯轴|台阶轴/u
const complexStem = /槽|螺纹|螺距|丝扣|攻丝|(?<![Mm])M\d+|孔|键|方头|铣方|□|扁|锥|倒角|圆角|退刀|滚花|花齿|齿轮|剖视|详图|局部|装配|多视|三视|球阀|法兰|粗糙度|跳动|±/u
const stemEdit = /^(?:请|麻烦)?(?:给我|帮我)?再?(?:把|将|给|在|修改|调整|更改|改|这根|这张|上一个|上一版|原来的|阶梯阀杆|阀杆|阶梯轴|台阶轴)/u

function drawingRequest(request: string): DrawingRequest | undefined {
  const text = (request.includes('法兰') && createDrawing.test(request.trim()) ? flangeText(request) : request.replace(/\s+/gu, ''))
    .replace(/(端视图?)\/(?=(?:A[-—]A)?(?:全|半)?剖)/iu, '$1及')
    .replace(/(DN\d*)\/(?=Class)/iu, '$1，')
    .replace(/再画(?=(?:一[个张])?(?:全剖|半剖|剖视))/u, '并画')
  const stem = stemPart.test(text)
  const control = !stem && /平面度|位置度/u.test(text)
  const specialGroup = !stem && text.includes('法兰') && (control || blindMarker.test(text) || taperMarker.test(text) || hasGroup(text))
  if (!stem && text.length > 240 && !mentionsCountersink(text) && !specialGroup && !control) return
  const formatText = text.replace(/规格[^，,、；;。]*/gu, clause => clause.replace(/([A-Z])\/(?=[A-Z])/giu, '$1'))
  let formatCheck = text.includes('中心孔') ? formatText.replace(centerPair, '$1') : formatText
  if (control) formatCheck = formatCheck.replace(/(?<=[面正A-Z])\/(?=基体|[背反A-Z])/giu, '')
  if (otherTask.test(text) || otherFormat.test(formatCheck)) return
  const editingStem = !control && stemEditRequest(text) && !reference.test(text.replaceAll('修改', ''))
  if (editingStem && (/中心孔|基准/u.test(text) || chamferMarker.test(text))) return { route: 'stem-revision', text: request }
  const changes = revisedFlange(text, request)
  if (changes) return { route: 'flange-revision', changes }
  if (specialGroup && !reference.test(text) && (createDrawing.test(text) || /端视|分度圆|全剖|外径/u.test(text))) {
    const subject = text.replace(createDrawing, '').replace(/[。！!]+$/u, '')
    return flangeSection(subject, request) ?? flangeSection('法兰端视图，' + subject, request)
  }
  if (!stem && text.includes('分别')) return
  if (editingStem) {
    if (complexStem.test(text) && !featureMarker.test(text) && !roughnessMarker.test(text)) return { route: 'complex-stem' }
    return { route: 'stem-revision', text: request }
  }
  if (stem && stemEdit.test(text) && !reference.test(text.replaceAll('修改', ''))) {
    if (complexStem.test(text) && /加|开|车|改|调整/u.test(text)) return { route: 'complex-stem' }
    if (/修改|更改|改成|改为|改到|改至|调整/u.test(text)) return { route: 'stem-revision', text: request }
  }
  const source = stem ? text.replace(/按照(?=企标|企业标准)/gu, '按') : text
  if (!createDrawing.test(text) || reference.test(source) || /再(?:把|将)?孔数改/u.test(text)) return
  const subject = text.replace(createDrawing, '').replace(/[。！!]+$/u, '')
  const valve = /^(?:二维|2d)?(?:手动)?(?:法兰)?(球阀|截止阀)(?:的)?(?:二维|2d)?(?:结构示意图|示意图|结构图|剖视图|图纸|图)?$/iu.exec(subject)?.[1]
  if (valve) return { route: valve === '截止阀' ? 'globe-valve' : 'ball-valve' }
  if (stem) {
    if (subject.includes('基准') || complexStem.test(subject) || featureMarker.test(subject) || chamferMarker.test(subject) || roughnessMarker.test(subject) || ruleRequested(subject)) {
      return prepareStem(request) ?? { route: 'complex-stem' }
    }
    if (!/阶梯|台阶|段|轴肩/u.test(subject)) return
    const parsed = prepareStem(request)
    return parsed?.route === 'stem' || parsed?.route === 'stem-question' ? parsed : { route: 'stem', text: request }
  }
  if (mechanical.test(subject)) return flangeSection(subject, request) ?? { route: 'manifest', flange: flangeEndView(subject) }
}

/**
 * @param request - One user's plain-text message.
 * @returns The direct drawing route, or undefined to retain the regular workflow.
 */
export function drawingRoute(request: string) {
  return drawingRequest(request)?.route
}

interface DraftTurn {
  request: DrawingRequest
  turn: number
  release: () => void
  finished?: () => void
  pending?: ToolExecution['token']
  lookup?: ReturnType<typeof revisionParent>
  question?: { token: ToolExecution['token']; id: string }
  answered: boolean
}

type Clarification = FlangeSection | StemQuestion
interface DrawingDialogue {
  request: Clarification
  late?: { callId: ToolExecution['callId']; id: string }
}

const askTool = 'ask_user_question'

function awaitingAnswer(request: DrawingRequest): request is Clarification {
  return request.route === 'stem-question' || (request.route === 'flange-section' && needsSectionAnswer(request))
}

function applyAnswer(request: Clarification, answer: string) {
  if (request.route === 'flange-section') return sectionAnswer(request, answer)
  const { work } = request
  const title = work.text.replace(/\s+/gu, '').replace(createDrawing, '').replace(/[。！!]+$/u, '')
  const unnamed = !work.segments.length && /^(?:带|有|含)中心孔的?(?:阶梯阀杆|阀杆|台阶轴|阶梯轴)$/u.test(title)
  const bareCenter = centerReply(request, answer)
  if (unnamed || bareCenter) {
    const prefix = bareCenter ? work.text.slice(0, -'中心孔'.length) : '阶梯阀杆，'
    const detail = answer.trim().replace(/[。！!]+$/u, '')
    const plan = prepareStem(prefix + detail + (detail.includes('中心孔') ? '' : '，中心孔'))
    if (plan?.route === 'stem-question' && plan.work.segments.length) return plan
    if (plan?.route === 'stem' && plan.expected.segments.some(item => item.centerHole)) return plan
  }
  return locatedFeatureAnswer(request, answer) ?? stemAnswer(request, answer)
}

/**
 * The loop captures its tool declarations immediately after inbox claim, before pre-step.
 * @param ctx - Desktop Host with the CAD tool registered.
 */
export function installDrawingRoute(ctx: Context): void {
  const active = new WeakMap<Agent, DraftTurn>()
  const uploads = uploadDialogue()
  ctx.on('user-questions/request', (event, next) => {
    const draft = event.agent && active.get(event.agent)
    const [question] = event.questions
    if (draft && question && event.questions.length === 1 &&
        question.id === draft.question?.id && !question.intent && !question.detail) {
      const { request } = draft
      const detail = request.route === 'flange-section' ? thicknessSummary(request)
        : request.route === 'stem-question' ? batchSummary(request.work) : undefined
      if (detail) event.questions = [{ ...question, detail }]
    }
    return next()
  }, { prepend: true })
  // An unanswered question survives idle. Tool access is always scoped to one turn.
  const dialogues = new WeakMap<Agent, DrawingDialogue>()
  function clear(agent: Agent) {
    const draft = active.get(agent)
    active.delete(agent)
    draft?.finished?.()
    draft?.release()
  }
  function start(agent: Agent, turn: number, request: DrawingRequest, answered = false) {
    if (!ctx.tools.get(cadDraftToolName, agent)) return
    if (request.route === 'flange-section' || request.route === 'stem-question') dialogues.set(agent, { request })
    else dialogues.delete(agent)
    const missingView = request.route === 'pair-review' || (request.route === 'flange-draft' && !request.flange)
    const allow: string[] = []
    if (!awaitingAnswer(request) && !missingView) allow.push(cadDraftToolName)
    if (request.route !== 'pair-review' && !(request.route === 'flange-draft' && request.flange) && ctx.tools.get(askTool, agent)) allow.push(askTool)
    active.set(agent, { turn, request, answered, release: agent.ctx.tools.restrict({ allow }) })
  }
  ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
    if (active.get(agent)?.turn !== turn || message.source.kind === 'user') clear(agent)
    const [block] = message.content
    const prior = dialogues.get(agent)
    if (message.source.kind !== 'user') {
      if (!prior?.late || block?.type !== 'text') return
      const reply = questionReplySource.safeParse(message.source)
      if (!reply.success || reply.data.callId !== prior.late.callId) return
      const answer = sectionReply(parseJson(block.text), prior.late.id, prior.request)
      clear(agent)
      start(agent, turn, applyAnswer(prior.request, answer ?? '') ?? prior.request, true)
      return
    }
    dialogues.delete(agent)
    const upload = uploads.claim(agent, message.content)
    if (upload) start(agent, turn, upload)
    if (upload || message.content.length !== 1 || block?.type !== 'text') return
    const text = block.text.replace(/\s+/gu, '').replace(/(DN\d*)\/(?=Class)/iu, '$1，')
    let request = drawingRequest(block.text)
    if (prior?.request.route === 'flange-section' && needsSectionAnswer(prior.request)
      && request?.route === 'flange-revision' && (request.changes.position !== undefined ||
        (prior.request.flatness && request.changes.flatness !== undefined))) {
      request = sectionAnswer(prior.request, block.text) ?? prior.request
    }
    if (request?.route === 'stem-revision' && prior?.request.route === 'stem-question') {
      if (prior.request.work.batch || prior.request.fields[0]?.startsWith('倒角')) request = stemAnswer(prior.request, block.text) ?? request
      else if (prior.request.index === -2 || centerReply(prior.request, block.text)) {
        request = applyAnswer(prior.request, block.text) ?? prior.request
      } else if (roughnessMarker.test(text)) request = stemAnswer(prior.request, block.text) ?? request
      else request = locatedFeatureAnswer(prior.request, block.text) ?? request
    }
    const replyFormat = prior?.request.route === 'stem-question' && prior.request.work.text.includes('中心孔')
      ? text.replace(centerPair, '$1') : text
    if (!request && prior?.request.route === 'stem-question' && !reference.test(text) && !otherFormat.test(replyFormat)) {
      request = applyAnswer(prior.request, block.text)
      if (!request && !prior.request.work.batch && !awaitingSlotTotal(prior.request.fields) &&
          (roughnessMarker.test(text) || /μm|微米|外圆|螺|孔|钻尖|底|旋|精度|槽|圆心|长|深|径|宽|角|段|端|面|方头|默认|继续|确认|你定|随意|^\d/iu.test(text))) {
        request = prior.request
      }
    }
    if (!request && prior?.request.route === 'flange-section' && !reference.test(text)
      && (!otherFormat.test(text.replace(/(?<=[A-Z])\/(?=[A-Z])/gu, '')) || ((prior.request.taperPin || prior.request.groups?.patterns.some(group => group.taperPin))
        && /规格|[A-Z]+\/[A-Z]+\d/iu.test(text)))) {
      request = sectionAnswer(prior.request, block.text.replace(/(DN\d*)\/(?=Class)/iu, '$1，'))
      const hint = /位置度|平面度|公差|厚|端视|剖视|草稿|沉孔|加工面|工作面|凸台|凸面|突面|凸高|RF|盲法兰|内孔|中心孔|DN|Class|首孔|起始角|单位|外径|分度圆|PCD|孔数|孔径|时针|均布|正面|背面/iu.test(text)
        || (prior.request.position && /基准|轴线|孔组|g\d|[ØΦ⌀∅]|待定|随意|不清楚|^[A-Z/、]+$/iu.test(text))
        || blindMarker.test(text) || (prior.request.blindHole && /深|平底|孔底|通孔/u.test(text))
        || (prior.request.groups && /组|g\d|PCD|深|平底|孔|时针|大径|直径|全角|锥角|°|⌵|⌴|大端|小端|基准|锥度|规格|按图/iu.test(text))
        || (prior.request.revision?.additionalGroups && hasGroup(text))
        || (prior.request.taperPin && /锥销|大端|小端|基准|锥度|规格|通孔|按图/u.test(text))
        || (prior.request.raisedFace && /高度|直径|待定|随意|不清楚/u.test(text))
        || ((prior.request.countersink || prior.request.recessIssue) && /沉头|⌵|角|度|°|径|深|[ØΦ⌀]|待定|随意|不清楚/iu.test(text))
      if (!request && (hint || flangeReply.test(text))) request = prior.request
    }
    if (!request && choosesEndView(text)) request = { route: 'flange-draft', flange: undefined }
    if (request) start(agent, turn, request)
  })
  ctx.on('agent/pre-step', async ({ agent, messages, signal }, next): Promise<PreStepDecision> => {
    const decision = await next()
    const draft = active.get(agent)
    if (!draft || decision.kind === 'reject' || (!draft.answered && !messages.some(m => m.source.kind === 'user'))) return decision
    draft.answered = false
    let { request } = draft
    if (request.route === 'pair-review' || request.route === 'flange-revision' || (request.route === 'stem-revision' && !request.expected)) {
      const lookup = () => revisionParent(agent.session, draft.request, signal, () => active.get(agent) === draft)
      const uploaded = request.route === 'pair-review' || (request.route === 'flange-revision' && request.upload)
      const parent = await (uploaded ? draft.lookup ??= lookup() : lookup())
      if (active.get(agent) !== draft) return decision
      if (parent && request.route !== 'pair-review') request.parent = parent
      uploads.remember(agent, request)
      const resolved = request.route === 'stem-revision' && parent?.stem
        ? prepareStem(request.text, { id: parent.id, stem: parent.stem }) : pendingSectionEdit(request)
      if (resolved) {
        clear(agent)
        start(agent, draft.turn, resolved)
        request = resolved
      } else if (missingDrawingContext(request)) draft.finished ??= agent.ctx.tools.restrict({ deny: [cadDraftToolName] })
    }
    let text = drawingInstructions(request)
    if (!missingDrawingContext(request) && !awaitingAnswer(request)) {
      text += '\n参数齐全时只出图一次，成功后只回复实际文件链接及校验范围。技能关闭时提示启用，避免重复提交。'
    }
    // Preserve the matched attachment in history even when this step starts a thickness question.
    return { ...decision, messages: [...decision.messages, drawingReminder(draft.request, text)] }
  })
  ctx.on('tools/pre-execute', async (exec, next) => {
    const draft = exec.agent && active.get(exec.agent)
    if (!draft) {
      const section = exec.agent && dialogues.get(exec.agent)
      if (section && exec.name === cadDraftToolName) {
        if (section.request.route === 'stem-question') {
          return { kind: 'deny', reason: drawingInstructions(section.request),
            info: { name: 'CadDraftRouteError', code: 'CAD_STEM_FEATURE_REQUIRED' } }
        }
        return { kind: 'deny', reason: '请先在当前会话确认法兰图纸要求。',
          info: { name: 'CadDraftRouteError', code: 'CAD_FLANGE_CONFIRMATION_REQUIRED' } }
      }
      return next()
    }
    if (awaitingAnswer(draft.request)) {
      const request = draft.request
      if (exec.name === askTool && (request.route === 'stem-question' || request.groups || request.flange || request.pendingEnd || request.revision)) {
        const id = sectionQuestionId(exec.arguments, draft.request)
        if (id && !draft.question) {
          draft.question = { token: exec.token, id }
          return next()
        }
      } else if (exec.name !== cadDraftToolName) return next()
      // A fabricated drawing without any confirmed shaft segments is a route mismatch.
      let code = request.route === 'stem-question' && !request.work.segments.length && exec.name === cadDraftToolName
        ? 'CAD_ROUTE_MISMATCH' : 'CAD_STEM_FEATURE_REQUIRED'
      if (request.route === 'flange-section') code = sectionError(request)
      return { kind: 'deny', reason: drawingInstructions(draft.request), info: { name: 'CadDraftRouteError', code } }
    }
    if (exec.name !== cadDraftToolName) return next()
    const question = missingDrawingContext(draft.request)
    if (question) return { kind: 'deny', reason: question, info: { name: 'CadDraftRouteError', code: 'CAD_PARENT_REQUIRED' } }
    if (draft.pending || draft.finished) {
      return { kind: 'deny', reason: '本轮已提交绘图，请勿重复出图。', info: { name: 'CadDraftRouteError', code: 'CAD_DUPLICATE_DRAFT' } }
    }
    const reason = drawingViolation(draft.request, exec.arguments)
    if (reason) return { kind: 'deny', reason, info: { name: 'CadDraftRouteError', code: 'CAD_ROUTE_MISMATCH' } }
    draft.pending = exec.token
    return next()
  })
  ctx.on('tools/result', ({ agent, name, token, callId }, result) => {
    if (!agent) return
    const draft = active.get(agent)
    if (!draft) return
    if (name === askTool && draft.question && draft.question.token === token && awaitingAnswer(draft.request)) {
      const { id } = draft.question
      const value = result.isError ? undefined : result.value
      if (value && typeof value === 'object' && 'pending' in value && value.pending === true && value.callId === callId) {
        dialogues.set(agent, { request: draft.request, late: { callId, id } })
        return
      }
      if (draft.request.route === 'stem-question' && draft.request.work.batch) delete draft.question
      const answer = sectionReply(value, id, draft.request)
      const request = answer && applyAnswer(draft.request, answer)
      if (!request) return
      clear(agent)
      start(agent, draft.turn, request, true)
      return
    }
    if (name !== cadDraftToolName || draft.pending !== token) return
    delete draft.pending
    if (!result.isError && !draft.finished) {
      dialogues.delete(agent)
      draft.finished = agent.ctx.tools.restrict({ allow: [] })
    }
  })
  ctx.on('agent/status', ({ agent, status }) => { if (status === 'idle') clear(agent) })
}
