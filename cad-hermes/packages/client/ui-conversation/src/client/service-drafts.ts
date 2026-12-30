import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { PendingSubmissionRetirement } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-file-upload/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ImageMediaType } from '@deepseek-ai/dsh-attachment'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ObservableSnapshot, SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {
  ComposerAttachment, ComposerFileAttachment, ComposerImageAttachment, DraftFileUpload,
} from './contract/slots.ts'
import type { DraftAttachmentId } from './contract/input.ts'

/** Create one browser-only image draft descriptor; only its id enters input state. */
function browserDraftAttachment(file: File): ComposerImageAttachment {
  return {
    kind: 'image',
    id: randomUUID() as DraftAttachmentId,
    previewUrl: URL.createObjectURL(file),
    file,
  }
}

/**
 * Fill the draft's intrinsic dimensions once the browser parses the image
 * header (a metadata read off the preview URL, not a full decode). Failures
 * and non-browser runtimes leave them absent — consumers size those images
 * from CSS constraints instead. The descriptors stay registry-owned; submit
 * reads the dimensions into an immutable echo snapshot, so this late write
 * does not require a store notification.
 */
function probeDimensions(attachment: ComposerImageAttachment): void {
  if (typeof Image !== 'function') return
  const probe = new Image()
  probe.onload = () => {
    attachment.width = probe.naturalWidth
    attachment.height = probe.naturalHeight
  }
  probe.src = attachment.previewUrl
}

/** Unsupported browser-declared image type, localized by the UI boundary. */
export class UnsupportedImageMediaTypeError extends Error {
  /** Browser-declared MIME value, possibly empty. */
  readonly mediaType: string

  /** @param mediaType - Browser-declared MIME value, possibly empty. */
  constructor(mediaType: string) {
    super(`unsupported image media type: ${mediaType || '(empty)'}`)
    this.name = 'UnsupportedImageMediaTypeError'
    this.mediaType = mediaType
  }
}

/** Upload concurrency while the Host sends no limit; the value the Client used before the field moved to the Host. */
const ABSENT_UPLOAD_LIMIT = 2

/** Browser draft registry and upload lifecycle shared by all scopes of the conversation service. */
export abstract class ConversationDraftService extends Service {
  /** Live upload state per draft that uploads when added: every file draft and every uploaded image draft. */
  readonly fileUploads: SnapshotStore<Record<string, DraftFileUpload>> = createSnapshotStore<Record<string, DraftFileUpload>>({})
  private readonly draftAttachments = new Map<DraftAttachmentId, {
    sessionId: SessionId
    readonly attachment: ComposerAttachment
  }>()
  private readonly fileUploadOperations = new Map<DraftAttachmentId, {
    readonly controller: AbortController
    readonly done: Promise<void>
  }>()
  private readonly pendingFileUploads = new Set<Promise<void>>()
  private readonly fileUploadQueue: Array<{
    readonly run: () => Promise<void>
    readonly settle: () => void
  }> = []
  private activeFileUploads = 0
  private readonly maxConcurrentFileUploads: ObservableSnapshot<number | undefined>

  protected constructor(ctx: Context, config: { maxConcurrentFileUploads: ObservableSnapshot<number | undefined> }) {
    super(ctx, 'conversation')
    this.maxConcurrentFileUploads = config.maxConcurrentFileUploads
    ctx.effect(() => config.maxConcurrentFileUploads.subscribe(() => { this.pumpFileUploads() }), 'conversation: upload concurrency')
    ctx.effect(() => async () => {
      const operations = [...this.fileUploadOperations.values()]
      for (const operation of operations) operation.controller.abort()
      await Promise.allSettled([...this.pendingFileUploads])
      this.fileUploadOperations.clear()
      this.fileUploadQueue.length = 0
      for (const { attachment } of this.draftAttachments.values()) {
        if (attachment.kind === 'image') revokePreview(attachment.previewUrl)
      }
      this.draftAttachments.clear()
      this.fileUploads.set({})
    }, 'conversation draft attachments')
  }

