/** Inspect only the PDF published with the selected revision. */
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { auditPdfLocation, type AuditIssue } from './cad-audit-contract.ts'
import { readFeatureSheet } from './cad-feature-sheet.ts'
import { canReviewDrawing, type CadLocalResultStore } from './cad-local-result-store.ts'
import { precisionImage } from './cad-precision-image.ts'
import { originalPdf } from './cad-precision-record.ts'

type Store = Pick<CadLocalResultStore, 'read'>
type Revision = NonNullable<Awaited<ReturnType<Store['read']>>>
type Snapshot = Awaited<ReturnType<typeof readFeatureSheet>>
const imageRequest = auditPdfLocation.omit({ bboxRatio: true }).extend({
  action: z.literal('audit-image'), jobId: z.uuid(), sessionId: z.string().min(1).max(256),
})
const crossings = z.array(auditPdfLocation.omit({ hash: true }).extend({
  text: z.string().trim().min(1).max(160),
})).max(200).nullable()
const run = promisify(execFile)

/** Revalidate the session, drawing and delivered PDF before showing a paper location. */
export async function auditImage(input: unknown, store: Store) {
  const { sessionId, jobId, page, hash } = imageRequest.parse(input)
  const files = await store.read(sessionId, jobId)
  if (files?.jobId !== jobId || files.pdfHash !== hash || !files.featureHash || !canReviewDrawing(files)) {
    throw new Error('图版已变化，请重新审图。')
  }
  const snapshot = await readFeatureSheet(files)
  if (!snapshot.readback) throw new Error('缺少本版 DWG 回读记录。')
  const pdf = await originalPdf({ pdfPath: files.pdfPath, pdf: hash })
  return precisionImage(pdf, page)
}

async function inspect(script: string, bytes: Buffer) {
  const python = process.env.HALV_CAD_PYTHON
  if (!python || !isAbsolute(python)) return null
  const folder = await mkdtemp(join(tmpdir(), 'halv-audit-pdf-'))
  try {
    const path = join(folder, 'drawing.pdf')
    await writeFile(path, bytes, { flag: 'wx' })
    const reader = join(dirname(script), 'cad_pdf_dimension_crossing.py')
    const { stdout } = await run(python, ['-X', 'utf8', reader, path], {
      windowsHide: true, timeout: 30_000, maxBuffer: 256 * 1024,
    })
    return crossings.parse(JSON.parse(stdout))
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

function holeLocation(snapshot: Snapshot, text: string) {
  const recipe = snapshot.sheet.flange?.recipe
  if (!recipe || recipe.additionalGroups?.length) return ''
  const match = /^(\d+)[×xX][ØΦφ⌀∅](\d+(?:\.\d+)?)$/u.exec(text.replace(/\s/gu, ''))
  if (!match || Number(match[1]) !== recipe.holeCount || Number(match[2]) !== recipe.holeDiameter) return ''
  const hole = snapshot.readback?.dimensions.find(row => row.dimensionId === 'hole-dimension')
  if (!hole || hole.value !== recipe.holeDiameter) return ''
  return ' · 通孔直径 · DWG 句柄 ' + hole.handle
}

/** Keep DWG findings available when a preview is missing, replaced or unreadable. */
export async function auditPdf(files: Revision, snapshot: Snapshot, script: string, notes: string[]): Promise<AuditIssue[]> {
  const { pdfPath, pdfHash: hash } = files
  if (!snapshot.sheet.flange) return []
  if (!hash || !pdfPath) {
    notes.push(pdfPath ? '历史图版缺少 PDF 校验记录，请手动核对标注。' : '缺少本版 PDF，请补导出后核对标注。')
    return []
  }
  const bytes = await originalPdf({ pdfPath, pdf: hash }).catch(() => undefined)
  if (!bytes) {
    return [{ category: 'review', title: 'PDF 与交付记录无法核对', location: '本版 PDF',
      detail: '请检查文件是否被替换或移走，恢复原文件后重新审图。' }]
  }
  const hits = await inspect(script, bytes).catch(() => null)
  if (!hits) {
    notes.push('本版 PDF 的尺寸线穿字检查未完成，请对照图纸核对。')
    return []
  }
  if (!hits.length) notes.push('本版 PDF 中可核对的水平标注未发现竖向尺寸界线穿字。')
  return hits.map(({ text, page, bboxRatio }) => ({
    category: 'review', title: '尺寸线穿过标注 ' + text,
    detail: '请核对纸面文字与尺寸线的位置，调整标注后重新出图。',
    location: 'PDF 第 ' + String(page) + ' 页' + holeLocation(snapshot, text),
    pdf: { hash, page, bboxRatio },
  }))
}
