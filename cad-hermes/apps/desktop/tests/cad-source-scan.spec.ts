import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { renderEvidence } from '../src/cad-precision-output.ts'
import { digest } from '../src/cad-precision-record.ts'
import { sourceBalloons, type SourcePreviewCache } from '../src/cad-source-balloon.ts'
import { sourceLayout, sourcePage } from '../src/cad-source-balloon-contract.ts'
import { recognizeSourceWords, type ScanWord } from '../src/cad-source-ocr.ts'
import { readSourceScan } from '../src/cad-source-scan.ts'
import { scanLabels } from '../src/cad-source-scan-labels.ts'
import { scanTable } from '../src/cad-source-scan-table.ts'

vi.mock('../src/cad-precision-output.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/cad-precision-output.ts')>(), renderEvidence: vi.fn(),
}))
vi.mock('../src/cad-precision-image.ts', () => ({
  precisionImage: async () => ({ width: 1448, height: 2047, data: 'iVBORw0KGgoAAA==' }),
}))
vi.mock('../src/cad-source-ocr.ts', () => ({ recognizeSourceWords: vi.fn() }))

const pdf = Buffer.from('%PDF-1.7 image')
const upload = { name: '总装扫描.pdf', id: 'sha256:' + digest(pdf), turn: 1 }
const source = { sessionId: 'scan', page: 1, name: upload.name, id: upload.id }
const ink = '1' + '0'.repeat(65535)
const empty = { method: 'scan', pages: 2, items: [], incomplete: false, ink }
const word = { text: '8 × Ø18', left: .25, right: .28, top: .15, bottom: .24 }
const recognize = vi.mocked(recognizeSourceWords)
let directory: string
let cache: SourcePreviewCache

const call = (action: string, data: Record<string, unknown> = {}) => sourceBalloons({ ...source, action, ...data }, {
  directory, script: 'test', owner: () => 'owner', cache,
  choose: async name => join(directory, name),
  history: { read: async () => ({ drawings: [], uploads: [{ ...upload, path: join(directory, upload.name) }] }) },
})
const open = async () => sourcePage.parse(await call('source-balloon-read'))

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'halv-scan-'))
  cache = {}
  await writeFile(join(directory, upload.name), pdf)
  vi.mocked(renderEvidence).mockResolvedValue(Buffer.from(JSON.stringify(empty)))
  recognize.mockResolvedValue({ sideways: true, lines: [[word]] })
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
  vi.clearAllMocks()
})

it('扫描页在横置预览与原页之间映射字框，修改后重新启动仍按保存时的位置和 OCR 值导出', async () => {
  const page = await open()
  expect(page.marks).toMatchObject([{ text: '8 × Ø18', checked: false, serial: 1 }])
  expect(page.sideways).toBe(true)
  expect(page.ink?.indexOf('1')).toBe(255 * 256)
  const { rows, conflict } = sourceLayout(page)
  expect(conflict).toBe(-1)
  expect(rows[0]?.anchor.x).toBeCloseTo(.195 * 2047)
  expect(rows[0]?.anchor.y).toBeCloseTo(.735 * 1448)
  const marks = page.marks.map(item => ({ ...item, text: '8 × Ø16', checked: true }))
  await call('source-balloon-save', { revision: 0, marks, scan: page.scan })
  cache = {}
  const later = await open()
  expect(recognize).toHaveBeenCalledTimes(1)
  expect(later.marks).toEqual(marks)
  expect(later.readings).toEqual(page.readings)
  await call('source-balloon-export', { revision: 1 })
  const svg = await readFile(join(directory, '总装扫描-气泡草稿-P1.svg'), 'utf8')
  expect(svg).toContain('扫描页')
  expect(svg).toContain('OCR 8 × Ø18')
  expect(svg).toContain('8 × Ø16')
})

it('识别不可用时保留原图，重试能取到候选，矢量尺寸优先且跳过 OCR', async () => {
  recognize.mockRejectedValueOnce(new Error('OCR timeout'))
  expect(await open()).toMatchObject({ marks: [], method: 'scan', image: { width: 1448 } })
  expect(cache.current).toBeUndefined()
  expect((await open()).marks).toHaveLength(1)
  vi.mocked(renderEvidence).mockResolvedValueOnce(Buffer.from(JSON.stringify({
    ...empty, method: 'text', items: [{ x: .2, y: .3, text: 'Ø16' }],
  })))
  const vector = sourcePage.parse(await call('source-balloon-read', { page: 2 }))
  expect(vector.marks[0]?.text).toBe('Ø16')
  expect(recognize).toHaveBeenCalledTimes(2)
})

function tableFixture() {
  const labels = ['DN', 'L', 'D', 'Dl', 'D2', 'b', 'f', 'Z—d']
  const numbers = ['65', '295', '185', '145', '122', '20', '3', '4-18']
  const headers: ScanWord[] = []
  const values: ScanWord[] = []
  const cells = labels.map((text, i) => {
    const left = .1 * i + .05
    const right = left + .05
    const bounds = { left, right, top: .6, bottom: .7 }
    headers.push({ text, left, right, top: .1, bottom: .4 })
    values.push({ text: numbers[i]!, ...bounds })
    return { header: [left, right], value: [left, right], bounds }
  })
  const table = scanTable.parse({ data: 'iVBORw0KGgoAAA==', sideways: true, cells })
  recognize.mockResolvedValueOnce({ lines: [[{ ...word, text: '13' }]], sideways: true })
  recognize.mockResolvedValueOnce({ lines: [headers, values], sideways: false })
  return { headers, values, table }
}

