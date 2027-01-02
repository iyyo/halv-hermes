import { localDrawingName } from './cad-local-name.ts'
import { createRedraw, type ConfirmedParts, type Draw, type DrawOptions, type RedrawInfo } from './cad-local-redraw.ts'
import { z } from 'zod'
import type { DesktopHostChannel } from './host-process.ts'
import { inspectLocalPrecision, rebuildLocalDwg } from './cad-local-precision.ts'
import type { PrecisionStore } from './cad-precision-store.ts'
import { runMaiyulao, type CadPicker } from './maiyulao-cad.ts'
import { logCadRequest } from './cad-request-log.ts'
import { deliverLocalDrawing, drawingReply, LocalDrawingDeliveryError, type DrawingArchive, type LocalDrawingFiles } from './cad-local-delivery.ts'
import { assertDrawingWithinSheet, inferSheetBounds } from './cad-sheet-bounds.ts'
import { validateCadRestoreResult } from './cad-restore-result.ts'
import { drawingPath, type DrawingRoot } from './cad-output-folder.ts'
import { localCadQuery, type MatchFlange } from './cad-local-queries.ts'
import { runUploadReview, type UploadReview } from './cad-upload-review.ts'
import { drawingMetadata, validateDrawingLinks } from './cad-drawing-metadata.ts'
import { partManifest, resolvePart, type StemVersion } from './cad-part-version.ts'
import { stemInspection } from './cad-stem-manifest.ts'
import { flangeInspection } from './cad-flange-inspection.ts'
import { projectionIndex } from './cad-flange-projections.ts'
import { drawingInputHash, matchesLegacyDrawing } from './cad-drawing-replay.ts'
import { coordinate, drawingEntity } from './cad-drawing-entity.ts'
import { validateAngularDimension } from './cad-angular-dimension.ts'
import { validateRadiusDimensions } from './cad-radius-dimension.ts'
import { validateDiameterDimensions } from './cad-diameter-dimension.ts'
import { validateCallouts } from './cad-callouts.ts'

export type { DrawingEntity } from './cad-drawing-entity.ts'

const sheet = z.object({ bounds: z.tuple([coordinate, coordinate, coordinate, coordinate]) })
  .superRefine(({ bounds }, context) => {
    if (bounds[0] >= bounds[2] || bounds[1] >= bounds[3]) {
      context.addIssue({ code: 'custom', message: '图框范围必须由左下角和右上角按顺序给出' })
    }
  })
const localDrawing = z.object({ ...drawingMetadata, version: z.literal(1), units: z.literal('mm'),
  title: z.string().trim().min(1).max(160).optional(), sheet: sheet.optional(),
  entities: z.array(drawingEntity).min(1).max(2000) })

export { localDrawingName } from './cad-local-name.ts'

/** Validate Main's process boundary before creating a drawing. */
export function parseLocalDrawing(input: unknown) {
  if (typeof input !== 'string' || Buffer.byteLength(input) > 2 * 1024 * 1024) throw new Error('CAD 图元清单须为小于 2 MiB 的 JSON')
  const drawing = localDrawing.parse(JSON.parse(input))
  if (drawing.layers && !Object.keys(drawing.layers).length) delete drawing.layers
  validateDrawingLinks(drawing)
  validateRadiusDimensions(drawing.entities)
  validateDiameterDimensions(drawing.entities)
  for (const item of drawing.entities) {
    if (item.type === 'angular_dimension') validateAngularDimension(item)
    if ((item.type !== 'linear_dimension' && item.type !== 'diameter_dimension') || item.expected === undefined) continue
    const angle = (item.angle % 360) * Math.PI / 180
    const deltaX = item.end[0] - item.start[0]
    const deltaY = item.end[1] - item.start[1]
    const measured = Math.abs(deltaX * Math.cos(angle) + deltaY * Math.sin(angle))
    const tolerance = Math.max(1, item.expected) * 1e-6
    if (Math.abs(measured - item.expected) > tolerance) {
      throw new Error(`尺寸标注值 ${item.expected} mm 与标注方向的投影长度 ${measured.toFixed(3)} mm 不一致`)
    }
  }
  const bounds = drawing.sheet?.bounds ?? inferSheetBounds(drawing.entities)
  validateCallouts(drawing.entities, bounds)
  if (!bounds) return drawing
  assertDrawingWithinSheet(drawing.entities, bounds)
  return { ...drawing, sheet: { bounds } }
}

