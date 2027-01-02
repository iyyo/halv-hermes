import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import type { PrecisionReview } from './cad-precision-contract.ts'
import { sheetData } from './cad-precision-inspection.ts'
import { sheetPreview } from './cad-precision-preview-contract.ts'
import type { PrecisionViewports } from './cad-precision-viewports.ts'
import { isExcelWorkbook } from './cad-workbook.ts'

type Source = { dwg: string; dwgPath?: string | undefined; pdf?: string | undefined; pdfPath?: string | undefined }
type SheetSource = Source & { review: PrecisionReview; viewportReader?: PrecisionViewports }
const pendingViewports = '卖鱼佬视口待核，解析降级或视口数据不完整。'

export async function verifyFile(path: string | undefined, expected: string, limit: number) {
  if (!path || !isAbsolute(path)) throw new Error('请重新选择原图。')
  const file = await open(path, 'r').catch(() => { throw new Error('原图已移走，请重新选择。') })
  try {
    const stat = await file.stat()
    if (!stat.isFile()) throw new Error('原图不可用。')
    if (stat.size > limit) throw new Error('原图超过 ' + String(limit / 1024 / 1024) + ' MiB，请压缩后重新添加。')
    const hash = createHash('sha256')
    let size = 0
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      if (!Buffer.isBuffer(chunk)) throw new Error('原图读取异常。')
      size += chunk.length
      if (size > limit) throw new Error('原图大小超限。')
      hash.update(chunk)
    }
    if (hash.digest('hex') !== expected) throw new Error('原图已换版，请重新读图。')
  } finally {
    await file.close()
  }
}

/** Check immutable inputs before accepting a characteristic or publishing a sheet. */
export async function verifyInputs(data: Source) {
  await verifyFile(data.dwgPath, data.dwg, 128 * 1024 * 1024)
  if (data.pdf) await verifyFile(data.pdfPath, data.pdf, 32 * 1024 * 1024)
}

/** Run only the installed DWG readers. Arguments and evidence are supplied by Main. */
export async function renderEvidence(script: string, dwg: string, digest: string,
  renderer: 'cad_view_preview.py' | 'cad_external_sheet.py' | 'cad_source_balloons.py' | 'cad_source_xlsx.py', evidence: unknown) {
  const python = process.env.HALV_CAD_PYTHON
  if (!python || !isAbsolute(python) || !isAbsolute(dwg)) throw new Error('请重新选择 DWG 或 DXF。')
  const args = [join(dirname(script), renderer), dwg, digest]
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/key|secret|token|password/iu.test(name)))
  return new Promise<Buffer>((resolve, reject) => {
    const child = execFile(python, args, {
      windowsHide: true, encoding: 'buffer', timeout: 60_000, maxBuffer: 8 * 1024 * 1024, env: { ...env, PYTHONUTF8: '1' },
    }, (error, stdout, stderr) => {
      if (error && renderer === 'cad_external_sheet.py' && stderr.includes('ViewportEvidenceError:')) {
        reject(new Error('卖鱼佬视口待核，请在预览中核对原图视口差异。'))
      } else if (error && renderer === 'cad_source_balloons.py' && stderr.includes('ValueError: Invalid photo')) {
        reject(new Error('照片无法解码，请检查图片大小和格式，重新添加单张 PNG 或 JPEG。'))
      } else if (error && renderer === 'cad_source_xlsx.py') reject(new Error('无法生成 Excel 检验表，请核对尺寸清单。'))
      else if (error) reject(new Error('无法生成图纸，请核对原图和检验特性。'))
      else resolve(stdout)
    })
    child.stdin?.on('error', () => child.kill())
    child.stdin?.end(JSON.stringify(evidence))
  })
}

async function generateSheet(data: SheetSource, script: string | undefined, format: 'preview' | 'svg' | 'xlsx') {
  if (!data.dwgPath || !script) throw new Error('请重新读图。')
  const sheet = sheetData(data.review)
  const payload = format === 'svg' ? sheet : { ...sheet, format }
  let evidence = await data.viewportReader?.read(data.dwgPath, data.dwg, data.review.jobId)
  // Preserve the sheet reader's 2 MiB input limit without trimming individual viewports.
  if (evidence && Buffer.byteLength(JSON.stringify({ ...payload, maiyulaoViewports: evidence })) > 2 * 1024 * 1024) {
    data.viewportReader?.invalidate(evidence)
    evidence = { ok: false, degraded: true }
  }
  if (evidence && !evidence.ok && format !== 'preview') throw new Error(pendingViewports)
  try {
    const output = await renderEvidence(script, data.dwgPath, data.dwg, 'cad_external_sheet.py',
      evidence ? { ...payload, maiyulaoViewports: evidence } : payload)
    return { output, sheet, evidence }
  } catch (error) {
    if (evidence) data.viewportReader?.invalidate(evidence)
    throw error
  }
}

/** Reject unlinked or renumbered targets before displaying the local drawing. */
export async function previewSheet(data: SheetSource, script?: string) {
  const { output, sheet, evidence } = await generateSheet(data, script, 'preview')
  const preview = sheetPreview.parse(JSON.parse(output.toString('utf8')))
  const numbers = new Map(sheet.items.map(item => [item.id, item.number]))
  if (preview.targets.length !== numbers.size || preview.targets.some(item => numbers.get(item.id) !== item.number)) {
    throw new Error('气泡与检验特性不一致。')
  }
  if (evidence && !evidence.ok) preview.viewportWarning = pendingViewports
  if (evidence && preview.viewportWarning) data.viewportReader?.invalidate(evidence)
  return preview
}

/** Regenerate the local printable draft from the stored drawing and current review revision. */
export async function renderSheet(data: SheetSource, script: string | undefined, format: 'svg' | 'xlsx') {
  const { output } = await generateSheet(data, script, format)
  if (format === 'xlsx') {
    if (!isExcelWorkbook(output)) throw new Error('Excel 检验表输出不完整。')
  } else if (!output.toString('utf8').trimEnd().endsWith('</svg>')) {
    throw new Error('气泡图输出不完整。')
  }
  return output
}
