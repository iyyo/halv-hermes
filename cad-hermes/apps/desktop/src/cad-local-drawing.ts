import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { DesktopHostChannel } from './host-process.ts'
import { inspectLocalDwg } from './cad-local-inspect.ts'
import { runMaiyulao, type CadPicker } from './maiyulao-cad.ts'
import { logCadRequest } from './cad-request-log.ts'
import { deliverLocalDrawing, LocalDrawingDeliveryError, type DrawingArchive, type LocalDrawingFiles } from './cad-local-delivery.ts'
import { assertDrawingWithinSheet, inferSheetBounds } from './cad-sheet-bounds.ts'
import { validateCadRestoreResult } from './cad-restore-result.ts'
import { drawingPath, type DrawingRoot } from './cad-output-folder.ts'

const coordinate = z.number().min(-1e6).max(1e6)
const point = z.tuple([coordinate, coordinate])
const radius = z.number().positive().max(1e6)
const base = {
  id: z.string().max(128).optional(), layer: z.string().regex(/^[\p{L}\p{N}_ -]{1,64}$/u).optional(), source: z.unknown().optional(),
}
const entity = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('line'), start: point, end: point }),
  z.object({ ...base, type: z.literal('circle'), center: point, radius }),
  z.object({ ...base, type: z.literal('arc'), center: point, radius, start_angle: coordinate, end_angle: coordinate }),
  z.object({ ...base, type: z.literal('polyline'), points: z.array(point).min(2).max(2000), closed: z.boolean().default(false) }),
  z.object({ ...base, type: z.literal('spline'), points: z.array(point).min(3).max(2000) }),
  z.object({ ...base, type: z.literal('text'), insert: point, text: z.string().min(1).max(2000), height: radius, rotation: coordinate.optional() }),
  z.object({ ...base, type: z.literal('linear_dimension'), start: point, end: point, base: point, angle: coordinate.default(0),
    expected: z.number().positive().optional() }),
  z.object({ ...base, type: z.literal('feature_control_frame'), insert: point, height: radius,
    cells: z.tuple([
      z.object({ symbol: z.enum(['straightness', 'flatness', 'circularity', 'cylindricity', 'profile_line', 'profile_surface', 'parallelism', 'perpendicularity', 'angularity', 'position', 'concentricity', 'symmetry', 'circular_runout', 'total_runout']), width: radius }),
      z.object({ value: z.string().min(1).max(32), width: radius }),
      z.object({ datum: z.string().min(1).max(8), width: radius }),
    ]).rest(z.object({ datum: z.string().min(1).max(8), width: radius })).superRefine((cells, context) => {
      if (cells.length > 5) context.addIssue({ code: 'too_big', maximum: 5, origin: 'array', inclusive: true, message: 'A feature control frame supports up to three datum cells' })
    }) }),
])
const sheet = z.object({ bounds: z.tuple([coordinate, coordinate, coordinate, coordinate]) })
  .superRefine(({ bounds }, context) => {
    if (bounds[0] >= bounds[2] || bounds[1] >= bounds[3]) {
      context.addIssue({ code: 'custom', message: '图框范围必须由左下角和右上角按顺序给出' })
    }
  })
const localDrawing = z.object({ version: z.literal(1), units: z.literal('mm'),
  title: z.string().trim().min(1).max(160).optional(), sheet: sheet.optional(),
  entities: z.array(entity).min(1).max(2000) })

const genericLayerNames = new Set(['0', 'OUTLINE', 'HOLES', 'DIMENSIONS', 'CENTER', 'CENTERLINE'])

/** Builds a Windows-safe drawing name from the manifest title or its visible content. */
export function localDrawingName(drawing: ReturnType<typeof parseLocalDrawing>): string {
  const usefulLabel = (value: string | undefined) => value && !/^(?:drawing|cad\s*drawing|untitled|图纸|cad图纸|未命名图纸?)$/iu.test(value.trim())
    ? value : undefined
  const label = usefulLabel(drawing.title)
    ?? usefulLabel(drawing.entities.find(item => item.type === 'text')?.text)
    ?? drawing.entities.find(item => item.layer && !genericLayerNames.has(item.layer.toUpperCase()))?.layer
  const circles = drawing.entities.filter(item => item.type === 'circle').length
  const arcs = drawing.entities.some(item => item.type === 'arc')
  const candidate = label ?? (circles > 0 ? `圆形零件-${circles}圆` : arcs ? '弧形结构图' : '平面结构图')
  const safe = Array.from(candidate.normalize('NFKC').replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_')
    .replace(/\s+/gu, '_').replace(/[. ]+$/gu, '').replace(/^\.+/u, '').trim()).slice(0, 80).join('')
  if (!safe || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(safe)) return `_${safe || 'CAD图纸'}`
  return safe
}

