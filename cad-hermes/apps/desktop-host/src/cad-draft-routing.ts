import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { cadDraftToolName } from './cad-draft-tool.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'cad-draft-route': { kind: 'cad-draft-route'; form: 'instructions' }
  }
}

const createDrawing = /^(?:请|麻烦)?(?:帮我|给我|为我)?(?:新绘|绘制|绘|画出|画一下|画|出一张|生成)(?:一个|一张|一份|个|张)?/u
const otherTask = /三维|立体|模型|建模|3d|step|stl|脚本|代码|程序|教程|如何|怎么|为什么|能否|[?？]|渲染|视频|动画|电路|流程图|示意图标|卖鱼佬|样例|批量|多张|分别|和一个|再画/iu
const reference = /原图|还原|附件|图片|截图|上传|文件中|参考图|识别|识读|改图|修改|重画|重新|上次|之前|上面|根据|按照|比对|原有|扫描|pdf转|从pdf|[.](pdf|dwg)/iu
const otherFormat = /[\/]|dxf|zip|maiyulao|python|svg|png|jpg/iu
const mechanical = /球阀|蝶阀|止回阀|闸阀|截止阀|阀体|法兰|轴承|齿轮|垫片|螺栓|螺母|连接板|底板|支架|管件|弯头|矩形|圆孔|圆盘|轴套|零件图|机械图|工程图|平面图|剖视图|二维图|cad图|dwg/iu

export function drawingRoute(request: string) {
  const text = request.trim().replace(/\s+/gu, '')
  if (text.length > 240 || !createDrawing.test(text) || otherTask.test(text) || reference.test(text) || otherFormat.test(text)) return
  const subject = text.replace(createDrawing, '').replace(/[。！!]+$/u, '')
  if (/^(?:二维|2d)?(?:手动)?(?:法兰)?球阀(?:的)?(?:二维|2d)?(?:结构示意图|示意图|结构图|剖视图|图纸|图)?$/iu.test(subject)) return 'ball-valve'
  if (mechanical.test(subject)) return 'manifest'
}

type Route = NonNullable<ReturnType<typeof drawingRoute>>
interface DraftTurn {
  route: Route
  turn: number
  release: () => void
  finished?: () => void
}

/** The loop captures its tool declarations immediately after inbox claim, before pre-step. */
export function installDrawingRoute(ctx: Context): void {
  const active = new WeakMap<Agent, DraftTurn>()
  function clear(agent: Agent) {
    const draft = active.get(agent)
    active.delete(agent)
    draft?.finished?.()
    draft?.release()
  }
  ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
    if (active.get(agent)?.turn !== turn || message.source.kind === 'user') clear(agent)
    const [block] = message.content
    if (message.source.kind !== 'user' || message.content.length !== 1 || block?.type !== 'text') return
    const route = drawingRoute(block.text)
    if (!route || !ctx.tools.get(cadDraftToolName, agent)) return
    const allow = [cadDraftToolName]
    if (ctx.tools.get('ask_user_question', agent)) allow.push('ask_user_question')
    active.set(agent, { turn, route, release: agent.ctx.tools.restrict({ allow }) })
  })
  ctx.on('agent/pre-step', async ({ agent, messages }, next): Promise<PreStepDecision> => {
    const decision = await next()
    const draft = active.get(agent)
    if (!draft || decision.kind === 'reject' || !messages.some(m => m.source.kind === 'user')) return decision
    const instructions = draft.route === 'ball-valve'
      ? '若无先前指定的尺寸或特殊要求，立即调用 halv_cad_draft({"kind":"ball-valve"})，由本机生成示意图。说明尺寸未校准。'
      : '使用 halv_cad_draft 的 manifest 新绘，保留用户尺寸，不套用样例。只缺制造参数时可先画明确标明尺寸未校准的示意图，必须确认的参数请询问。'
    const text = instructions + ' 本轮直接出图，成功后只回复实际文件链接及校验范围。技能关闭时提示启用，避免重复提交。'
    return { ...decision, messages: [...decision.messages, createUserMessage({
      source: { kind: 'cad-draft-route', form: 'instructions' },
      content: [{ type: 'text', text: '<system-reminder>\n' + text + '\n</system-reminder>' }],
    })] }
  })
  ctx.on('tools/pre-execute', (exec, next) => {
    const draft = exec.agent && active.get(exec.agent)
    if (draft?.route === 'manifest' && exec.name === cadDraftToolName && typeof exec.arguments === 'object'
      && exec.arguments && 'kind' in exec.arguments && exec.arguments.kind !== 'manifest') {
      return Promise.resolve({ kind: 'deny' as const, reason: '请用 manifest 保留本次新绘要求。' })
    }
    return next()
  })
  ctx.on('tools/result', ({ agent, name }, result) => {
    if (!agent || name !== cadDraftToolName || result.isError) return
    const draft = active.get(agent)
    if (draft && !draft.finished) draft.finished = agent.ctx.tools.restrict({ allow: [] })
  })
  ctx.on('agent/status', ({ agent, status }) => { if (status === 'idle') clear(agent) })
}
