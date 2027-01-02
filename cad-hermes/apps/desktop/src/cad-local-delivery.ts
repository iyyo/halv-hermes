/** Publish verified drawings and previews while keeping conversion files private. */
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, link, lstat, mkdtemp, open, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { FlangeVersion } from './cad-flange-manifest.ts'
import type { StemVersion } from './cad-part-version.ts'
import { differences, type ReadbackDiff } from './cad-readback-diff.ts'
import { readbackEntity, ReadbackMismatch, verifyReadback } from './cad-readback.ts'
import { auditValveDrawing } from './maiyulao-audit.ts'

/** Only expose validated measurements from the private converter directory. */
async function readbackDifferences(folder: string): Promise<ReadbackDiff[] | undefined> {
  const path = join(folder, 'readback-diff.json')
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.size > 32768) return undefined
    return differences.parse(JSON.parse(await readFile(path, 'utf8')))
  } catch {
    return undefined
  }
}

const run = promisify(execFile)
const deliveryStages = { build: '图元构建', convert: 'DWG 转换与回读', render: 'PDF 导出', 'render-existing': 'PDF 补导' }
const sheetDrawing = z.object({
  entities: z.array(readbackEntity).max(2000),
})

/** A failed delivery states whether a live CAD document may still exist. */
export class LocalDrawingDeliveryError extends Error {
  constructor(message: string, readonly mayHaveWritten: boolean, options?: ErrorOptions,
    readonly readback?: { readbackDiff?: ReadbackDiff[] }) {
    super(message, options)
  }
}

async function checkHeader(path: string, size: number, pattern: RegExp): Promise<void> {
  const file = await open(path, 'r')
  try {
    const header = Buffer.alloc(size)
    const { bytesRead } = await file.read(header, 0, size, 0)
    const metadata = await file.stat()
    if (!metadata.isFile() || metadata.size < 1024 || bytesRead !== size || !pattern.test(header.toString('latin1'))) {
      throw new Error('CAD 导出文件格式无效')
    }
  } finally {
    await file.close()
  }
}

async function stagedReport(folder: string) {
  const path = join(folder, 'readback.json')
  const info = await lstat(path).catch((error: unknown) => {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  })
  if (!info) return undefined
  if (!info.isFile()) throw new Error('DWG 回读报告文件无效。')
  const contents = await readFile(path, 'utf8')
  try {
    return JSON.parse(contents) as unknown
  } catch (error) {
    throw new Error('DWG 回读报告 JSON 无效。', { cause: error })
  }
}

async function publishFeatureSheet(folder: string, output: string, dwgPath: string, source: string | undefined,
  audit: Awaited<ReturnType<typeof auditValveDrawing>>) {
  const report = await stagedReport(folder)
  if (source === undefined) {
    if (report !== undefined) throw new Error('DWG 回读报告缺少对应的图纸特性清单。')
    return undefined
  }
  const sheet = z.record(z.string(), z.unknown()).parse(JSON.parse(source))
  let cadReadback: Awaited<ReturnType<typeof verifyReadback>> | null = null
  if (report !== undefined || sheet.flange || sheet.stem) {
    const drawing = sheetDrawing.safeParse(sheet.drawing)
    if (!drawing.success) throw new Error('图纸特性清单缺少有效图元。', { cause: drawing.error })
    if (report !== undefined) {
      cadReadback = await verifyReadback(report, dwgPath, drawing.data.entities, Boolean(sheet.flange), Boolean(sheet.restore))
    } else if (sheet.flange && drawing.data.entities.some(item => item.id === 'position-dimension')) {
      throw new Error('法兰缺少孔组位置度标注回读报告，请重新出图。')
    } else if (sheet.flange && drawing.data.entities.some(item => item.id === 'flatness-dimension')) {
      throw new Error('法兰缺少基体平面度标注回读报告，请重新出图。')
    } else if (sheet.flange && drawing.data.entities.some(item => /^(?:g\d+-)?taper-other-dimension$/u.test(item.id ?? ''))) {
      throw new Error('法兰缺少锥销孔两端直径回读报告，请重新出图。')
    } else if (sheet.flange && drawing.data.entities.some(item => /^g\d+-.*-dimension$/u.test(item.id ?? ''))) {
      throw new Error('法兰缺少多组孔位尺寸回读报告，请重新出图。')
    } else if (drawing.data.entities.some(item => item.id === 'blind-depth-dimension') && sheet.flange) {
      throw new Error('法兰缺少盲孔深度回读报告，请重新出图。')
    } else if (sheet.stem && drawing.data.entities.some(item => item.id?.includes('-centerHole-'))) {
      throw new Error('阀杆缺少中心孔原生尺寸回读报告，请重新出图。')
    } else if (sheet.stem && drawing.data.entities.some(item => item.id?.endsWith('-chamfer-size-dimension'))) {
      throw new Error('阀杆缺少倒角原生尺寸回读报告，请重新出图。')
    } else if (drawing.data.entities.some(item => item.type === 'surface_finish')) {
      throw new Error('阀杆缺少外圆粗糙度回读报告，请重新出图。')
    } else if (drawing.data.entities.some(item => item.type === 'angular_dimension')) {
      throw new Error('法兰缺少原生角度回读报告，请重新出图。')
    } else if (drawing.data.entities.some(item => item.type === 'radius_dimension')) {
      throw new Error('阀杆缺少原生半径回读报告，请重新出图。')
    }
  }
  // Hash exactly the UTF-8 bytes being published, including the original drawing and inspection.
  const bytes = Buffer.from(JSON.stringify({ ...sheet, cadReadback, maiyulaoAudit: audit?.record }, null, 2))
  await writeFile(join(output, '图纸特性.json'), bytes, { flag: 'wx' })
  return createHash('sha256').update(bytes).digest('hex')
}

