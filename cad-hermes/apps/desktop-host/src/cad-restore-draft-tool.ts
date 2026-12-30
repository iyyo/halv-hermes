import type { Context } from '@deepseek-ai/cordis'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { FileAttachmentRef, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { requestLocalCad } from './cad-local-request.ts'
import type {} from '@deepseek-ai/dsh-sandbox-policy'

export const cadRestoreDraftToolName = 'halv_prepare_cad_restore'

const formatByMediaType = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/webp': 'webp', 'image/gif': 'gif' } as const
type Source = { format: 'pdf'; ref: FileAttachmentRef } | {
  format: typeof formatByMediaType[keyof typeof formatByMediaType]
  ref: ImageAttachmentRef
}

const draftInput = z.strictObject({
  pages: z.array(z.int().positive()).min(1).max(4),
  units: z.enum(['mm', 'cm', 'in', 'unknown']),
  entities: z.array(z.unknown()).max(2000),
  dimensions: z.array(z.unknown()).max(2000),
})
const pdfPageMetadata = z.object({
  sourceAttachmentId: z.string(),
  pages: z.array(z.object({ page: z.int().positive(), width: z.int().positive(), height: z.int().positive(), image: z.object({
    attachmentId: z.string(), mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
    bytes: z.int().positive(), width: z.int().positive(), height: z.int().positive(),
  }).optional() })),
})
const nestedPdfRead = z.object({ type: z.literal('tool/ptc-dispatch'), data: z.object({
  name: z.literal('halv_read_cad_pdf'), isError: z.literal(false), meta: pdfPageMetadata,
}) })

/** Select a unique drawing attachment owned by the current conversation. */
export function selectRestoreDraftSource(events: readonly SessionEvent[], name?: string, digest?: string): Source {
  if (digest && !/^[a-f0-9]{8}$/iu.test(digest)) throw new ToolArgsError(['附件摘要须为八位十六进制字符。'])
  const candidates = new Map<string, Source>()
  for (const event of events) {
    if (event.type === 'turn/start' && !name && !digest) candidates.clear()
    if (event.type !== 'user/message' && event.type !== 'agent/inbox/spliced') continue
    const messages = event.type === 'user/message' ? [event.data] : event.data.inserted
    for (const message of messages) {
      if (message.source.kind !== 'user') continue
      for (const block of message.content) {
        let source: Source
        if (block.type === 'file' && /\.pdf$/iu.test(block.attachment.name)) source = { format: 'pdf', ref: block.attachment }
        else if (block.type === 'image') source = { format: formatByMediaType[block.attachment.mediaType], ref: block.attachment }
        else continue
        const { ref } = source
        if (name && name !== ref.name) continue
        if (digest && !ref.attachmentId.startsWith(`sha256:${digest.toLowerCase()}`)) continue
        candidates.set(ref.attachmentId, source)
      }
    }
  }
  const source = candidates.values().next().value
  if (candidates.size !== 1 || !source) throw new ToolArgsError(['请指定当前会话中唯一一份 PDF 或图片。同名附件可用八位摘要区分。'])
  return source
}

/** Read page sizes from successful PDF render results, bound to the original attachment. */
export function restoreDraftPages(events: readonly SessionEvent[], source: Source) {
  if (source.format !== 'pdf') {
    return [{ page: 1, width: source.ref.width, height: source.ref.height, image: source.ref }]
  }
  const pages = new Map<number, z.infer<typeof pdfPageMetadata>['pages'][number]>()
  const reads = new Set<string>()
  for (const event of events) {
    if (event.type === 'tool/call' && event.data.name === 'halv_read_cad_pdf') reads.add(event.data.callId)
    let content: unknown
    if (event.type === 'tool/result' && !event.data.error && reads.has(event.data.message.toolCallId)) content = event.data.meta
    // The optional PTC plugin adds event kinds beyond the core SessionEvent union.
    const eventType: string = event.type
    if (eventType === 'tool/ptc-dispatch') content = nestedPdfRead.safeParse(event).data?.data.meta
    if (content === undefined) continue
    const metadata = pdfPageMetadata.safeParse(content)
    if (!metadata.success || metadata.data.sourceAttachmentId !== source.ref.attachmentId) continue
    for (const page of metadata.data.pages) pages.set(page.page, page)
  }
  return [...pages.values()].sort((left, right) => left.page - right.page)
}

/** Persist unconfirmed recognition with attachment metadata supplied by the conversation. */
export function registerCadRestoreDraftTool(ctx: Context): void {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: cadRestoreDraftToolName,
    description: '保存扫描 PDF 或图片的待确认识别稿，记录实体、尺寸、置信度和原图位置。不生成 DWG。先不填 input 查看原图页编号和实际像素尺寸。PDF 先在会话用 halv_read_cad_pdf 渲染目标页。',
    environment: 'bound',
    parameters: {
      name: { type: 'string', description: '多份或历史附件填写原文件名。' },
      digest: { type: 'string', description: '同名附件填写八位摘要。' },
      input: { type: 'string', description: [
        '提交符合 {pages:[1],units:"mm"|"cm"|"in"|"unknown",entities:[],dimensions:[]} 的 JSON 字符串。按原图像素坐标，左上为原点，向右和向下递增。pageId 是页号字符串，例如 "1"。',
        '每个实体填写 id,pageId,geometry,sourceRegion:{pageId,bounds:[left,top,right,bottom]},confidence(0到1)，layer 可选。geometry 为 {type:"line",start,end}、{type:"polyline",points,closed}、{type:"circle",center,radius}、{type:"arc",center,radius,startAngle,endAngle} 或 {type:"text",insert,value,height,rotation}。点用 [x,y]，角度用度。直线的位置框也须有宽高。',
        '逐页检查标题栏和视图比例。NTS、NOT TO SCALE、不按比例等标记须原样作为 text 图元保留页号及位置。非比例图只录原图明确标注的尺寸，禁止按像素推算实物尺寸。',
        '每个尺寸填 id,pageId,kind("linear"|"diameter"|"radius"),value,unit("mm"|"cm"|"in"|"unknown"),source:"printed-dimension",sourceRegion,confidence。只提交能定位原图的候选；未核实项留待用户确认。',
        '可测尺寸补 measurement:{start:[x,y],end:[x,y],angle?:度}，两点为源图被标注几何的测量端点，不能使用文字框的两角代替。线性尺寸有标注方向时填写 angle，原图向右为0、向下为90。不填 angle 时使用两点直线长度。缺测量两点的尺寸只能保存待复核。',
        '曲线可用 geometry:{type:"spline",points:[[x,y],...]}，至少三个点。形位公差沿现有技能语义，geometry:{type:"feature_control_frame",insert:[x,y],height,cells:[{symbol:"symmetry",width},{value:"0.1",width},{datum:"A",width}]}，insert 为原图左上。',
        '无基准平面度用 flatness 符号格与原公差值格。位置度用 position，按原图依次保留基准格。',
        '每个实体和尺寸可选填 featureAssociation:{view:"front"|"end"|"top"|"side"|"section"|"detail"|"assembly"|"unknown",featureGroup,annotationTarget,projectionSource,evidenceType:"geometry"|"printed-dimension"|"leader"|"projection"|"table"|"user-confirmed",ambiguity,needsConfirmation}。复杂机械图必须把连接端、孔组、尺寸标注和投影视图关联起来。证据不足或存在多个候选时必须填写 ambiguity 并将 needsConfirmation 设为 true，禁止猜测关键尺寸归属。只有用户在审阅面板确认后才可设为 false。',
        'Q944F 类法兰至少分别关联连接端、孔组、8-Ø18 孔数孔径标注、Ø160 分度圆标注、端视/主视和剖视来源。annotationTarget 指向被标注的图元或孔组，projectionSource 指向投影来源视图。',
      ].join('\n') },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute({ name, digest, input }, { agent, signal }) {
      if (!agent) throw new ToolContextUnavailableError('请在图纸所在会话中操作。')
      const { session } = agent
      const events = await session.readEvents()
      const source = selectRestoreDraftSource(events, name, digest)
      const pages = restoreDraftPages(events, source)
      if (!pages.length) throw new ToolArgsError(['请先用 halv_read_cad_pdf 读取这一附件的目标页面。'])
      if (input === undefined) {
        return `${source.ref.name ?? '会话图片'}\n${pages.map(page => `第 ${page.page} 页：${page.width} × ${page.height} 像素`).join('\n')}`
      }
      const policy = agent.ctx.get('sandboxPolicy')?.resolve({ session })
      if (!policy || policy.mode === 'read-only') throw new ToolContextUnavailableError('当前会话不可保存识别稿。')
      if (Buffer.byteLength(input) > 2 * 1024 * 1024) throw new ToolArgsError(['识别稿 JSON 超过 2 MiB。'])
      let value: unknown
      try { value = JSON.parse(input) } catch { throw new ToolArgsError(['识别稿必须是合法的 JSON。']) }
      const parsed = draftInput.safeParse(value)
      if (!parsed.success) throw new ToolArgsError(['识别稿须包含有效的页码、单位、实体与尺寸数组。'])
      if (!parsed.data.entities.length && !parsed.data.dimensions.length) throw new ToolArgsError(['识别稿至少需要一条可定位的图元或尺寸记录。'])
      const { ref, format } = source
      const selected = parsed.data.pages.map((number) => {
        const page = pages.find(page => page.page === number)
        if (!page) throw new ToolArgsError([`请先读取此附件的第 ${number} 页。`])
        return { id: String(number), sourceAttachmentId: ref.attachmentId, pageNumber: number,
          kind: format === 'pdf' ? 'raster-pdf' : 'image', coordinateSpace: 'image-pixels', width: page.width, height: page.height }
      })
      let sourceEventSeq = 0
      for (const event of events) {
        if (event.type !== 'user/message' && event.type !== 'agent/inbox/spliced') continue
        const messages = event.type === 'user/message' ? [event.data] : event.data.inserted
        if (messages.some(message => message.source.kind === 'user' && message.content.some(block =>
          (block.type === 'file' || block.type === 'image') && block.attachment.attachmentId === ref.attachmentId))) sourceEventSeq = event.seq
      }
      if (!sourceEventSeq) throw new ToolArgsError(['识别源必须是当前会话中用户上传的图纸。'])
      const pageImages = []
      const attachments = ctx.get('attachments')
      for (const page of selected) {
        const rendered = pages.find(item => item.page === page.pageNumber)
        if (!attachments || !rendered?.image) continue
        const image = await attachments.readImage(rendered.image as ImageAttachmentRef, signal)
        pageImages.push({ pageId: page.id, ...image.ref, data: Buffer.from(image.data).toString('base64') })
      }
      const payload = JSON.stringify({ sourceEventSeq, pageImages, recognition: {
        schemaVersion: 1, units: parsed.data.units, pages: selected,
        sourceFiles: [{ attachmentId: ref.attachmentId, sha256: ref.attachmentId.slice('sha256:'.length),
          name: ref.name ?? `图纸.${format}`, bytes: ref.bytes, format }],
        entities: parsed.data.entities, dimensions: parsed.data.dimensions,
      } })
      if (Buffer.byteLength(payload) > 32 * 1024 * 1024) throw new ToolArgsError(['图纸页图超过本机审阅传输限制，请分批识别页面。'])
      return requestLocalCad(payload, signal, session.id, 'restore-draft')
    },
  })), 'HALV CAD restore draft')
}
