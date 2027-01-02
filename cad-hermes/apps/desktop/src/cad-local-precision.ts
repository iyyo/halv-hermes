/** Local DWG/DXF inspection with optional PDF cross-checking. */
import { execFile } from 'node:child_process'
import { mkdtemp, stat } from 'node:fs/promises'
import { dirname, extname, isAbsolute, join, win32 } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { inspectLocalDwg } from './cad-local-inspect.ts'
import { drawingPath, type DrawingRoot } from './cad-output-folder.ts'
import type { PrecisionStore } from './cad-precision-store.ts'
import { precisionHash } from './cad-precision-evidence.ts'
import { confirmedDecisions } from './cad-precision-pair.ts'
import { detailId, projectionId, type FlangeChange } from './cad-precision-contract.ts'
import type { CadPicker } from './maiyulao-cad.ts'

const run = promisify(execFile)

/** Rebuild only the selected DWG and verify the saved copy in AutoCAD. */
export async function rebuildLocalDwg(root: DrawingRoot, chooseDwg?: () => Promise<string | undefined>) {
  const path = await chooseDwg?.()
  if (!path) return '未选择图纸。'
  const folder = await mkdtemp(join(await drawingPath(root), 'HALV-CAD-'))
  const output = join(folder, 'reconstructed.dwg')
  const result = await inspectLocalDwg(path, output)
  return ['已在本机 AutoCAD 整图另存并重开对照。', 'DWG: ' + output, result].join('\n')
}

const reviewSchema = z.looseObject({
  sourceSha256: z.string().regex(/^[a-f0-9]{64}$/iu),
  units: z.number(),
  dimensions: z.array(z.unknown()),
  conflictCount: z.int().nonnegative(),
})

type DrawingChooser = (includeDxf?: boolean) => Promise<string | undefined>

export function drawingFormat(path: string) {
  const format = extname(path).slice(1).toUpperCase()
  return format === 'DWG' || format === 'DXF' ? format : undefined
}

async function selectFiles(pick?: CadPicker, chooseDwg?: DrawingChooser) {
  try {
    if (pick) return await pick('选择一张 DWG 或 DXF，可附选一张 PDF', true, ['dwg', 'dxf', 'pdf'])
    const path = await chooseDwg?.(true)
    return path ? [path] : []
  } catch {
    throw new Error('无法选择图纸，请重新打开文件选择器。')
  }
}

class PrecisionError extends Error {}

async function precisionFileSize(path: string) {
  const file = await stat(path).catch(() => undefined)
  if (!file?.isFile()) throw new PrecisionError('无法读取图纸，请检查文件是否存在并重新选择。')
  return file.size
}

/** Precision accepts the exact reader limits. The 1 MiB vector PDF conversion limit is separate. */
export async function precisionSizeIssue(cad: string, pdf?: string) {
  if (await precisionFileSize(cad) > 128 * 1024 * 1024) return 'cad-too-large'
  if (pdf && await precisionFileSize(pdf) > 32 * 1024 * 1024) return 'pdf-too-large'
}

async function readPrecision(script: string, paths: [string, ...string[]], signal?: AbortSignal) {
  const format = drawingFormat(paths[0])
  if (!format) throw new PrecisionError('请选择 DWG 或 DXF 原图。')
  const python = process.env.HALV_CAD_PYTHON
  if (!python || !isAbsolute(python)) throw new PrecisionError('请配置 HALV_CAD_PYTHON 为 Python 绝对路径。')
  const reader = join(dirname(script), 'cad_dwg_precision.py')
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/key|secret|token|password/iu.test(name)))
  const { stdout } = await run(python, [reader, ...paths], {
    windowsHide: true, timeout: 90_000, maxBuffer: 8 * 1024 * 1024, signal,
    env: { ...env, PYTHONIOENCODING: 'utf-8' },
  }).catch((error: unknown) => {
    if (error instanceof Error && 'killed' in error && error.killed) throw new PrecisionError(format + ' 精度读图超时。')
    if (format === 'DXF') throw new PrecisionError('DXF 精度读图失败，请检查原图是否完整。')
    throw new PrecisionError('DWG 精度读图失败，请检查图纸和 HALV_CAD_DWGREAD 配置。')
  })
  try {
    return reviewSchema.parse(JSON.parse(stdout))
  } catch {
    throw new PrecisionError(format + ' 精度读图结果格式无效。')
  }
}

