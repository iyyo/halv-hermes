import { spawn } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import { z } from 'zod'
import type { DesktopHostChannel } from './host-process.ts'
import { cadLocalScript } from './cad-local-script.ts'
import { inspectLocalDwg } from './cad-local-inspect.ts'
import { analyzeMaiyulaoDrawing } from './maiyulao-cad.ts'
import { logCadRequest } from './cad-request-log.ts'
import { deliverLocalDrawing } from './cad-local-delivery.ts'
import { assertDrawingWithinSheet, inferSheetBounds } from './cad-sheet-bounds.ts'

const coordinate = z.number().finite().min(-1e6).max(1e6)
const point = z.tuple([coordinate, coordinate])
const radius = z.number().positive().max(1e6)
const base = { id: z.string().max(128).optional(), layer: z.string().regex(/^[\p{L}\p{N}_ -]{1,64}$/u).optional(), source: z.unknown().optional() }
const entity = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('line'), start: point, end: point }),
  z.object({ ...base, type: z.literal('circle'), center: point, radius }),
  z.object({ ...base, type: z.literal('arc'), center: point, radius, start_angle: coordinate, end_angle: coordinate }),
  z.object({ ...base, type: z.literal('polyline'), points: z.array(point).min(2).max(2000), closed: z.boolean().default(false) }),
  z.object({ ...base, type: z.literal('spline'), points: z.array(point).min(3).max(2000) }),
  z.object({ ...base, type: z.literal('text'), insert: point, text: z.string().min(1).max(2000), height: radius, rotation: coordinate.optional() }),
  z.object({ ...base, type: z.literal('linear_dimension'), start: point, end: point, base: point, angle: coordinate.default(0), expected: z.number().finite().optional() }),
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

/** Validate Main's process boundary before starting AutoCAD or creating a document. */
export function parseLocalDrawing(input: unknown) {
  if (typeof input !== 'string' || Buffer.byteLength(input) > 2 * 1024 * 1024) throw new Error('CAD 图元清单须为小于 2 MiB 的 JSON')
  const drawing = localDrawing.parse(JSON.parse(input))
  const bounds = drawing.sheet?.bounds ?? inferSheetBounds(drawing.entities)
  if (!bounds) return drawing
  assertDrawingWithinSheet(drawing.entities, bounds)
  return { ...drawing, sheet: { bounds } }
}

/** Draw and save a visible AutoCAD document when COM automation is available. */
async function drawInLocalCad(drawing: ReturnType<typeof parseLocalDrawing>, requestId: string, dwgPath: string, pdfPath: string,
  progress: (message: string) => void): Promise<boolean | 'rejected'> {
  if (process.platform !== 'win32') return false
  const systemRoot = process.env.SystemRoot
  if (!systemRoot || !win32.isAbsolute(systemRoot)) throw new Error('Windows 系统目录不可用')
  const started = performance.now()
  logCadRequest('cad_local_started', { requestId })
  return new Promise((resolve, reject) => {
    const child = spawn(win32.join(systemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', Buffer.from(cadLocalScript, 'utf16le').toString('base64')],
      { windowsHide: true, stdio: 'pipe' })
    let output = ''
    let settled = false
    const finish = (error?: Error, available: boolean | 'rejected' = true) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const event = error ? 'cad_local_failed' : available === true ? 'cad_local_completed' : 'cad_local_fallback'
      logCadRequest(event, {
        requestId, durationMs: Math.round(performance.now() - started), ...(error ? { errorType: error.name } : {}),
      })
      if (error) reject(error)
      else resolve(available)
    }
    const timer = setTimeout(() => {
      child.kill()
      finish(new Error('本机 CAD 绘图超时，结果尚未确认。请检查 CAD 中的新文档，避免重复绘制。'))
    }, 150_000)
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk
      if (output.length > 64 * 1024) { child.kill(); finish(new Error('CAD 返回内容超过限制，请检查 CAD 文档')) }
    })
    let pending = ''
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      const lines = (pending + chunk).split(/\r?\n/u)
      pending = (lines.pop() ?? '').slice(-256)
      for (const line of lines) {
        if (line === 'connected') progress('AutoCAD 已启动，正在创建图纸')
        const match = /^draw:(\d+)$/u.exec(line)
        if (match) progress(`AutoCAD 已绘制 ${match[1]} / ${drawing.entities.length} 个图元`)
      }
    })
    child.once('error', finish)
    child.stdin.on('error', error => { child.kill(); finish(error) })
    child.once('close', code => {
      try {
        const result = JSON.parse(output)
        if (code === 1 && result.retryExhausted === true) { finish(undefined, 'rejected'); return }
        if (code === 0 && result.unavailable === true) { finish(undefined, false); return }
        if (code !== 0 || result.error) throw new Error(`CAD 绘图失败 ${JSON.stringify(result)}。请检查已创建文档后再重试。`)
        if (result.entityCount !== drawing.entities.length || result.visible !== true || typeof result.document !== 'string') {
          throw new Error('CAD 绘图结果校验失败，请检查 CAD 新文档')
        }
        finish()
      } catch (error) { finish(error instanceof Error ? error : new Error('CAD 返回结果无效')) }
    })
    child.stdin.end(JSON.stringify({ drawing, dwgPath, pdfPath }))
  })
}

