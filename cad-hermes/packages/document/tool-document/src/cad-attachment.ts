import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { FileAttachmentRef, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { OfficeSourceKey } from '@deepseek-ai/dsh-office-kit/types'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'

/** Render an uploaded PDF directly from the current session's attachment store. */
export function registerCadAttachment(ctx: Context): () => void {
  const imageProperties = {
    attachmentId: { type: 'string', required: true },
    mediaType: { type: 'string', required: true },
    bytes: { type: 'integer', required: true },
    width: { type: 'integer', required: true },
    height: { type: 'integer', required: true },
  } as const
  return ctx.tools.register(defineTool({
    name: 'halv_read_cad_pdf',
    description: '读取会话 PDF 页面并返回可识读的页图。用户要求按 PDF 还原并交付 CAD/DWG 时，先调用 halv_restore_cad_pdf；仅在其不支持该 PDF 时读取对应页。单页使用 page，一次读取多页使用 pages，最多四页。当前轮只有一份 PDF 时 name 和 digest 均可省略，多份 PDF 按用户指定文件名选择，同名文件再用八位附件摘要区分。',
    environment: 'bound',
    parameters: {
      name: { type: 'string', description: '多份 PDF 时填写用户指定的文件名。' },
      digest: { type: 'string', description: '同名 PDF 时填写附件的八位 SHA-256 摘要。' },
      page: { type: 'integer', description: 'One-based PDF page. Defaults to 1.' },
      pages: {
        type: 'array',
        items: { type: 'integer' },
        description: 'One-based page numbers. Use instead of page to read two to four selected pages together.',
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        label: { type: 'string', required: true },
        sourceAttachmentId: { type: 'string', required: true },
        page: { type: 'integer', required: true },
        image: { type: 'object', required: true, additionalProperties: false, properties: {
          ...imageProperties,
        } },
        images: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
          page: { type: 'integer', required: true },
          attachmentId: { type: 'string', required: true },
          mediaType: { type: 'string', required: true },
          bytes: { type: 'integer', required: true },
          width: { type: 'integer', required: true },
          height: { type: 'integer', required: true },
        } } },
      } },
      presentationMeta: (_args, value) => ({
        sourceAttachmentId: value.sourceAttachmentId,
        pages: (value.images ?? [{ ...value.image, page: value.page }]).map(({ page, width, height, ...image }) => ({ page, width, height,
          image: { ...image, width, height } })),
      }),
      render: (_args, value) => [
        { type: 'text', text: `${value.label}\n${(value.images ?? [{ ...value.image, page: value.page }])
          .map(image => `第 ${image.page} 页页图：${image.width} × ${image.height} 像素`).join('；')}` },
        ...('images' in value && Array.isArray(value.images)
          ? value.images.map(image => ({ type: 'image' as const, attachment: {
            ...image,
            attachmentId: image.attachmentId as ImageAttachmentRef['attachmentId'],
            mediaType: image.mediaType as ImageAttachmentRef['mediaType'],
          } }))
          : [{ type: 'image' as const, attachment: {
            ...value.image,
            attachmentId: value.image.attachmentId as ImageAttachmentRef['attachmentId'],
            mediaType: value.image.mediaType as ImageAttachmentRef['mediaType'],
          } }]),
      ],
    },
    async execute({ name, digest, page, pages }, { agent, signal }) {
      const attachments = ctx.get('attachments')
      const kit = ctx.get('officeKit')
      if (!agent || !attachments || !kit) throw new ToolContextUnavailableError('桌面端 PDF 读取服务不可用。')
      const selectedPages = pages ?? [page ?? 1]
      const maxImages = Math.min(4, attachments.imageLimits.maxImagesPerMessage)
      if ((name && !/\.pdf$/iu.test(name)) || (digest && !/^[a-f0-9]{8}$/iu.test(digest)) ||
          (pages !== undefined && (page !== undefined || pages.length < 2 || pages.length > maxImages)) ||
          selectedPages.some(number => !Number.isSafeInteger(number) || number < 1) ||
          new Set(selectedPages).size !== selectedPages.length) {
        throw new ToolArgsError([`请提供有效的 PDF 文件名、8 位摘要和页码。批量读取需提供 2 至 ${maxImages} 个不重复的正整数页码，并且不能同时填写 page。`])
      }
      const session = agent.session
      const header = session.requestHeader()?.config
      const provider = header?.provider ?? agent.options.provider
      const model = header?.model ?? agent.options.model
      const llm = ctx.get('llm')
      if (!llm || !provider || !model) throw new ToolContextUnavailableError('无法确认当前模型的图像识读能力。请先选择支持图片的模型。')
      const info = await llm.resolveModelInfo(provider, model, signal)
      if (!info.inputModalities?.includes('image')) throw new ToolContextUnavailableError('当前模型不支持图片识读，请切换支持图片的模型后读取扫描图纸。')
      const matches = new Map<string, FileAttachmentRef>()
      const current = new Map<string, FileAttachmentRef>()
      for (const event of session.snapshotEvents()) {
        if (event.type === 'turn/start') current.clear()
        if (event.type !== 'user/message' && event.type !== 'agent/inbox/spliced') continue
        const messages = event.type === 'user/message' ? [event.data] : event.data.inserted
        for (const message of messages) {
          for (const block of message.content) {
            if (block.type !== 'file' || !/\.pdf$/iu.test(block.attachment.name)) continue
            const reference = block.attachment
            if (name && reference.name !== name) continue
            if (digest && !reference.attachmentId.startsWith(`sha256:${digest.toLowerCase()}`)) continue
            current.set(reference.attachmentId, reference)
            matches.set(reference.attachmentId, reference)
          }
        }
      }
      const candidates = name || digest ? matches : current
      const ref = candidates.values().next().value
      if (candidates.size !== 1 || !ref) throw new ToolArgsError([name || digest
        ? '文件名和摘要必须唯一匹配当前会话中的 PDF 附件。'
        : '本轮需要且只能有一份 PDF 附件。需要读取历史图纸时，请先指明文件名。'])
      const version = ref.attachmentId
      const limits = attachments.imageLimits
      const result = await kit.renderImages({
        extension: 'pdf', pages: selectedPages, dpi: 180,
        maxImages: selectedPages.length, maxDimension: limits.maxImageDimension,
        maxPixels: limits.maxImagePixels,
        maxBytes: Math.min(limits.maxImageBytes * selectedPages.length, limits.maxMessageImageBytes),
        source: {
          key: brandString<OfficeSourceKey>(JSON.stringify([session.id, version])),
          version, bytes: ref.bytes,
          async read(readSignal, maxBytes) {
            const chunks: Uint8Array[] = []
            let size = 0
            for await (const chunk of attachments.readFileStream(ref, readSignal)) {
              size += chunk.byteLength
              if (size > maxBytes) throw new ToolArgsError(['PDF 超过桌面读取限制。'])
              chunks.push(chunk)
            }
            return { bytes: Buffer.concat(chunks), version }
          },
        },
      }, signal)
      if (result.images.length !== selectedPages.length ||
        result.images.some((image, index) => image.page !== undefined && image.page !== selectedPages[index])) {
        throw new ToolContextUnavailableError('未返回全部请求的 PDF 页面。')
      }
      const images = await attachments.saveImages(result.images.map(rendered => ({
        name: `page-${rendered.page}.png`, data: rendered.png, mediaType: 'image/png' as const,
      })))
      if (images.length !== result.images.length) throw new ToolContextUnavailableError('PDF 页图未全部保存。')
      const refs = images.map((image, index) => {
        const pageNumber = result.images[index]!.page ?? selectedPages[index]!
        return { page: pageNumber, attachmentId: image.attachmentId, mediaType: image.mediaType,
          bytes: image.bytes, width: image.width, height: image.height }
      })
      const { page: firstPage, ...firstImage } = refs[0]!
      const label = refs.length === 1
        ? `${ref.name} 第 ${firstPage} 页，共 ${result.pageCount} 页。按图纸标注读取尺寸。`
        : `${ref.name} 已读取 ${refs.map(image => `第 ${image.page} 页`).join('、')}，共 ${result.pageCount} 页。按图纸标注读取尺寸。`
      const common = { label, image: firstImage, sourceAttachmentId: ref.attachmentId, page: firstPage }
      return refs.length === 1 ? common : { ...common, images: refs }
    },
  }))
}