  /**
   * Create runtime-only draft attachments. Files whose browser MIME is an
   * accepted image type become image drafts with an object URL preview; every
   * other file becomes a file draft. A file draft's background upload starts
   * immediately, and so does an image draft's when `uploadImages` is set; the
   * upload remains owned by this service across Session navigation until
   * completion or explicit removal. An image draft without an upload sends its
   * bytes with the prompt.
   * @param sessionId - target Agent-scope identity.
   * @param files - browser files to register.
   * @param uploadImages - whether the Session accepts image uploads; a subagent continuation does not.
   * @returns ordered draft descriptors.
   */
  createDrafts(sessionId: SessionId, files: readonly File[], uploadImages: boolean): readonly ComposerAttachment[] {
    return files.map((file) => {
      if (isImageMediaType(file.type)) {
        const attachment = browserDraftAttachment(file)
        this.draftAttachments.set(attachment.id, { sessionId, attachment })
        probeDimensions(attachment)
        if (uploadImages) this.beginFileUpload(sessionId, attachment)
        return attachment
      }
      const attachment: ComposerFileAttachment = {
        kind: 'file',
        id: randomUUID() as DraftAttachmentId,
        file,
      }
      this.draftAttachments.set(attachment.id, { sessionId, attachment })
      this.beginFileUpload(sessionId, attachment)
      return attachment
    })
  }

  /**
   * Restart one failed file or image upload.
   * @param sessionId - target Agent-scope identity.
   * @param id - draft attachment id whose upload previously failed.
   */
  retryFileUpload(sessionId: SessionId, id: DraftAttachmentId): void {
    const draft = this.draftAttachments.get(id)
    if (draft?.sessionId !== sessionId) return
    if (this.fileUploads.getSnapshot()[id]?.status !== 'error') return
    this.beginFileUpload(draft.sessionId, draft.attachment)
  }

  /**
   * Stage carried file and image drafts again for a new Session.
   * @param sessionId - target Agent-scope identity after a Workspace switch.
   * @param ids - carried draft attachment ids.
   * @param uploadImages - whether the target Session stages image uploads; an image draft otherwise sends inline.
   */
  rebindDraftFiles(sessionId: SessionId, ids: readonly DraftAttachmentId[], uploadImages: boolean): void {
    for (const id of ids) {
      const draft = this.draftAttachments.get(id)
      if (draft === undefined) continue
      // Transfer ownership before aborting or publishing any replacement upload.
      draft.sessionId = sessionId
      const { attachment } = draft
      if (attachment.kind === 'image' && !uploadImages) this.dropUpload(id)
      else this.beginFileUpload(sessionId, attachment)
    }
  }

  private beginFileUpload(sessionId: SessionId, attachment: ComposerAttachment): void {
    this.fileUploadOperations.get(attachment.id)?.controller.abort()
    const controller = new AbortController()
    this.fileUploads.update((draft) => {
      draft[attachment.id] = { status: 'uploading', loaded: 0 }
    })
    let settle!: () => void
    const done = new Promise<void>((resolve) => { settle = resolve })
    this.fileUploadOperations.set(attachment.id, { controller, done })
    this.pendingFileUploads.add(done)
    void done.then(() => { this.pendingFileUploads.delete(done) })
    const name = attachment.file.name === '' ? undefined : attachment.file.name
    const onProgress = (progress: { readonly loaded: number; readonly total?: number }): void => {
      if (this.fileUploadOperations.get(attachment.id)?.controller !== controller) return
      this.fileUploads.update((draft) => {
        if (!(attachment.id in draft)) return
        draft[attachment.id] = {
          status: 'uploading',
          loaded: progress.loaded,
          ...(progress.total === undefined ? {} : { total: progress.total }),
        }
      })
    }
    const run = async (): Promise<void> => {
      try {
        if (controller.signal.aborted
          || this.fileUploadOperations.get(attachment.id)?.controller !== controller) return
        const result = attachment.kind === 'image'
          ? await this.ctx.fileUpload.uploadImage(
            sessionId, attachment.file, imageMediaType(attachment.file.type), name, controller.signal, onProgress,
          )
          : await this.ctx.fileUpload.upload(sessionId, attachment.file, name, controller.signal, onProgress)
        if (this.fileUploadOperations.get(attachment.id)?.controller !== controller) return
        this.fileUploads.update((draft) => {
          if (!(attachment.id in draft)) return
          if (result.ok) {
            draft[attachment.id] = 'file' in result.value
              ? { status: 'ready', receiptId: result.value.receiptId, file: result.value.file }
              : { status: 'ready', receiptId: result.value.receiptId }
            return
          }
          const { error } = result
          // A Host refusal keeps its reason: retrying the same bytes cannot succeed.
          draft[attachment.id] = error.code === 'session/attachment-invalid' || error.code === 'subagent/attachment-invalid'
            ? { status: 'error', message: error.message, reason: error.details.reason }
            : { status: 'error', message: error.message }
        })
      } catch (error) {
        if (this.fileUploadOperations.get(attachment.id)?.controller !== controller) return
        this.fileUploads.update((draft) => {
          if (!(attachment.id in draft)) return
          draft[attachment.id] = {
            status: 'error',
            message: error instanceof Error ? error.message : String(error),
          }
        })
      } finally {
        if (this.fileUploadOperations.get(attachment.id)?.controller === controller) {
          this.fileUploadOperations.delete(attachment.id)
        }
      }
    }
    this.fileUploadQueue.push({ run, settle })
    this.pumpFileUploads()
  }