export interface DrawingArchive {
  /** 前两个路径仅在归档期间有效，files 指向已经发布到本机的图版。 */
  save(dwgPath: string, previewPath: string, files: LocalDrawingFiles): Promise<void>
  failed(error: unknown): void
}

export interface LocalDrawingFiles {
  auditSummary?: string
  reviewOrigin?: string
  focusGroupId?: string
  dwgPath: string
  pdfPath?: string
  pdfHash?: string
  pdfSource?: z.infer<typeof pdfSourceSchema>
  flange?: FlangeVersion
  stem?: StemVersion
  inputHash?: string
  featureHash?: string
}

const bounds = z.tuple([z.number(), z.number(), z.number(), z.number()])
export const pdfSourceSchema = z.object({
  dwgHash: z.string().regex(/^[0-9a-f]{64}$/u),
  bounds: bounds.optional(),
  owner: z.string().regex(/^[0-9a-f]{64}$/u).optional(),
})

export async function drawingFileHash(path: string) {
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

export function existingPdfError() {
  return Object.assign(new Error('同名 PDF 已存在，请移走该文件后重试。'), { code: 'EEXIST' })
}

/** Publish only a complete PDF, retaining the staging link until its revision is saved. */
export async function publishLocalPdf(preview: string, pdfPath: string, bind?: (hash: string) => Promise<void>) {
  const hash = await drawingFileHash(preview)
  const partial = pdfPath + '.' + randomUUID() + '.partial'
  await copyFile(preview, partial, constants.COPYFILE_EXCL)
  try {
    const staged = await lstat(partial, { bigint: true })
    try {
      await link(partial, pdfPath)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EEXIST') throw existingPdfError()
      // First exports also support volumes without hard links. Retries need the link for rollback.
      if (bind || !['ENOTSUP', 'ENOSYS', 'EPERM', 'EINVAL'].includes(code ?? '')) throw error
      await copyFile(preview, pdfPath, constants.COPYFILE_EXCL)
    }
    try {
      await bind?.(hash)
    } catch (error) {
      // A user may replace or edit the published file while the store is writing.
      const unchanged = await drawingFileHash(partial).catch(() => undefined) === hash
      const current = await lstat(pdfPath, { bigint: true }).catch(() => undefined)
      if (unchanged && current?.isFile() && current.dev === staged.dev && current.ino === staged.ino) {
        await unlink(pdfPath)
      }
      throw error
    }
    return hash
  } finally {
    await rm(partial, { force: true }).catch(() => { console.warn('cad_pdf_cleanup_failed') })
  }
}

export async function runDrawingStage(script: string, folder: string, name: string,
  stage: keyof typeof deliveryStages, args: string[] = []) {
  const python = process.env.HALV_CAD_PYTHON ?? process.env.OMNICAD_PYTHON
    ?? (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'OmniCAD', '.venv', 'Scripts', 'python.exe') : undefined)
  if (!python || !isAbsolute(python)) throw new Error('请配置 HALV_CAD_PYTHON 为 CAD 出图环境的 Python 绝对路径')
  try {
    await run(python, [script, folder, stage, '--name', name, ...args], { timeout: 90_000, windowsHide: true })
  } catch (error) {
    const detail = error && typeof error === 'object' && 'stderr' in error && typeof error.stderr === 'string'
      ? error.stderr.trim().slice(-1200) : ''
    throw new Error(`CAD ${deliveryStages[stage]}失败${detail ? `，${detail}` : ''}`, { cause: error })
  }
}