/** Bind the uploaded bytes to this conversation and return only panel state and counts. */
export async function reviewUploadedDwg(script: string, dwgPath: string, digest: string, sessionId: string,
  owner: string | undefined, store: PrecisionStore, signal: AbortSignal, change?: FlangeChange, turn?: number, target?: string,
  pdf?: { path: string; digest: string }) {
  const format = drawingFormat(dwgPath)
  try {
    signal.throwIfAborted()
    if (!sessionId || !isAbsolute(dwgPath) || !format ||
        !precisionHash.safeParse(digest).success) {
      throw new PrecisionError('会话、图纸附件或文件摘要无效。')
    }
    if (pdf && (change || target || !isAbsolute(pdf.path) || extname(pdf.path).toLowerCase() !== '.pdf' ||
        pdf.digest === digest || !precisionHash.safeParse(pdf.digest).success)) throw new PrecisionError('配套 PDF 无效。')
    const report = await readPrecision(script, pdf ? [dwgPath, pdf.path] : [dwgPath], signal)
    signal.throwIfAborted()
    if (report.sourceSha256 !== digest) throw new PrecisionError(format + ' 附件摘要不匹配，请重新上传。')
    if (report.pdfSha256 !== pdf?.digest) throw new PrecisionError('PDF 附件摘要不匹配，请重新上传。')
    const review = await store.capture(sessionId, owner, report, dwgPath, pdf?.path, signal, change, turn, target)
    signal.throwIfAborted()
    const rows = review?.rows.length ?? 0
    const views = review?.viewMatches?.length ?? 0
    const titles = report.titleEvidence
    const truncated = titles && typeof titles === 'object' && 'incomplete' in titles && titles.incomplete
    const panel = rows ? 'dimensions' : views ? 'views' : review?.rebuild ? 'flange'
      : review?.flangeScale ? 'scale' : review?.balloonSource ? 'balloons' : review?.titleEvidence?.pdfPageText ? 'pair' : 'none'
    const groups = review?.rebuild?.candidate.additionalGroups
    return {
      dimensions: report.dimensions.length, conflicts: report.conflictCount,
      pending: review ? rows - confirmedDecisions(review).length : 0, views,
      incomplete: Boolean(report.incomplete || report.viewMatchesIncomplete || truncated),
      panel,
      ...(review?.rebuild && { canRebuild: true }),
      ...(review?.connectionDraft && { connectionDraft: true }),
      ...(groups && { groupCount: groups.length + 1 }),
    }
  } catch (error) {
    if (signal.aborted) throw new DOMException('已取消 ' + (format ?? '图纸') + ' 读图。', 'AbortError')
    if (error instanceof PrecisionError) throw error
    if (error instanceof Error && error.message === '账号已变化，请重新读图。') throw new Error(error.message)
    throw new Error('无法保存 ' + (format ?? '图纸') + ' 审阅依据，请在当前会话重新读图。')
  }
}

async function readMetadata(dwg: string) {
  return z.looseObject({}).parse(JSON.parse(await inspectLocalDwg(dwg)))
}

const localPath = /[a-z]:[\\/]|\\\\|(?:^|[\s"'=])\/[^/\s]+\/|file:\/\//iu

/**
 * @param script Desktop drawing script beside the precision reader.
 * @param pick Combined CAD and PDF picker.
 * @param chooseDwg Single drawing fallback for hosts without a combined picker.
 * @param context Capture evidence for the conversation that initiated the request.
 * @returns Host reply with local paths removed from both readers' output.
 */
export async function inspectLocalPrecision(script: string, pick?: CadPicker, chooseDwg?: DrawingChooser,
  context?: { store: PrecisionStore | undefined; sessionId: string; owner: string | undefined }) {
  const files = await selectFiles(pick, chooseDwg)
  if (!files.length) return '未选择图纸。'
  const dwg = files.find(drawingFormat)
  const pdf = files.find(path => extname(path).toLowerCase() === '.pdf')
  const format = dwg && drawingFormat(dwg)
  if (!dwg || !format || files.length !== (pdf ? 2 : 1) || !files.every(isAbsolute)) {
    throw new Error('请选择一张 DWG 或 DXF，最多附选一张 PDF。')
  }
  const issue = await precisionSizeIssue(dwg, pdf)
  if (issue === 'cad-too-large') throw new PrecisionError(format + ' 原图超过 128 MiB，请拆分图纸后重新选择。')
  if (issue === 'pdf-too-large') {
    throw new PrecisionError('配套 PDF 超过 32 MiB，请压缩或拆分后重新选择，也可仅选择 DWG 或 DXF 原图审阅。')
  }
  const dxf = format === 'DXF'
  const [cad, precision] = await Promise.allSettled([
    dxf ? { file: win32.basename(dwg) } : readMetadata(dwg), readPrecision(script, pdf ? [dwg, pdf] : [dwg]),
  ])
  const metadata = cad.status === 'fulfilled' ? cad.value : { file: win32.basename(dwg) }
  let result
  if (precision.status === 'fulfilled') {
    const precisionReview = precision.value
    if (context?.store && context.sessionId) {
      try {
        const review = await context.store.capture(context.sessionId, context.owner, precisionReview, dwg, pdf)
        if (review) {
          precisionReview.reviewJobId = review.jobId
          if (review.connectionDraft) precisionReview.connectionDraft = true
          const confirmed = confirmedDecisions(review)
          precisionReview.decisions = confirmed
          precisionReview.pendingPdfCount = review.decisions.length - confirmed.length
          if (review.viewMatches?.length) {
            const statuses = new Map(review.viewDecisions?.map(item => [item.id, item.status]))
            precisionReview.viewMatches = review.viewMatches.map(match => ({
              ...match,
              detail: match.detail && {
                ...match.detail, reviewStatus: statuses.get(detailId(match, match.detail)) ?? 'pending',
              },
              projections: match.projections.map(projection => ({
                ...projection, reviewStatus: statuses.get(projectionId(match, projection)) ?? 'pending',
              })),
            }))
          }
        }
      } catch {
        precisionReview.reviewError = '未能保存尺寸依据，请重新打开当前会话并读图。'
      }
    }
    result = { ...metadata, precisionReview }
  } else {
    const precisionError = precision.reason instanceof PrecisionError ? precision.reason.message : '图纸精度读图失败。'
    if (dxf) throw new PrecisionError(precisionError)
    if (cad.status === 'rejected') throw new Error('AutoCAD 读取失败。' + precisionError)
    result = { ...metadata, precisionError }
  }
  return JSON.stringify(result, (key, value: unknown) => {
    if (localPath.test(key)) return undefined
    return typeof value === 'string' && localPath.test(value) ? '[路径已隐藏]' : value
  })
}