it('完整表头支持对应单元格内的裸数值，排除 DN 和序号，丢失部分笔画时提示补标', async () => {
  const { table, values } = tableFixture()
  values[3]!.left += .02
  const result = await readSourceScan(pdf, table)
  expect(result?.incomplete).toBe(true)
  expect(result?.items.map(item => item.text)).toEqual(['L 295', 'D 185', 'D2 122', 'b 20', 'f 3', 'Z-d 4-18'])
  expect(result?.items[0]?.x).toBeCloseTo(.35)
  expect(result?.items[0]?.y).toBeCloseTo(.175)
})

it('表头缺失或被替换时禁止根据列号补出字段', async () => {
  const { table, headers } = tableFixture()
  headers[1]!.text = 'PN'
  expect((await readSourceScan(pdf, table))?.items).toEqual([])
})

it('保存时按原图校验识别字框、来源文字和指向位置，允许修改展示读数', async () => {
  const { marks, scan } = await open()
  const save = (changes: object) => call('source-balloon-save', { revision: 0, marks, scan, ...changes })
  const shifted = scan!.items.map(item => ({ ...item, bounds: { ...item.bounds, right: .8 } }))
  await expect(save({ scan: { ...scan, items: shifted } })).rejects.toThrow('与原图不符')
  for (const change of [{ x: .3 }, { original: 'Ø20' }, { serial: 5 }]) {
    await expect(save({ marks: [{ ...marks[0], ...change }] })).rejects.toThrow()
  }
  cache = {}
  await expect(save({ marks: [{ ...marks[0], text: '8 × Ø16' }] })).resolves.toMatchObject({ revision: 1, scan })
  expect(recognize).toHaveBeenCalledTimes(2)
})

it('离线手工补标保存后即使 OCR 恢复也保留原编号、位置和读数', async () => {
  recognize.mockRejectedValueOnce(new Error('OCR unavailable'))
  expect((await open()).scan).toBeUndefined()
  const marks = [{ x: .6, y: .3, text: '24', serial: 1, original: null, checked: true }]
  await call('source-balloon-save', { revision: 0, marks })
  const later = await open()
  expect(later.marks).toEqual(marks)
  expect(later.suggestions).toMatchObject([{ text: '8 × Ø18', serial: 2, checked: false }])
  const merged = [...marks, ...later.suggestions!]
  await call('source-balloon-save', { revision: 1, marks: merged, scan: later.scan })
  expect((await open()).marks).toEqual(merged)
  expect((await open()).suggestions).toBeUndefined()
})

it('Ø 误识成前导零时跳过整项孔组并提示核对', async () => {
  const { table, values } = tableFixture()
  values[7]!.text = '8-018'
  const result = await readSourceScan(pdf, table)
  expect(result?.incomplete).toBe(true)
  expect(result?.items).toHaveLength(6)
  expect(result?.items.some(item => item.text.startsWith('Z-d'))).toBe(false)
})

it('恢复识别后，手动点在字框内的标记保留坐标，避开文字且可继续导出', async () => {
  const mark = { x: .262, y: .18, serial: 1, text: '8 × Ø18', original: null, checked: true }
  await call('source-balloon-save', { revision: 0, marks: [mark] })
  const sheet = await open()
  expect(sheet.suggestions).toEqual([])
  expect(sheet.marks).toEqual([mark])
  const layout = sourceLayout(sheet)
  expect(layout.conflict).toBe(-1)
  expect(layout.rows[0]?.anchor.x).toBeCloseTo(.195 * 2047)
  await expect(call('source-balloon-export', { revision: 1 })).resolves.toEqual({ saved: true })
})

it('水平和竖直尺寸线允许完整数字，整页裸数字、跨框文字、丢失前缀和重叠项跳过', async () => {
  const cells = Array.from({ length: 6 }, (_, index) => {
    const left = .02 + index * .15
    return {
      slot: { left, right: left + .1, top: .25, bottom: .75 },
      bounds: { top: left, bottom: left + .1, left: .25, right: .27 },
    }
  })
  const labels = scanLabels.parse({ data: 'iVBORw0KGgoAAA==', cells })
  const line = ['280', '18', '80', '4', '16', '8-ø18'].map((text, index) => ({ ...cells[index]!.slot, text }))
  line[2]!.left += .025
  line[3]!.right = line[4]!.right
  recognize.mockResolvedValueOnce({ sideways: true, lines: [[word], [{ ...word, text: '1' }]] })
  recognize.mockResolvedValueOnce({ sideways: false, lines: [line] })
  const result = await readSourceScan(pdf, undefined, labels)
  expect(result?.items.map(item => item.text)).toEqual(['8 × Ø18', '280', '8-ø18'])
  expect(result?.items[1]?.bounds).toEqual(cells[0]?.bounds)
  expect(result?.incomplete).toBe(true)
})
