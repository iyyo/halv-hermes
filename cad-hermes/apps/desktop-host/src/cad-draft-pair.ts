import type { UserMessage } from '@deepseek-ai/dsh-llm'

export type PairReview = {
  route: 'pair-review'
  pair?: { digest: string; pdfDigest: string }
  balloons?: true
  message: string
}

export function attachmentDigest(id: string) {
  return /^sha256:([a-fA-F0-9]{64})$/u.exec(id)?.[1]?.toLowerCase()
}

/** Keep invalid CAD uploads on the guarded route, but bind only one original attachment. */
export function drawingUpload(content: UserMessage['content']): { format: 'dwg' | 'dxf'; digest: string | undefined } | undefined {
  const attachments = content.filter(block => block.type !== 'text')
  for (const file of attachments) {
    if (file.type !== 'file' || !('attachment' in file)) continue
    const format = /\.(dwg|dxf)$/iu.exec(file.attachment.name)?.[1]?.toLowerCase()
    if (format !== 'dwg' && format !== 'dxf') continue
    const digest = attachments.length === 1 ? attachmentDigest(file.attachment.attachmentId) : undefined
    return { format, digest }
  }
}

const compare = /^(?:请|麻烦)?(?:帮我|给我)?(?:只读|仅|只)?(?:核对|对比|比较|检查|比对|核查)(?:一下)?/u
const balloonCommand = /^(?:请|麻烦)?(?:帮我|给我)?(?:给这(?:两|2)(?:份|张)图纸)?(?:生成气泡图|标泡)[。！!]*$/u
const drawings = /^(?:这|所附|上传的?|附件中?的?)?(?:两|2)?(?:份|张|个)?(?:图纸|图|文件|附件|(?:DWG|DXF)(?:和|与|及|、|\+)PDF|PDF(?:和|与|及|、|\+)(?:DWG|DXF))/iu
const fields = /^(?:图号|版次|版本|尺寸|图签)(?:(?:、|，|,|及|和|与)(?:图号|版次|版本|尺寸|图签))*(?:是否一致|有无差异)?$/u

function isComparison(text: string) {
  const command = text.replace(/[。！!？?]+$/u, '')
  if (!compare.test(command)) return false
  const subject = command.replace(compare, '')
  if (fields.test(subject)) return true
  if (!drawings.test(subject)) return false
  const rest = subject.replace(drawings, '')
  return !rest || fields.test(rest.replace(/^的/u, ''))
}

/** Only the claimed message may supply both original files. */
export function pairedReview(content: UserMessage['content']): PairReview | undefined {
  const attachments = content.filter(block => block.type !== 'text')
  if (attachments.length < 2) return
  const pdf = attachments.find(block => block.type === 'file' && 'attachment' in block && /\.pdf$/iu.test(block.attachment.name))
  if (!pdf || !('attachment' in pdf)) return
  const drawing = drawingUpload(attachments.filter(block => block !== pdf))
  if (!drawing) return
  const text = content.filter(block => block.type === 'text').map(block => block.text).join('，').replace(/\s+/gu, '')
  const balloons = balloonCommand.test(text)
  if (!balloons && !isComparison(text)) return
  const { digest } = drawing
  const pdfDigest = attachmentDigest(pdf.attachment.attachmentId)
  if (attachments.length !== 2 || !digest || !pdfDigest || digest === pdfDigest) {
    return { route: 'pair-review', message: '请重新上传一份 DWG 或 DXF 和一份不同的 PDF，仅作只读核对。' }
  }
  const request: PairReview = {
    route: 'pair-review', pair: { digest, pdfDigest }, message: '仅作只读审阅，禁止出图或套用最近版本。',
  }
  if (balloons) request.balloons = true
  return request
}

export const balloonGuide = '请引导用户打开“原图审阅”，点“生成气泡图”核对原图尺寸和测点。标泡仅供核对。'

/** 仅在主进程确认有原图读数时提示审阅面板的标泡入口。 */
export function pairedReminder(data: { panel: string; incomplete: boolean }, counts: string, connection: string, balloons: boolean) {
  const entry = data.panel === 'dimensions' ? '尺寸冲突确认' : '原图审阅'
  let guide = '请引导用户打开“' + entry + '”对照两份图纸的图签，核对图号、版次和尺寸。'
  if (data.panel === 'none' && !connection) guide = '证据不足，请核对两份原图。'
  if (balloons && data.panel === 'balloons') guide = balloonGuide
  return '仅作只读审阅，禁止生成图纸、套用最近版本或声称核对完成。' + counts + guide +
    (data.incomplete ? '图纸读取不完整。' : '') + (balloons ? '禁止声称标泡完成。' : connection)
}
