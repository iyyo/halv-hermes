/** Replay committed drawing deliveries and the latest user attachment in the same session snapshot. */
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { Parent } from './cad-draft-parameters.ts'
import { cadDraftToolName } from './cad-draft-tool.ts'
import { cadVectorRestoreToolName } from './cad-vector-restore.ts'

export type ReviewSource = { digest: string; turn: number }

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

/**
 * @param events Session events after the fork boundary.
 * @param part Requested drawing type.
 * @param deliveredPart Resolve a successful tool result against its saved ancestors.
 * @returns Chat delivery and the source of a possible desktop rebuild.
 */
export function drawingHistory(events: readonly SessionEvent[], part: '法兰' | '阀杆',
  deliveredPart: (text: string, args: string, part: '法兰' | '阀杆', versions: Map<string, Parent>) => Parent | undefined) {
  const calls = new Map<string, SessionEvent<'tool/call'>['data']>()
  const versionsById = new Map<string, Parent>()
  let delivery: Parent | undefined
  let turn: number | undefined
  let source: ReviewSource | undefined
  for (const event of events) {
    if (event.type === 'turn/start') turn = event.data.turn
    if (event.type === 'user/message' && event.data.source.kind === 'user'
      && event.data.content.some(block => block.type === 'file' || block.type === 'image')) {
      const digest = part === '法兰' ? drawingUpload(event.data.content)?.digest : undefined
      source = digest && turn !== undefined ? { digest, turn } : undefined
      delivery = undefined
      calls.clear()
      versionsById.clear()
    }
    // 附件清空了旧索引。匹配结果仅为后续成功交付补齐父版，不能自行成为最近交付。
    if (event.type === 'user/message' && event.data.source.kind === 'cad-draft-route' && event.data.source.matched) {
      const parent = event.data.source.matched
      versionsById.set(parent.id, parent)
    }
    if (event.type === 'tool/call') calls.set(event.data.callId, event.data)
    if (event.type !== 'tool/result') continue
    const { message } = event.data
    const call = calls.get(message.toolCallId)
    calls.delete(message.toolCallId)
    if (!call || message.isError || call.turn !== event.data.turn || call.step !== event.data.step) continue
    if (call.name === cadVectorRestoreToolName) {
      delivery = undefined
      versionsById.clear()
    }
    if (call.name !== cadDraftToolName) continue
    const block = message.content.find(item => item.type === 'text')
    delivery = deliveredPart(block?.text ?? '', call.arguments, part, versionsById)
  }
  return { delivery, source }
}
