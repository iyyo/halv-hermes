import { basename, isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { FileBlock, ImageBlock } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-store'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-client-file-upload'
import type {} from '@deepseek-ai/dsh-api-workspace-files'
import { cadDraftToolName } from './cad-draft-tool.ts'
import { cadVectorRestoreToolName } from './cad-vector-restore.ts'

interface Output { turn: number; dwgPath: string; pdfPath?: string }
interface Upload {
  turn: number
  id: string
  name: string
  path: string
  imageSource?: 'original' | 'preview'
}
const photoName = /\.(?:png|jpe?g)$/iu

function historyUpload(ctx: Context, turn: number, block: FileBlock | ImageBlock): Upload | undefined {
  const file = block.type === 'file' ? block.attachment : block.attachment.originalFile
  if (file) {
    const photo = photoName.test(file.name)
    if (block.type === 'image' && !photo) return
    const path = ctx.attachments.fileHostPath(file)
    if (!path || !isAbsolute(path) || (photo && basename(path) !== file.name)) return
    return { turn, id: file.attachmentId, name: file.name, path, ...(photo ? { imageSource: 'original' } : {}) }
  }
  // A normalized digest can be shared by distinct uploads. Never infer an original from it.
  if (block.type !== 'image') return
  const ref = block.attachment
  const path = ctx.attachments.imageHostPath(ref)
  if (!path || !isAbsolute(path)) return
  return { turn, id: ref.attachmentId, name: ref.name || '图片', path, imageSource: 'preview' }
}

/** Recover pre-history deliveries from CAD tool results only, never from user or assistant prose. */
export function collectCadHistory(ctx: Context, events: readonly SessionEvent[]) {
  const uploads: Upload[] = []
  const drawings: Output[] = []
  const calls = new Map<string, number>()
  let turn: number | undefined
  for (const event of events) {
    if (event.type === 'turn/start') turn = event.data.turn
    if (turn === undefined) continue
    // Inbox entries can be queued before the next turn starts. Only the committed message owns a turn.
    if (event.type === 'user/message' && event.data.source.kind === 'user') {
      for (const block of event.data.content) {
        if (block.type !== 'file' && block.type !== 'image') continue
        try {
          const upload = historyUpload(ctx, turn, block)
          if (!upload) continue
          ctx.workspaceFiles.hostFiles.register(upload.path)
          uploads.push(upload)
        } catch {
          // A missing attachment must not hide the remaining turns.
          continue
        }
      }
    }
    if (event.type === 'tool/call' && [cadDraftToolName, cadVectorRestoreToolName].includes(event.data.name)) {
      calls.set(event.data.callId, turn)
    }
    if (event.type !== 'tool/result' || event.data.message.isError) continue
    const owner = calls.get(event.data.message.toolCallId)
    if (owner === undefined) continue
    for (const block of event.data.message.content) {
      if (block.type !== 'text') continue
      const dwgPath = /^DWG: (.+\.dwg)$/imu.exec(block.text)?.[1]
      const pdfPath = /^PDF: (.+\.pdf)$/imu.exec(block.text)?.[1]
      if (dwgPath && isAbsolute(dwgPath)) drawings.push({ turn: owner, dwgPath, ...(pdfPath ? { pdfPath } : {}) })
    }
  }
  return { uploads, drawings }
}

/**
 * @param ctx - Desktop Host with local attachment and Session services.
 * @param id - Session selected by Main.
 * @returns Committed uploads and drawing deliveries from the live or stored log.
 */
export async function readCadHistory(ctx: Context, id: SessionId) {
  const live = ctx.sessions.get(id)
  if (live) return collectCadHistory(ctx, await live.readEvents())
  await using reader = await ctx.sessionPersistence.open(id, 'read')
  return collectCadHistory(ctx, (await reader.read()).events)
}

/** Supply only file references over private Main IPC. */
export function installCadHistory(ctx: Context) {
  const disposeOriginals = ctx.on('file-upload/image-original', async ({ data, mediaType, name }) => {
    if (mediaType !== 'image/png' && mediaType !== 'image/jpeg') return
    const suffix = mediaType === 'image/png' ? '.png' : '.jpg'
    const matches = mediaType === 'image/png' ? /\.png$/iu : /\.jpe?g$/iu
    const label = name?.trim() || '图片'
    return ctx.attachments.saveFile({ data, name: matches.test(label) ? label : label + suffix })
  })
  const receive = (message: unknown) => {
    if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'halv-cad-history'
      || !('requestId' in message) || typeof message.requestId !== 'string'
      || !('sessionId' in message) || typeof message.sessionId !== 'string') return
    const reply = (value: unknown) => {
      if (process.connected) process.send?.({ type: 'halv-cad-history', requestId: message.requestId, value }, () => {})
    }
    void readCadHistory(ctx, brandString<SessionId>(message.sessionId)).then(reply, () => { reply(null) })
  }
  process.on('message', receive)
  return () => {
    disposeOriginals()
    process.off('message', receive)
  }
}