/** Reuse one channel across Host children to serialize document activation. */
export function createLocalCadChannel(root: string, script: string,
  onProgress: (sessionId: string, requestId: string, message: string, completed?: boolean) => void,
  onComplete: (sessionId: string, requestId: string, files: { dwgPath: string; pdfPath: string; live: boolean }) => void,
  chooseDwg?: (includeDxf?: boolean) => Promise<string | undefined>,
  parametricModeling?: (input: unknown) => Promise<string>): DesktopHostChannel {
  let busy = false
  return {
    attach(child, host) {
      return message => {
        if (typeof message !== 'object' || message === null || !('type' in message) || message.type !== 'halv-cad-local') return false
        if (!('requestId' in message) || typeof message.requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(message.requestId)) return true
        const requestId = message.requestId
        const sessionId = 'sessionId' in message && typeof message.sessionId === 'string' ? message.sessionId : ''
        const progress = (text: string) => {
          onProgress(sessionId, requestId, text)
        }
        const reply = (result: { value: string } | { error: string }) => {
          if (child.connected) child.send({ type: 'halv-cad-local', requestId, ...result }, error => { if (error) host.fail(error) })
        }
        if (host.stopping() || busy) { reply({ error: 'CAD 正在处理绘图或桌面正在退出，请稍后重试。' }); return true }
        busy = true
        if ('operation' in message && message.operation === 'parametric-modeling') {
          void Promise.resolve().then(() => {
            if (!parametricModeling) throw new Error('三维建模不可用。')
            return parametricModeling('input' in message ? message.input : undefined)
          }).then(value => reply({ value }), (error: unknown) => {
            reply({ error: error instanceof Error ? error.message : String(error) })
          }).finally(() => { busy = false })
          return true
        }
        if ('operation' in message && (message.operation === 'maiyulao-inspect' || message.operation === 'maiyulao-stats')) {
          const operation = message.operation === 'maiyulao-stats' ? 'stats' : 'inspect'
          void Promise.resolve().then(async () => {
            const path = await chooseDwg?.(true)
            return path ? analyzeMaiyulaoDrawing(path, operation) : '未选择图纸。'
          }).then(value => reply({ value }), (error: unknown) => {
            reply({ error: error instanceof Error ? error.message : String(error) })
          }).finally(() => { busy = false })
          return true
        }
        if ('operation' in message && (message.operation === 'inspect' || message.operation === 'rebuild')) {
          const operation = message.operation
          void Promise.resolve().then(async () => {
            const path = await chooseDwg?.()
            if (!path) return '未选择图纸。'
            if (operation === 'inspect') return inspectLocalDwg(path)
            const folder = await mkdtemp(join(root, 'HALV-CAD-'))
            const output = join(folder, 'reconstructed.dwg')
            const result = await inspectLocalDwg(path, output)
            return ['已在本机 AutoCAD 整图另存并重开对照。', 'DWG: ' + output, result].join('\n')
          }).then(value => reply({ value }), (error: unknown) => {
            reply({ error: error instanceof Error ? error.message : String(error) })
          }).finally(() => { busy = false })
          return true
        }
        void Promise.resolve().then(() => {
          const input = 'input' in message ? message.input : undefined
          const drawing = parseLocalDrawing(input)
          return deliverLocalDrawing({ root, script, input: JSON.stringify(drawing), name: localDrawingName(drawing), progress,
            draw: (dwgPath, pdfPath) => drawInLocalCad(drawing, requestId, dwgPath, pdfPath, progress) })
        }).then(result => {
          onComplete(sessionId, requestId, result)
          onProgress(sessionId, requestId, 'DWG 和 PDF 已生成', true)
          const status = result.live ? '已在 AutoCAD 中绘制' : '已使用独立转换器出图'
          reply({ value: `${status}\nDWG: ${result.dwgPath}\nPDF: ${result.pdfPath}` })
        }, error => {
          const detail = error instanceof Error ? error.message : String(error)
          logCadRequest('cad_local_delivery_failed', { requestId, errorType: error instanceof Error ? error.name : 'unknown' })
          progress(detail)
          reply({ error: detail })
        })
          .finally(() => { busy = false })
        return true
      }
    },
  }
}
