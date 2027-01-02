/** Replay committed drawing deliveries and the latest user attachment in the same session snapshot. */
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { Parent } from './cad-draft-parameters.ts'
import { drawingUpload, pairedReview } from './cad-draft-pair.ts'
import { cadDraftToolName } from './cad-draft-tool.ts'
import { cadVectorRestoreToolName } from './cad-vector-restore.ts'

export { attachmentDigest, drawingUpload } from './cad-draft-pair.ts'
export type ReviewSource = { digest: string; turn: number; pdfDigest?: string }

function reviewSource(content: UserMessage['content'], turn: number): ReviewSource | undefined {
  const pair = pairedReview(content)?.pair
  if (pair) return { digest: pair.digest, turn, pdfDigest: pair.pdfDigest }
  const digest = drawingUpload(content)?.digest
  if (digest) return { digest, turn }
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
      source = part === '法兰' && turn !== undefined ? reviewSource(event.data.content, turn) : undefined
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
