import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { FileAttachmentRef, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { OfficeSourceKey } from '@deepseek-ai/dsh-office-kit/types'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'

/** Render an uploaded PDF directly from the current session's attachment store. */
export function registerCadAttachment(ctx: Context): () => void {
  return ctx.tools.register(defineTool({
    name: 'halv_read_cad_pdf',
    description: '读取会话 PDF 页面，仅用于用户询问图纸内容、尺寸或矢量还原工具提示不支持该 PDF 时识读。用户要求按 PDF 还原并交付 CAD/DWG 时优先调用 halv_restore_cad_pdf。当前轮只有一份 PDF 时 name 和 digest 均可省略，多份 PDF 按用户指定文件名选择，同名文件再用八位附件摘要区分。',
    environment: 'bound',
    parameters: {
      name: { type: 'string', description: '多份 PDF 时填写用户指定的文件名。' },
      digest: { type: 'string', description: '同名 PDF 时填写附件的八位 SHA-256 摘要。' },
      page: { type: 'integer', description: 'One-based PDF page. Defaults to 1.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        label: { type: 'string', required: true },
        image: { type: 'object', required: true, additionalProperties: false, properties: {
          attachmentId: { type: 'string', required: true },
          mediaType: { type: 'string', required: true },
          bytes: { type: 'integer', required: true },
          width: { type: 'integer', required: true },
          height: { type: 'integer', required: true },
        } },
      } },
      render: (_args, value) => [
        { type: 'text', text: value.label },
        { type: 'image', attachment: value.image as ImageAttachmentRef },
      ],
    },
    async execute({ name, digest, page = 1 }, { agent, signal }) {
      const attachments = ctx.get('attachments')
      const kit = ctx.get('officeKit')
      if (!agent || !attachments || !kit) throw new ToolContextUnavailableError('桌面端 PDF 读取服务不可用。')
      if ((name && !/\.pdf$/iu.test(name)) || (digest && !/^[a-f0-9]{8}$/iu.test(digest)) || page < 1) {
        throw new ToolArgsError(['请提供有效的 PDF 文件名、8 位摘要和页码。'])
      }
      const session = agent.session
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
        extension: 'pdf', pages: [page], dpi: 180,
        maxImages: 1, maxDimension: limits.maxImageDimension,
        maxPixels: limits.maxImagePixels, maxBytes: Math.min(limits.maxImageBytes, limits.maxMessageImageBytes),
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
      const png = result.images[0]?.png
      if (!png) throw new ToolContextUnavailableError('未返回请求的 PDF 页面。')
      const [image] = await attachments.saveImages([{ name: `page-${page}.png`, data: png, mediaType: 'image/png' }])
      if (!image) throw new ToolContextUnavailableError('PDF 页图未保存。')
      const { attachmentId, mediaType, bytes, width, height } = image
      return { label: `${ref.name} 第 ${page} 页，共 ${result.pageCount} 页。按图纸标注读取尺寸。`,
        image: { attachmentId, mediaType, bytes, width, height } }
    },
  }))
}