export interface LocalCadChannel extends DesktopHostChannel {
  registerPreview?(path: string): void
  draw(input: string, sessionId: string, requestId: string, summary?: string, options?: DrawOptions): Promise<LocalDrawingFiles>
}

function reviewOriginConflict(origin: string | undefined, options?: DrawOptions) {
  return origin === options?.reviewOrigin ? undefined : new Error('请核对原图及重建请求。')
}

/** Reuse one channel across Host children and desktop review actions to serialize CAD writes. */
export function createLocalCadChannel(root: DrawingRoot, script: string,
  onProgress: (sessionId: string, requestId: string, message: string, failed?: boolean, retry?: RedrawInfo) => void,
  onComplete: (sessionId: string, requestId: string, files: LocalDrawingFiles, summary: string) => void | Promise<void>,
  chooseDwg?: (includeDxf?: boolean) => Promise<string | undefined>,
  parametricModeling?: (input: unknown) => Promise<string>,
  onRestoreComplete?: (sessionId: string, requestId: string, files: { dwgPath: string; pdfPath: string; live: false },
    summary: string) => void | Promise<void>,
  onRestoreDraft?: (sessionId: string, requestId: string, input: unknown) => Promise<string>,
  archive?: (sessionId: string, requestId: string, stem?: StemVersion) => DrawingArchive,
  pickCadFiles?: CadPicker,
  readResult?: (sessionId: string, jobId: string) => Promise<LocalDrawingFiles | undefined>,
  owner: () => string | undefined = () => undefined,
  store?: PrecisionStore, matchFlange?: MatchFlange, review?: UploadReview, activeSkills?: string,
): LocalCadChannel & { redraw(request: unknown): Promise<{ jobId: string }> } {
  let busy = false
  let registerPreview: ((path: string) => void) | undefined
  const drawOnce: Draw = async (input, sessionId, requestId, summary, options, snapshot) => {
    const identity = owner()
    let confirmed: ConfirmedParts | undefined
    busy = true
    const progress = (text: string) => { onProgress(sessionId, requestId, text) }
    try {
      if (Buffer.byteLength(input) > 2 * 1024 * 1024) throw new Error('绘图请求超过 2 MiB')
      const prior = readResult && sessionId && !summary ? await readResult(sessionId, requestId) : undefined
      if (!snapshot) retries.clear(sessionId)
      if (!prior || snapshot) progress('')
      if (snapshot && prior) throw new Error('该图纸已经生成，请查看原图。')
      const parts = snapshot ?? await resolvePart(JSON.parse(input), sessionId, requestId, readResult, prior)
      const { flange, stem } = parts
      const drawing = parseLocalDrawing(partManifest(parts, input))
      const inputHash = drawingInputHash(drawing, parts)
      if (prior) {
        const conflict = reviewOriginConflict(prior.reviewOrigin, options)
        if (conflict) throw conflict
        if (prior.inputHash !== inputHash && !await matchesLegacyDrawing(prior, requestId, parts, drawing, parseLocalDrawing)) {
          throw new Error('该请求已关联其他图纸，请核对后重新提交。')
        }
        return prior
      }
      const flangeData = flange && flangeInspection(requestId, flange, drawing)
      const positionViews = flange?.recipe.thickness && flangeData
        ? projectionIndex(flange.recipe, flangeData, new Set(drawing.entities.map(entity => entity.id))) : undefined
      const inspection = stem ? {
        ...stemInspection(stem.recipe, stem.drawingId, stem.squareRule), versionId: requestId, parentId: stem.parentId ?? null,
      } : flangeData
      const featureSheet = options?.featureSheet ?? (inspection || drawing.requirements?.length ? JSON.stringify({
        versionId: requestId, ...parts, drawing, review: '待工程复核', inspection, positionViews,
      }, null, 2) : undefined)
      const outputRoot = await drawingPath(root)
      if (identity !== owner()) throw new Error('账号已切换，请重新确认绘图参数。')
      confirmed = parts
      const delivered = await deliverLocalDrawing({
        activeSkills,
        ...(featureSheet && { featureSheet }),
        parts,
        root: outputRoot, script, input: JSON.stringify({ ...drawing, ...parts }), name: localDrawingName(drawing), progress,
        archive: archive?.(sessionId, requestId, stem),
      })
      retries.clear(sessionId)
      const files = { ...delivered, ...parts, inputHash,
        ...(options?.reviewOrigin && { reviewOrigin: options.reviewOrigin }),
        ...(options?.focusGroupId && { focusGroupId: options.focusGroupId }) }
      // Review-confirmed drawings originate in Main and never pass through the Host tool response.
      if (files.pdfPath) registerPreview?.(files.pdfPath)
      const title = drawing.title?.replace(/-待工程复核$/u, '') || '图纸'
      const defaultSummary = inspection ? title + ' · 已回读，待工程复核。' : 'DWG 已生成并回读校验。'
      const verified = (summary ?? defaultSummary) + (files.auditSummary ?? '')
      await onComplete(sessionId, requestId, files, files.pdfPath ? verified : verified + ' PDF 导出失败，已保留 DWG。')
      return files
    } catch (error) {
      logCadRequest('cad_local_delivery_failed', { requestId, errorType: error instanceof Error ? error.name : 'unknown' })
      const readback = error instanceof LocalDrawingDeliveryError && error.readback
      if (!options?.retryFromReview && confirmed && sessionId && !summary && readback && identity === owner()) {
        retries.remember(sessionId, { jobId: requestId, owner: identity, input, parts: confirmed })
        onProgress(sessionId, requestId, 'DWG 转换或回读校验失败，请重新绘制。', true, { canRedraw: true, ...readback })
      } else {
        retries.clear(sessionId)
        const message = options?.retryFromReview ? '绘图失败，请返回原确认面板重试。' : error instanceof Error ? error.message : String(error)
        onProgress(sessionId, requestId, message, true)
      }
      throw error
    } finally { busy = false }
  }
  let pending: {
    sessionId: string
    requestId: string
    input: string
    reviewOrigin: string | undefined
    result: Promise<LocalDrawingFiles>
  } | undefined
  const draw: Draw = (input, sessionId, requestId, summary, options, snapshot) => {
    if (pending && pending.sessionId === sessionId && pending.requestId === requestId && pending.input === input) {
      const conflict = reviewOriginConflict(pending.reviewOrigin, options)
      return conflict ? Promise.reject(conflict) : pending.result
    }
    if (busy) return Promise.reject(new LocalDrawingDeliveryError('CAD 正在处理绘图，请稍后重试。', false))
    const result = drawOnce(input, sessionId, requestId, summary, options, snapshot).finally(() => { pending = undefined })
    pending = { sessionId, requestId, input, reviewOrigin: options?.reviewOrigin, result }
    return result
  }
  const retries = createRedraw(owner, draw)
  return {
    redraw: retries.redraw,
    draw,
    registerPreview(path) { registerPreview?.(path) },
    attach(child, host) {
      let cancellable: { id: string; cancelType: string; controller: AbortController } | undefined
      registerPreview = (path) => {
        if (host.stopping() || !child.connected) return
        child.send({ type: 'halv-cad-preview-file', path }, (error) => {
          if (error) console.error('cad_preview_registration_failed', error.name)
        })
      }
      return (message) => {
        if (typeof message !== 'object' || message === null || !('type' in message)) return false
        if (message.type === 'halv-maiyulao-cancel' || message.type === 'halv-cad-review-cancel') {
          if (cancellable?.cancelType === message.type && 'requestId' in message && message.requestId === cancellable.id) {
            cancellable.controller.abort()
          }
          return true
        }
        if (message.type !== 'halv-cad-local') return false
        if (!('requestId' in message) || typeof message.requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(message.requestId)) return true
        const requestId = message.requestId
        const sessionId = 'sessionId' in message && typeof message.sessionId === 'string' ? message.sessionId : ''
        const reply = (result: { value: string } | { error: string }) => {
          if (child.connected) child.send({ type: 'halv-cad-local', requestId, ...result }, (error) => { if (error) host.fail(error) })
        }
        const success = (value: string) => { reply({ value }) }
        const failure = (error: unknown) => { reply({ error: error instanceof Error ? error.message : String(error) }) }
        if (localCadQuery(message, root, sessionId, owner, matchFlange, reply, review?.parent)) return true
        const replay = pending && pending.requestId === requestId && pending.sessionId === sessionId &&
          'operation' in message && message.operation === 'draw' && 'input' in message && pending.input === message.input
        if (host.stopping() || (busy && !replay)) { reply({ error: 'CAD 正在处理绘图或桌面正在退出，请稍后重试。' }); return true }
        if ('operation' in message && message.operation === 'restore-draft') {
          busy = true
          void Promise.resolve().then(() => {
            if (!onRestoreDraft || !sessionId || !('input' in message) || typeof message.input !== 'string'
                || Buffer.byteLength(message.input) > 32 * 1024 * 1024) throw new Error('CAD 识别稿保存不可用。')
            const input: unknown = JSON.parse(message.input)
            return onRestoreDraft(sessionId, requestId, input)
          }).then(success, (error: unknown) => {
            reply({ error: error instanceof Error ? error.message : 'CAD 识别稿保存失败。' })
          }).finally(() => { busy = false })
          return true
        }
        if ('operation' in message && message.operation === 'restore-result') {
          busy = true
          void Promise.resolve().then(async () => {
            if (!onRestoreComplete || !sessionId || !('input' in message) || typeof message.input !== 'string') {
              throw new Error('CAD 还原结果注册不可用。')
            }
            const input: unknown = JSON.parse(message.input)
            const { dwgPath, pdfPath, summary } = await validateCadRestoreResult(root, input)
            if (host.stopping() || !child.connected) throw new Error('桌面或会话正在退出。')
            await onRestoreComplete(sessionId, requestId, { dwgPath, pdfPath, live: false }, summary)
            return '已登记还原结果'
          }).then(success, (error: unknown) => {
            reply({ error: error instanceof Error ? error.message : String(error) })
          }).finally(() => { busy = false })
          return true
        }
        if ('operation' in message && message.operation === 'parametric-modeling') {
          busy = true
          void Promise.resolve().then(() => {
            if (!parametricModeling) throw new Error('三维建模不可用。')
            return parametricModeling('input' in message ? message.input : undefined)
          }).then(success, (error: unknown) => {
            reply({ error: error instanceof Error ? error.message : String(error) })
          }).finally(() => { busy = false })
          return true
        }
        if ('operation' in message && (message.operation === 'maiyulao' || message.operation === 'review-upload')) {
          busy = true
          const input = 'input' in message ? message.input : undefined
          const reading = message.operation === 'review-upload'
          const cancelType = reading ? 'halv-cad-review-cancel' : 'halv-maiyulao-cancel'
          const controller = new AbortController()
          cancellable = { id: requestId, cancelType, controller }
          const stopped = () => host.stopping() || !child.connected
          const task = reading
            ? runUploadReview(input, sessionId, requestId, script, owner, store, review, controller.signal, stopped)
            : runMaiyulao(input, root, pickCadFiles, stopped, controller.signal)
          void task.then(success, failure).finally(() => {
            cancellable = undefined
            busy = false
          })
          return true
        }
        if ('operation' in message && (message.operation === 'inspect' || message.operation === 'rebuild')) {
          busy = true
          const task = message.operation === 'inspect'
            ? inspectLocalPrecision(script, pickCadFiles, chooseDwg, { store, sessionId, owner: owner() })
            : rebuildLocalDwg(root, chooseDwg)
          void task.then(success, failure).finally(() => { busy = false })
          return true
        }
        if (!('input' in message) || typeof message.input !== 'string') { reply({ error: 'CAD 图元清单无效。' }); return true }
        void draw(message.input, sessionId, requestId).then((result) => {
          reply({ value: drawingReply(result, requestId) })
        }).catch(failure)
        return true
      }
    },
  }
}