/** Validate Main's process boundary before creating a drawing. */
export function parseLocalDrawing(input: unknown) {
  if (typeof input !== 'string' || Buffer.byteLength(input) > 2 * 1024 * 1024) throw new Error('CAD 图元清单须为小于 2 MiB 的 JSON')
  const drawing = localDrawing.parse(JSON.parse(input))
  for (const item of drawing.entities) {
    if (item.type !== 'linear_dimension' || item.expected === undefined) continue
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
  if (!bounds) return drawing
  assertDrawingWithinSheet(drawing.entities, bounds)
  return { ...drawing, sheet: { bounds } }
}

export interface LocalCadChannel extends DesktopHostChannel {
  draw(input: string, sessionId: string, requestId: string, summary?: string): Promise<LocalDrawingFiles>
}

/** Reuse one channel across Host children and desktop review actions to serialize CAD writes. */
export function createLocalCadChannel(root: DrawingRoot, script: string,
  onProgress: (sessionId: string, requestId: string, message: string) => void,
  onComplete: (sessionId: string, requestId: string, files: LocalDrawingFiles, summary: string) => void | Promise<void>,
  chooseDwg?: (includeDxf?: boolean) => Promise<string | undefined>,
  parametricModeling?: (input: unknown) => Promise<string>,
  onRestoreComplete?: (sessionId: string, requestId: string, files: { dwgPath: string; pdfPath: string; live: false },
    summary: string) => void | Promise<void>,
  onRestoreDraft?: (sessionId: string, requestId: string, input: unknown) => Promise<string>,
  archive?: (sessionId: string, requestId: string) => DrawingArchive,
  pickCadFiles?: CadPicker): LocalCadChannel {
  let busy = false
  let registerPreview: ((path: string) => void) | undefined
  const draw: LocalCadChannel['draw'] = async (input, sessionId, requestId, summary) => {
    if (busy) throw new LocalDrawingDeliveryError('CAD 正在处理绘图，请稍后重试。', false)
    busy = true
    const progress = (text: string) => { onProgress(sessionId, requestId, text) }
    try {
      const drawing = parseLocalDrawing(input)
      const files = await deliverLocalDrawing({
        root: await drawingPath(root), script, input: JSON.stringify(drawing), name: localDrawingName(drawing), progress,
        archive: archive?.(sessionId, requestId),
      })
      // Review-confirmed drawings originate in Main and never pass through the Host tool response.
      if (files.pdfPath) registerPreview?.(files.pdfPath)
      const verified = summary ?? 'DWG 已生成并回读校验。'
      await onComplete(sessionId, requestId, files, files.pdfPath ? verified : verified + ' PDF 导出失败，已保留 DWG。')
      return files
    } catch (error) {
      logCadRequest('cad_local_delivery_failed', { requestId, errorType: error instanceof Error ? error.name : 'unknown' })
      progress(error instanceof Error ? error.message : String(error))
      throw error
    } finally { busy = false }
  }
  return {
    draw,
    attach(child, host) {
      let maiyulao: { id: string; controller: AbortController } | undefined
      registerPreview = (path) => {
        if (host.stopping() || !child.connected) return
        child.send({ type: 'halv-cad-preview-file', path }, (error) => {
          if (error) console.error('cad_preview_registration_failed', error.name)
        })
      }
      return (message) => {
        if (typeof message !== 'object' || message === null || !('type' in message)) return false
        if (message.type === 'halv-maiyulao-cancel') {
          if (maiyulao && 'requestId' in message && message.requestId === maiyulao.id) maiyulao.controller.abort()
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
        if ('operation' in message && message.operation === 'output-roots') {
          success(JSON.stringify(typeof root === 'string' ? [root] : root.roots))
          return true
        }
        if ('operation' in message && message.operation === 'output-root') {
          void drawingPath(root).then(success, (error: unknown) => {
            reply({ error: error instanceof Error ? error.message : '读取图纸保存位置失败。' })
          })
          return true
        }
        if (host.stopping() || busy) { reply({ error: 'CAD 正在处理绘图或桌面正在退出，请稍后重试。' }); return true }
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
        if ('operation' in message && message.operation === 'maiyulao') {
          busy = true
          const input = 'input' in message ? message.input : undefined
          maiyulao = { id: requestId, controller: new AbortController() }
          void runMaiyulao(input, root, pickCadFiles, () => host.stopping() || !child.connected, maiyulao.controller.signal)
            .then(success, (error: unknown) => {
              reply({ error: error instanceof Error ? error.message : String(error) })
            }).finally(() => {
              maiyulao = undefined
              busy = false
            })
          return true
        }
        if ('operation' in message && (message.operation === 'inspect' || message.operation === 'rebuild')) {
          busy = true
          const operation = message.operation
          void Promise.resolve().then(async () => {
            const path = await chooseDwg?.()
            if (!path) return '未选择图纸。'
            if (operation === 'inspect') return inspectLocalDwg(path)
            const folder = await mkdtemp(join(await drawingPath(root), 'HALV-CAD-'))
            const output = join(folder, 'reconstructed.dwg')
            const result = await inspectLocalDwg(path, output)
            return ['已在本机 AutoCAD 整图另存并重开对照。', 'DWG: ' + output, result].join('\n')
          }).then(success, (error: unknown) => {
            reply({ error: error instanceof Error ? error.message : String(error) })
          }).finally(() => { busy = false })
          return true
        }
        if (!('input' in message) || typeof message.input !== 'string') { reply({ error: 'CAD 图元清单无效。' }); return true }
        void draw(message.input, sessionId, requestId).then((result) => {
          const preview = result.pdfPath ? 'PDF: ' + result.pdfPath : 'PDF 导出失败，已保留 DWG。'
          reply({ value: `已回读校验图元坐标、图层和标注\nDWG: ${result.dwgPath}\n${preview}` })
        }).catch((error: unknown) => {
          const detail = error instanceof Error ? error.message : String(error)
          reply({ error: detail })
        })
        return true
      }
    },
  }
}