/** A preview failure must preserve the verified source drawing. */
export async function deliverLocalDrawing(options: {
  activeSkills?: string | undefined
  root: string
  script: string
  input: string
  featureSheet?: string
  parts?: Pick<LocalDrawingFiles, 'flange' | 'stem'>
  name: string
  progress: (message: string) => void
  archive?: DrawingArchive | undefined
}): Promise<LocalDrawingFiles> {
  const folder = await mkdtemp(join(tmpdir(), 'halv-drawing-'))
  const drawing = join(folder, `${options.name}.dwg`)
  const preview = join(folder, `${options.name}.pdf`)
  const cleanup = () => rm(folder, { recursive: true, force: true }).catch((error: unknown) => {
    console.warn('CAD export cleanup failed', error)
  })
  const execute = (stage: keyof typeof deliveryStages, args?: string[]) =>
    runDrawingStage(options.script, folder, options.name, stage, args)
  const archive = async (target: DrawingArchive, files: LocalDrawingFiles) => {
    try {
      await target.save(drawing, preview, files)
    } catch (error) {
      target.failed(error)
    } finally {
      await cleanup()
    }
  }
  let converting = false
  let output: string | undefined
  try {
    const converter = process.env.HALV_CAD_DXF2DWG
    const reader = process.env.HALV_CAD_DWGREAD
    if (!converter || !reader || !isAbsolute(converter) || !isAbsolute(reader)) {
      throw new Error('独立出图需要配置 HALV_CAD_DXF2DWG 和 HALV_CAD_DWGREAD 的绝对路径')
    }
    await writeFile(join(folder, 'input.json'), options.input, { flag: 'wx' })
    options.progress('正在构建图元并校验尺寸')
    await execute('build')
    options.progress('正在转换并回读校验 DWG')
    converting = true
    await execute('convert', ['--converter', converter, '--reader', reader])
    await checkHeader(drawing, 6, /^AC10\d{2}$/)
    converting = false
    const audit = options.activeSkills && (options.parts?.flange || options.parts?.stem)
      ? await auditValveDrawing(options.activeSkills, drawing, options.progress, options.parts.stem) : undefined
    output = await mkdtemp(join(options.root, 'HALV-CAD-'))
    const dwgPath = join(output, `${options.name}.dwg`)
    const partial = join(output, 'drawing.partial')
    await copyFile(drawing, partial)
    converting = true
    const featureHash = await publishFeatureSheet(folder, output, partial, options.featureSheet, audit)
    converting = false
    const files: LocalDrawingFiles = { ...options.parts, dwgPath }
    if (audit) files.auditSummary = audit.summary
    if (featureHash) files.featureHash = featureHash
    await rename(partial, dwgPath)
    const pdfPath = join(output, `${options.name}.pdf`)
    try {
      options.progress('正在从回读图纸导出 PDF')
      await execute('render')
      await checkHeader(preview, 5, /^%PDF-$/)
      files.pdfHash = await publishLocalPdf(preview, pdfPath)
    } catch (error) {
      console.error('cad_local_pdf_export_failed', error instanceof Error ? error.message : 'unknown')
      // Capture the verified private DWG, before the converter workspace is discarded.
      try {
        const request = z.object({ sheet: z.object({ bounds }).optional() }).parse(JSON.parse(options.input))
        files.pdfSource = {
          dwgHash: await drawingFileHash(drawing),
          bounds: request.sheet?.bounds,
        }
      } catch {
        console.error('cad_local_pdf_source_unavailable')
      }
      await cleanup()
      return files
    }
    files.pdfPath = pdfPath
    if (options.archive) void archive(options.archive, files)
    else await cleanup()
    return files
  } catch (error) {
    const diff = error instanceof ReadbackMismatch ? error.diff : converting && await readbackDifferences(folder)
    const readback = converting ? (diff ? { readbackDiff: diff } : {}) : undefined
    await cleanup()
    if (output) await rm(output, { recursive: true, force: true }).catch((cleanupError: unknown) => {
      console.warn('CAD partial output cleanup failed', cleanupError)
    })
    throw new LocalDrawingDeliveryError(error instanceof Error ? error.message : String(error), false, { cause: error }, readback)
  }
}

/** Format the host reply while preserving the path lines used by history recovery.
 * @param result Verified delivery or an existing version of the same job.
 * @param requestId Immutable drawing version.
 * @returns Tool result with the format check when available.
 */
export function drawingReply(result: LocalDrawingFiles, requestId: string) {
  const preview = result.pdfPath ? 'PDF: ' + result.pdfPath : 'PDF 导出失败，已保留 DWG。'
  const part = result.flange ? '法兰' : result.stem ? '阀杆' : undefined
  const version = part ? part + '版本 ID: ' + requestId + '\n' : ''
  const rule = result.stem?.squareRule
  const standard = rule
    ? `方头企标: ${rule.end === 'left' ? '左端' : '右端'} □${rule.side} mm · 版本 ${rule.version}\n` : ''
  const audit = result.auditSummary ? result.auditSummary + '\n' : ''
  return `已回读校验图元坐标、图层和标注\n${audit}${version}${standard}DWG: ${result.dwgPath}\n${preview}`
}
