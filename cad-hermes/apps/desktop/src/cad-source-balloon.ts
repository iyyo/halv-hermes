import { mkdir, readFile } from 'node:fs/promises'
import { basename, extname, isAbsolute, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'
import { digest, originalPdf } from './cad-precision-record.ts'
import { precisionImage } from './cad-precision-image.ts'
import { renderEvidence, verifyFile } from './cad-precision-output.ts'
import { readSourceScan, sidewaysInk } from './cad-source-scan.ts'
import { scanLabels } from './cad-source-scan-labels.ts'
import { scanTable } from './cad-source-scan-table.ts'
import { issuedNumber, sourceCandidate, sourceDraft, sourceFileName, sourceImage, sourceLayout, sourceNumber, sourcePage,
  type SourceMark, type SourcePage } from './cad-source-balloon-contract.ts'
import { draftInput, nextDraft, numberDraftMarks, originals, recoveredReadings, storedDraft } from './cad-source-balloon-draft.ts'
import { isExcelWorkbook } from './cad-workbook.ts'
import type { CadHistoryChannel } from './cad-history-channel.ts'
import type { PrecisionStore } from './cad-precision-store.ts'

const identity = {
  precisionJobId: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
  sessionId: z.string().min(1).max(256),
  id: z.string().regex(/^sha256:[a-f0-9]{64}$/iu),
  name: z.string().min(1).max(512).regex(sourceFileName),
  page: z.int().positive(),
}
const request = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('source-balloon-read'), ...identity }),
  z.strictObject({ action: z.literal('source-balloon-save'), ...identity, ...draftInput.shape }),
  z.strictObject({ action: z.literal('source-balloon-export'), ...identity, revision: z.int().positive(),
    format: z.enum(['svg', 'xlsx']).optional() }),
])
const analysis = z.strictObject({
  pages: sourcePage.shape.pages, method: sourcePage.shape.method, incomplete: z.boolean(),
  items: z.array(sourceCandidate).max(200), image: sourceImage.optional(), sideways: z.boolean().default(false),
  ink: sourcePage.shape.ink, overrides: sourcePage.shape.overrides, holeRings: sourcePage.shape.holeRings,
  positionGroups: sourcePage.shape.positionGroups,
  table: scanTable.optional(), labels: scanLabels.optional(), photo: sourcePage.shape.photo,
  partEvidence: sourcePage.shape.partEvidence,
})
export type SourcePreviewCache = { current?: { key: string; preview: SourcePage } }
type Options = {
  directory: string
  script: string
  history: Pick<CadHistoryChannel, 'read'>
  precisionStore?: Pick<PrecisionStore, 'balloonOriginal'>
  cache?: SourcePreviewCache
  owner: () => string | undefined
  choose: (name: string) => Promise<string | undefined>
}

