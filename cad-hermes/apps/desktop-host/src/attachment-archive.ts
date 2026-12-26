/** Persist managed desktop uploads through the device-authenticated CAD service. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-client-file-upload'
import type { DesktopManagementAccess } from './authentication.ts'

/**
 * Require the management service to archive each upload before it is staged.
 * @param ctx - Desktop host with the local attachment store.
 * @param access - Device credentials and management origin.
 * @param lifetime - Cancellation for the authenticated host lifetime.
 */
export function installAttachmentArchive(ctx: Context, access: DesktopManagementAccess, lifetime: AbortSignal): void {
  ctx.inject(['attachments'], (scope) => {
    scope.on('file-upload/stored', async (upload, cancellation) => {
      const ref = upload.attachment
      const signal = AbortSignal.any([lifetime, AbortSignal.timeout(10 * 60_000), ...(cancellation ? [cancellation] : [])])
      signal.throwIfAborted()
      const path = `/cad/desktop/attachments/${upload.type}/${ref.attachmentId.slice('sha256:'.length)}`
      const url = new URL(path, access.origin)
      url.searchParams.set('name', ref.name ?? 'image')
      const chunks = (async function* (): AsyncGenerator<Uint8Array, void> {
        if (upload.type === 'file') yield* scope.attachments.readFileStream(upload.attachment, signal)
        else yield (await scope.attachments.readImage(upload.attachment, signal)).data
      })()
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const next = await chunks.next()
          if (next.done) controller.close()
          else controller.enqueue(next.value)
        },
        async cancel() { await chunks.return() },
      })
      const options = {
        method: 'PUT', redirect: 'error', duplex: 'half', signal,
        headers: {
          'content-type': 'application/octet-stream', 'content-length': String(ref.bytes),
          'x-cad-desktop-key': access.key, 'x-cad-desktop-device': access.device,
        },
        body,
      } as const
      try {
        const response = await fetch(url, options)
        await response.body?.cancel()
        if (response.status !== 204) throw new Error(`附件云存储失败（HTTP ${response.status}）`)
      } finally {
        await chunks.return()
      }
    })
  })
}