  /** Start queued upload Workers until the configured concurrency is occupied. */
  private pumpFileUploads(): void {
    while (this.activeFileUploads < (this.maxConcurrentFileUploads.getSnapshot() ?? ABSENT_UPLOAD_LIMIT)) {
      const task = this.fileUploadQueue.shift()
      if (task === undefined) return
      this.activeFileUploads += 1
      void task.run().finally(() => {
        this.activeFileUploads -= 1
        task.settle()
        this.pumpFileUploads()
      })
    }
  }

  /**
   * Resolve ordered input-state ids to runtime-owned draft attachments.
   * @param ids - draft attachment ids.
   * @returns descriptors that remain live, in requested order.
   */
  resolveDraftAttachments(ids: readonly DraftAttachmentId[]): readonly ComposerAttachment[] {
    const attachments: ComposerAttachment[] = []
    for (const id of ids) {
      const attachment = this.draftAttachments.get(id)?.attachment
      if (attachment !== undefined) attachments.push(attachment)
    }
    return attachments
  }

  /**
   * Release one browser-owned draft attachment, aborting its active upload.
   * @param id - draft attachment id.
   */
  releaseDraftAttachment(id: DraftAttachmentId): void {
    const attachment = this.draftAttachments.get(id)?.attachment
    if (attachment === undefined) return
    this.draftAttachments.delete(id)
    if (attachment.kind === 'image') revokePreview(attachment.previewUrl)
    // The stored Host object stays durable; only the draft's upload state ends.
    this.dropUpload(id)
  }

  /** Abort one draft's active upload and drop its upload state. */
  private dropUpload(id: DraftAttachmentId): void {
    const operation = this.fileUploadOperations.get(id)
    this.fileUploadOperations.delete(id)
    operation?.controller.abort()
    this.forgetUpload(id)
  }

  /** Drop one draft's upload state. */
  private forgetUpload(id: DraftAttachmentId): void {
    const uploads = this.fileUploads.getSnapshot()
    if (!(id in uploads)) return
    this.fileUploads.set(Object.fromEntries(Object.entries(uploads).filter(([key]) => key !== id)))
  }

  /**
   * Release a set of browser-owned draft attachments.
   * @param attachments - descriptors to release.
   */
  releaseDraftAttachments(attachments: readonly ComposerAttachment[]): void {
    for (const attachment of attachments) this.releaseDraftAttachment(attachment.id)
  }

  /**
   * Settle one submission's draft attachments when its echo is observed: each
   * file is released, and each image leaves the registry, handing its preview
   * URL to the durable image cache (seeded under the admitted reference so the
   * transcript node renders immediately while the cache reads canonical
   * bytes) or revoking it when the cache already holds that reference.
   */
  protected settleSubmittedAttachments(
    sessionId: SessionId,
    attachments: readonly ComposerAttachment[],
    retirement: Extract<PendingSubmissionRetirement, { readonly reason: 'observed' }>,
  ): void {
    const uiConversation = this.ctx.get('uiConversation')
    let observedIndex = 0
    for (const attachment of attachments) {
      const live = this.draftAttachments.get(attachment.id)
      const ref = retirement.attachments[observedIndex++]
      if (live === undefined) continue
      if (attachment.kind === 'file') {
        this.releaseDraftAttachment(attachment.id)
        continue
      }
      this.draftAttachments.delete(attachment.id)
      this.forgetUpload(attachment.id)
      if (ref !== undefined && 'mediaType' in ref
        && uiConversation?.seedImageUrl(sessionId, ref, attachment.previewUrl) === true) continue
      revokePreview(attachment.previewUrl)
    }
  }
}

export function imageMediaType(value: string): ImageMediaType {
  switch (value) {
    case 'image/png':
    case 'image/jpeg':
    case 'image/webp':
    case 'image/gif':
      return value
    default:
      throw new UnsupportedImageMediaTypeError(value)
  }
}

/** Raster image MIME types accepted by draft image intake. */
export const IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const

/**
 * Whether a browser-declared MIME selects the image draft path (all other files upload verbatim).
 * @param value - the browser's declared MIME type.
 * @returns whether the file is an accepted raster image.
 */
export function isImageMediaType(value: string): boolean {
  return (IMAGE_MEDIA_TYPES as readonly string[]).includes(value)
}

function revokePreview(url: string): void {
  if (url.startsWith('blob:')) URL.revokeObjectURL(url)
}