function escapeXml(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

type Draft = z.infer<typeof sourceDraft>

function numbered(marks: SourceMark[]) {
  return marks.map((mark, index) => ({ ...mark, serial: mark.serial ?? index + 1 }))
}

function assertSourceDimensions(sheet: SourcePage) {
  if (sheet.overrides?.length) throw new Error('原图存在手改尺寸冲突，请修正原图后再导出。')
}

function annotation(number: string, { text, original, checked, x, y }: SourceMark) {
  return { number, text, original, checked, x, y }
}

function delivery(sheet: SourcePage) {
  assertSourceDimensions(sheet)
  const layout = sourceLayout(sheet)
  if (!layout.rows.length || layout.conflict >= 0) throw new Error('请先处理遮挡尺寸、重叠或越界的气泡。')
  const rows = layout.rows.map((entry) => {
    const { row, number } = entry
    const primary = annotation(number, row)
    const references = (row.references ?? []).map(ref => annotation(sourceNumber(ref, 0), ref))
    return { ...entry, id: `P${sheet.page}-${number}`, primary, references }
  })
  return { ...layout, rows }
}

function inspectionRows(sheet: SourcePage) {
  return delivery(sheet).rows.map(({ number, row, id, primary, references }) => ({
    number, id, text: row.text, original: row.original, checked: row.checked,
    ...(row.inspection && { inspection: row.inspection }),
    ...(references.length > 0 && { sources: [primary, ...references] }),
    references: references.map((ref) => {
      const origin = ref.original ?? '手动补标'
      return ref.number + ' ' + ref.text + (origin === ref.text ? '' : '（' + origin + '）')
    }),
  }))
}

/**
 * @param name Original attachment name.
 * @param sheet Draft with annotation positions in unrotated image coordinates.
 * @param sha256 Verified attachment digest when exporting a saved draft.
 * @returns A self-contained SVG with one visible balloon per primary annotation.
 */
export function sourceSvg(name: string, sheet: SourcePage, sha256?: string) {
  const { rows, radius, width, height, transform, pixel } = delivery(sheet)
  const metadata = {
    name, sha256, page: sheet.page, revision: sheet.revision, sideways: sheet.sideways,
    rows: rows.map(({ id, primary, references }) => ({ id, primary, references })),
  }
  const source = sheet.photo ? '图纸照片 · ' : sheet.method === 'scan' ? '扫描页 · ' : ''
  const line = Math.max(22, radius * 1.6)
  const total = height + (rows.length + 2) * line
  const output = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${total}" viewBox="0 0 ${width} ${total}">`,
    `<metadata>${escapeXml(JSON.stringify(metadata))}</metadata>`,
    '<rect width="100%" height="100%" fill="white"/>',
    `<image width="${sheet.image.width}" height="${sheet.image.height}" transform="${transform}"`,
    `href="data:image/png;base64,${sheet.image.data}"/>`,
    `<g font-family="sans-serif" font-size="${line * .58}">`,
    `<text x="16" y="${height + line}">气泡草稿 · ${source}待工程复核 · ${escapeXml(name)} · 第 ${sheet.page} 页 · 修订 ${sheet.revision}</text>`,
  ]
  for (const [index, { center, tip, dotRadius, row, number, id, references }] of rows.entries()) {
    const { x, y } = center
    const status = row.checked ? '已核对读数' : '待核对'
    const origin = row.original === null ? '手动补标' : sheet.method === 'scan' ? 'OCR ' + row.original :
      row.original === row.text ? '' : '原文 ' + row.original
    const refNumbers = references.map(ref => ref.number).join('、')
    const related = refNumbers ? '　关联标注 ' + refNumbers : ''
    const points = row.inspection ? `　测点 ${row.inspection.count} 个` : ''
    output.push(
      `<g id="${id}">`,
      `<line x1="${x}" y1="${y}" x2="${tip.x}" y2="${tip.y}" stroke="#be3030" stroke-width="2"/>`,
      `<circle cx="${tip.x}" cy="${tip.y}" r="${dotRadius}" fill="#be3030"/>`,
      `<circle cx="${x}" cy="${y}" r="${radius}" fill="white" stroke="#be3030" stroke-width="3"/>`,
      `<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="central" fill="#be3030">${number}</text>`,
      `<text x="16" y="${height + (index + 2) * line}">${number}　${escapeXml(row.text)}　${status}　${escapeXml(origin)}${related}　${id}${points}</text>`,
      '</g>',
    )
    for (const [offset, location] of (row.inspection?.locations ?? []).entries()) {
      const suffix = String(offset + 1).padStart(2, '0')
      const pointId = id + '-' + suffix
      const { x: px, y: py } = pixel(location)
      const fontSize = Math.min(16, line * .4)
      const left = Math.max(fontSize * 2.5, Math.min(width - fontSize * 2.5, px))
      const baseline = py > fontSize * 1.8 ? py - fontSize * .55 : py + fontSize * 1.45
      output.push(
        `<g id="${pointId}" data-x="${location.x}" data-y="${location.y}" fill="#00655b"><title>${pointId}</title>`,
        `<circle cx="${px}" cy="${py}" r="${fontSize * .3}" stroke="white" stroke-width="1"/>`,
        `<text x="${left}" y="${baseline}" text-anchor="middle" font-size="${fontSize}"`,
        ` stroke="white" stroke-width="3" paint-order="stroke">${number}.${suffix}</text></g>`,
      )
    }
  }
  return [...output, '</g></svg>'].join('\n')
}

async function loadDraft(path: string) {
  try {
    return storedDraft.parse(JSON.parse(await readFile(path, 'utf8')))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new Error('读取气泡草稿失败，请核对本地草稿文件。')
  }
}

/** Cache only unedited geometry for the last verified attachment and page. */
async function loadPreview(script: string, file: string, hash: string, page: number, kind: 'pdf' | 'cad' | 'photo', saved?: Draft['scan']) {
  const preview = kind === 'pdf' ? await precisionImage(await originalPdf({ pdfPath: file, pdf: hash }), page) : undefined
  const buffer = await renderEvidence(script, file, hash, 'cad_source_balloons.py', { page, background: preview?.data ?? null })
  const result = analysis.parse(JSON.parse(buffer.toString('utf8')))
  const image = preview ?? result.image
  if (!image || result.pages < page || (result.method === 'cad') !== (kind === 'cad') ||
    (result.partEvidence && (kind === 'photo' || result.partEvidence.page !== page)) ||
    Boolean(result.photo) !== (kind === 'photo') || (result.photo && (result.method !== 'scan' || result.pages !== 1))) {
    throw new Error('原图页码或格式不符。')
  }
  const scan = result.method === 'scan'
    ? saved ?? await readSourceScan(Buffer.from(image.data, 'base64'), result.table, result.labels) : undefined
  const items = scan?.items ?? result.items
  return sourcePage.parse({
    image, photo: result.photo, ink: scan?.sideways && result.ink ? sidewaysInk(result.ink) : result.ink,
    page, pages: result.pages, method: result.method, scan, incomplete: result.incomplete || scan?.incomplete === true,
    sideways: scan?.sideways ?? result.sideways, revision: 0, overrides: result.overrides,
    holeRings: result.holeRings, positionGroups: result.positionGroups, partEvidence: result.partEvidence,
    readings: items.flatMap(({ x, y, bounds }) => bounds ? [{ x, y, bounds }] : []),
    marks: numbered(items.map(({ x, y, text }) => ({ x, y, text, original: text, checked: false }))),
  })
}

/** Accept session attachments and explicitly selected precision originals. Both use the same draft. */
export async function sourceBalloons(input: unknown, options: Options) {
  const body = request.parse(input)
  const { sessionId, id, name, page } = body
  const owner = options.owner()
  const check = () => {
    if (owner !== options.owner()) throw new Error('账号已变化，请重新打开图纸。')
  }
  const origin = body.precisionJobId
    ? await options.precisionStore?.balloonOriginal(sessionId, body.precisionJobId, id, name)
    : undefined
  if (body.precisionJobId && !origin) throw new Error('图纸审阅依据已变化，请重新读图。')
  check()
  const filePath = origin && origin.turn === undefined ? origin.path
    : (await options.history.read(sessionId)).uploads.findLast(item =>
      item.imageSource !== 'preview' && item.id.toLowerCase() === id.toLowerCase() && item.name === name &&
      (!origin || (item.turn === origin.turn && item.path === origin.path)) &&
      isAbsolute(item.path) && basename(item.path) === name)?.path
  check()
  if (!filePath || !isAbsolute(filePath) || basename(filePath) !== name) throw new Error('会话中找不到原件，请重新添加图纸。')
  const hash = id.slice(7).toLowerCase()
  const suffix = extname(name).toLowerCase()
  const kind = suffix === '.pdf' ? 'pdf' : suffix === '.dwg' || suffix === '.dxf' ? 'cad' : 'photo'
  if (kind === 'photo' && page !== 1) throw new Error('照片只有一页，请重新打开。')
  const key = digest(JSON.stringify([owner ?? null, sessionId, hash, page]))
  const path = join(options.directory, key + '.json')
  const verify = () => verifyFile(filePath, hash, (kind === 'cad' ? 128 : 32) * 1024 * 1024)
  await verify()
  check()
  const previewKey = key + suffix
  const cached = options.cache?.current
  const preview = async (saved?: z.infer<typeof storedDraft>['draft']) => {
    const original = cached?.key === previewKey ? cached.preview :
      await loadPreview(options.script, filePath, hash, page, kind, saved?.scan)
    // An updated deskew algorithm must never silently move a saved measurement.
    if (saved && !isDeepStrictEqual(saved.photo, original.photo)) {
      throw new Error('照片校正方式已变化，请在新会话中重新核对测点。')
    }
    return original
  }
  if (body.action === 'source-balloon-save') {
    await mkdir(options.directory, { recursive: true, mode: 0o700 })
    return withFileLock(path, async () => {
      const stored = await loadDraft(path)
      const existing = stored?.draft
      check()
      if (body.revision !== (existing?.revision ?? 0)) throw new Error('已有更新的草稿，请重新打开原图。')
      const marks = numberDraftMarks(body, existing)
      const issued = issuedNumber(existing?.marks ?? [], existing?.lastNumber)
      const added = originals(marks).some(item => item.serial > issued && item.original !== null)
      const needsScan = !existing?.scan && (body.scan !== undefined || added)
      const needsPage = added || needsScan || kind === 'photo' || (body.lastNumber ?? 0) > issued
      const original = needsPage ? await preview(existing) : undefined
      check()
      const scan = existing?.scan ?? (needsScan ? original?.scan : undefined)
      if (needsScan && original?.method === 'scan' && !scan) throw new Error('无法校验扫描读数，请重新识别原图。')
      if (body.scan && !isDeepStrictEqual(body.scan, scan)) {
        throw new Error('扫描识别结果与原图不符，请重新打开图纸。')
      }
      const next = nextDraft({ ...body, marks }, stored, original, scan)
      await writeFileAtomic(path, JSON.stringify(next.stored), { mode: 0o600 })
      return next.draft
    })
  }
  const stored = await loadDraft(path)
  const existing = stored?.draft
  if (body.action === 'source-balloon-export' && body.revision !== existing?.revision) {
    throw new Error('气泡草稿已变化，请重新读取。')
  }
  check()
  const original = await preview(existing)
  check()
  if (options.cache && (original.method !== 'scan' || original.scan)) options.cache.current = { key: previewKey, preview: original }
  const suggestions = stored && recoveredReadings(stored, original)
  const sheet = sourcePage.parse({ ...original, ...existing, ...(suggestions && { suggestions }) })
  if (body.action === 'source-balloon-read') return sheet
  assertSourceDimensions(sheet)
  const workbook = body.format === 'xlsx'
  const extension = workbook ? '.xlsx' : '.svg'
  const title = workbook ? '-检验表草稿-P' : '-气泡草稿-P'
  const destination = await options.choose(basename(name, extname(name)) + title + String(page) + extension)
  if (!destination) return { saved: false }
  check()
  if (extname(destination).toLowerCase() !== extension) throw new Error(`请选择 ${extension} 文件。`)
  const output = workbook ? await renderEvidence(options.script, filePath, hash, 'cad_source_xlsx.py', {
    name, sha256: hash, page, revision: sheet.revision, rows: inspectionRows(sheet),
    ...(sheet.method === 'scan' && { scanned: true }),
  }) : sourceSvg(name, sheet, hash)
  if (Buffer.isBuffer(output) && !isExcelWorkbook(output)) throw new Error('Excel 检验表输出不完整。')
  return withFileLock(path, async () => {
    const current = await loadDraft(path)
    await verify()
    check()
    if (current?.draft.revision !== sheet.revision) throw new Error('导出期间草稿已变化，请重新读取。')
    await writeFileAtomic(destination, output, { mode: 0o600 })
    return { saved: true }
  })
}
