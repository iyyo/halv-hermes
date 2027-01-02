import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sourceBalloons, type SourcePreviewCache } from '../src/cad-source-balloon.ts'
import { digest } from '../src/cad-precision-record.ts'
import { renderEvidence } from '../src/cad-precision-output.ts'
import { issuedNumber, sameReading, sourceLayout, sourcePage } from '../src/cad-source-balloon-contract.ts'

vi.mock('../src/cad-precision-output.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/cad-precision-output.ts')>(), renderEvidence: vi.fn(),
}))
vi.mock('../src/cad-precision-image.ts', () => ({
  precisionImage: async () => ({ width: 1400, height: 2000, data: 'iVBORw0KGgoAAA==' }),
}))

const pdf = Buffer.from('%PDF-1.7 test')
const source = { sessionId: 'sheet', page: 1, name: 'J41W & DN80.pdf', id: 'sha256:' + digest(pdf) }
const items = ['L 310', 'D 200', 'D1 160', 'D2 138', 'b 20', 'f 3', 'Z-d 8-18']
  .map((text, index) => ({ text, x: .2, y: .23 + .026 * index }))
let directory: string
let owner: string
let cache: SourcePreviewCache
const call = (action: string, data: Record<string, unknown> = {}) => sourceBalloons({ ...source, action, ...data }, {
  directory, script: 'test', owner: () => owner, cache,
  choose: async name => join(directory, name),
  history: { read: async () => ({
    drawings: [], uploads: [{ ...source, turn: 1, path: join(directory, source.name) }],
  }) },
})
const load = async (page = 1) => sourcePage.parse(await call('source-balloon-read', { page }))

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'halv-source-'))
  owner = 'one'
  cache = {}
  await writeFile(join(directory, source.name), pdf)
  vi.mocked(renderEvidence).mockResolvedValue(Buffer.from(JSON.stringify({ items, pages: 2, method: 'stroke', incomplete: false })))
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
  vi.clearAllMocks()
})

it('原图读数、修订和导出保持一致，编辑保留来源，账户与页码隔离', async () => {
  const page = await load()
  expect(sourceLayout(page).conflict).toBe(-1)
  expect(page.marks).toHaveLength(7)
  const marks = page.marks.map((row, i) => i ? row : { ...row, text: '<读数> 310', checked: true })
  await expect(call('source-balloon-save', { revision: 0, marks })).resolves.toEqual({ revision: 1, marks })
  expect((await load()).marks).toEqual(marks)
  expect((await load(2)).revision).toBe(0)
  owner = 'two'
  expect((await load()).revision).toBe(0)
  owner = 'one'
  await expect(call('source-balloon-export', { revision: 1 })).resolves.toEqual({ saved: true })
  const svg = await readFile(join(directory, 'J41W & DN80-气泡草稿-P1.svg'), 'utf8')
  expect(svg).toContain('J41W &amp; DN80.pdf')
  expect(svg).toContain('&lt;读数&gt; 310')
  expect(svg).toContain('原文 L 310')
  expect(svg.match(/<line /gu)).toHaveLength(7)
})

it('拒绝伪造路径、旧附件及读取期间的账号变化', async () => {
  await expect(call('source-balloon-read', { path: 'alternate.pdf' })).rejects.toThrow()
  await expect(call('source-balloon-read', { name: 'other.pdf' })).rejects.toThrow('找不到原件')
  expect(renderEvidence).not.toHaveBeenCalled()
  vi.mocked(renderEvidence).mockImplementationOnce(async () => {
    owner = 'changed'
    return Buffer.from(JSON.stringify({ items, pages: 1, method: 'stroke', incomplete: false }))
  })
  await expect(load()).rejects.toThrow('账号已变化')
  await writeFile(join(directory, source.name), 'new PDF')
  await expect(load()).rejects.toThrow('换版')
})

it('同页保存回读和导出复用原图，重新验证文件摘要，换页或切换账号重读', async () => {
  const sheet = await load()
  const marks = sheet.marks.slice(1)
  await call('source-balloon-save', { revision: 0, marks })
  expect((await load()).marks).toEqual(marks)
  await call('source-balloon-export', { revision: 1 })
  expect(renderEvidence).toHaveBeenCalledTimes(1)
  await load(2)
  owner = 'two'
  expect((await load(2)).marks).toHaveLength(7)
  expect(renderEvidence).toHaveBeenCalledTimes(3)
  await writeFile(join(directory, source.name), 'replaced')
  await expect(load(2)).rejects.toThrow('换版')
})

it('并发保存只允许一份成功，越界或遮挡位置不能导出', async () => {
  const sheet = await load()
  const marks = sheet.marks.map((mark, i) => i ? mark : { ...mark, center: { x: 0, y: .5 } })
  expect(sourceLayout({ ...sheet, marks }).conflict).toBe(0)
  const save = () => call('source-balloon-save', { revision: 0, marks })
  const results = await Promise.allSettled([save(), save()])
  expect(results.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected'])
  await expect(call('source-balloon-export', { revision: 1 })).rejects.toThrow('越界')
  await expect(call('source-balloon-export', { revision: 2 })).rejects.toThrow('草稿已变化')
})

it('优先落在原图空白处，手工移动造成的引线交叉需要重新调整', async () => {
  const sheet = await load()
  const mark = sheet.marks[0]!
  const marks = [{ ...mark, x: .5, y: .5 }]
  const ink = ('1'.repeat(128) + '0'.repeat(128)).repeat(256)
  const layout = sourceLayout({ ...sheet, marks, ink })
  expect(layout.rows[0]!.center.x).toBeGreaterThan(sheet.image.width / 2)
  // A clean bubble position across a printed table border loses to a clear leader.
  const border = ('0'.repeat(123) + '11' + '0'.repeat(131)).repeat(256)
  const clear = sourceLayout({ ...sheet, marks, ink: border })
  expect(clear.rows[0]!.center.x).toBeGreaterThanOrEqual(sheet.image.width / 2)
  const crossed = [
    { ...mark, x: .4, y: .4, center: { x: .6, y: .6 } },
    { ...mark, x: .4, y: .6, center: { x: .6, y: .4 } },
  ]
  expect(sourceLayout({ ...sheet, marks: crossed }).conflict).toBe(0)
})

it('原图文字框随页面旋转，删除相邻编号后仍避开图上的数字，旧稿仍用原始基线坐标', async () => {
  const printed = [
    { x: .45, y: .5, text: '200', bounds: { left: .45, top: .48, right: .49, bottom: .5 } },
    { x: .45, y: .53, text: '160', bounds: { left: .45, top: .51, right: .49, bottom: .53 } },
  ]
  vi.mocked(renderEvidence).mockResolvedValueOnce(Buffer.from(JSON.stringify({
    items: printed, pages: 1, method: 'text', incomplete: false, sideways: true,
  })))
  const page = await load()
  expect(page.readings).toHaveLength(2)
  const mark = page.marks[0]!
  expect(mark).not.toHaveProperty('bounds')
  const revision = { revision: 0, marks: [{ ...mark, text: '200.0', center: { x: .47, y: .64 } }] }
  await call('source-balloon-save', revision)
  const saved = await load()
  const blocked = sourceLayout(saved)
  expect(blocked.conflict).toBe(0)
  expect(blocked.rows[0]!.anchor.x).toBeCloseTo(.49 * 2000)
  expect(blocked.rows[0]!.anchor.y).toBeCloseTo(.53 * 1400)
  await expect(call('source-balloon-export', { revision: 1 })).rejects.toThrow('遮挡')
  const placed = sourceLayout({ ...saved, marks: [mark] })
  expect(placed.conflict).toBe(-1)
  const { anchor, dotRadius } = placed.rows[0]!
  const tip = placed.tipFor(0, { x: anchor.x, y: anchor.y + 150 })
  expect(tip.y - dotRadius).toBeGreaterThan(.55 * 1400)
  expect(tip.x).toBeCloseTo(anchor.x)
})

it('旧版按原次序恢复，删掉首尾后保留中间编号，停用号无法挪给另一处标注', async () => {
  const key = digest(JSON.stringify([owner, source.sessionId, digest(pdf), 1]))
  const legacy = items.map(row => ({ ...row, original: row.text, checked: false }))
  await writeFile(join(directory, key + '.json'), JSON.stringify({ revision: 2, marks: legacy }))
  const loaded = await load()
  expect(loaded.marks.map(mark => mark.serial)).toEqual([1, 2, 3, 4, 5, 6, 7])
  const retained = loaded.marks.slice(1, -1)
  await call('source-balloon-save', { revision: 2, marks: retained })
  const saved = await load()
  expect(sourceLayout(saved).rows.map(row => row.number)).toEqual(['02', '03', '04', '05', '06'])
  expect(issuedNumber(saved.marks, saved.lastNumber)).toBe(7)
  const manual = { x: .7, y: .65, original: null, text: 'M10', checked: false }
  for (const serial of [1, 7]) {
    await expect(call('source-balloon-save', {
      revision: 3, marks: [...retained, { ...manual, serial }],
    })).rejects.toThrow('编号不符')
  }
  await call('source-balloon-save', { revision: 3, marks: [...retained, { ...manual, serial: 8 }] })
  expect((await load()).marks.at(-1)?.serial).toBe(8)
})

it('同张图上小表格的端点留在行内，大视图标注保留清晰端点', () => {
  const image = { width: 2400, height: 1698, data: 'iVBORw0KGgoAAA==' }
  const readings = [6, 18].map((height, index) => ({
    x: .2 + index * .4, y: .5,
    bounds: { left: .19 + index * .4, right: .21 + index * .4,
      top: .5 - height / (image.height * 2), bottom: .5 + height / (image.height * 2) },
  }))
  const marks = readings.map(({ x, y }) => ({
    x, y, text: '160', original: '160', checked: false, center: { x, y: .6 },
  }))
  const { rows, conflict } = sourceLayout({ image, marks, readings, sideways: false })
  expect(conflict).toBe(-1)
  const small = rows[0]!
  expect(small.tip.y - small.dotRadius).toBeGreaterThan(image.height / 2 + 3)
  expect(small.tip.y + small.dotRadius).toBeLessThan(image.height / 2 + 7.5)
  expect(rows[1]!.dotRadius).toBeGreaterThan(small.dotRadius)
})

it('同值待人工确认，合并后的 SVG 与 Excel 共享页码、修订、主特性和原文', async () => {
  const { marks } = await load()
  const first = { ...marks[0]!, text: '200' }
  const ref = { ...marks[1]!, text: '∅200', serial: 2 }
  expect(sameReading('L 200', '∅200')).toBe(false)
  expect(sameReading('200', '∅200')).toBe(true)
  await call('source-balloon-save', { revision: 0, marks: [first, ref, marks[2]] })
  expect((await load()).marks).toHaveLength(3)
  const combined = [{ ...first, references: [ref] }, marks[2]]
  await expect(call('source-balloon-save', { revision: 1, marks: [...combined, ref] })).rejects.toThrow()
  await expect(call('source-balloon-save', {
    revision: 1, marks: [{ ...first, references: [{ ...ref, text: '∅160' }] }],
  })).rejects.toThrow()
  await call('source-balloon-save', { revision: 1, marks: combined })
  await call('source-balloon-export', { revision: 2 })
  const svg = await readFile(join(directory, 'J41W & DN80-气泡草稿-P1.svg'), 'utf8')
  expect(svg.match(/id="P1-\d+"/gu)).toEqual(['id="P1-01"', 'id="P1-03"'])
  expect(svg).toContain('关联标注 02')
  const exportSheet = () => call('source-balloon-export', { format: 'xlsx', revision: 2 })
  await expect(exportSheet()).rejects.toThrow('Excel 检验表输出不完整')
  const sources = [first, ref].map(({ serial, ...mark }) => ({ number: String(serial).padStart(2, '0'), ...mark }))
  expect(renderEvidence).toHaveBeenLastCalledWith('test', join(directory, source.name), digest(pdf), 'cad_source_xlsx.py', {
    name: source.name, sha256: digest(pdf), page: 1, revision: 2,
    rows: [
      { number: '01', id: 'P1-01', text: '200', original: 'L 310', references: ['02 ∅200（D 200）'], checked: false, sources },
      { number: '03', id: 'P1-03', text: 'D1 160', original: 'D1 160', references: [], checked: false },
    ],
  })
  await call('source-balloon-save', { revision: 2, marks: [first, ref, marks[2]] })
  await expect(exportSheet()).rejects.toThrow('草稿已变化')
  expect((await load()).marks[1]).toEqual(ref)
})

it('已核对的孔组关联多个测点，重启后按同一修订导出，原始小数与单边限保留', async () => {
  const { marks } = await load()
  const plan = {
    name: '法兰孔径', point: '入口孔', unit: 'mm', count: 8, instrument: '内径量表',
    lowerLimit: '+18.000', toleranceSource: '检验卡 02 第三条',
  }
  const updated = marks.map(row => row.serial === 7 ? { ...row, inspection: plan, checked: true } : row)
  await call('source-balloon-save', { revision: 0, marks: updated })
  cache = {}
  const saved = await load()
  expect(saved.marks).toEqual(updated)
  expect(saved.revision).toBe(1)
  await call('source-balloon-export', { revision: 1 })
  const svg = await readFile(join(directory, 'J41W & DN80-气泡草稿-P1.svg'), 'utf8')
  expect(svg).toContain('P1-07　测点 8 个')
  expect(svg.match(/<line /gu)).toHaveLength(7)
  await expect(call('source-balloon-export', { revision: 1, format: 'xlsx' })).rejects.toThrow('Excel 检验表输出不完整')
  const request = vi.mocked(renderEvidence).mock.lastCall?.[4]
  expect(request).toMatchObject({ revision: 1 })
  expect(request).toHaveProperty('rows.6', {
    id: 'P1-07', number: '07', checked: true, references: [], text: 'Z-d 8-18', original: 'Z-d 8-18', inspection: plan,
  })
  await call('source-balloon-save', { revision: 1, marks })
  expect((await load()).marks[6]).not.toHaveProperty('inspection')
  await expect(call('source-balloon-export', { revision: 1, format: 'xlsx' })).rejects.toThrow('草稿已变化')
})

it('原件候选孔组仅作参考，按确认顺序保存坐标，横置 SVG 与 Excel 同号同源', async () => {
  const ring = [{ x: .25, y: .5 }, { x: .5, y: .25 }, { x: .75, y: .5 }, { x: .5, y: .75 }]
  const holeRings = [ring]
  vi.mocked(renderEvidence).mockResolvedValue(Buffer.from(JSON.stringify({
    items: [{ text: '4×Ø18', x: .2, y: .1 }], holeRings, pages: 1, method: 'text', incomplete: false, sideways: true,
  })))
  const sheet = await load()
  expect(sheet.holeRings).toEqual(holeRings)
  expect(sheet.marks[0]?.inspection).toBeUndefined()
  const plan = { name: '孔径', unit: 'mm', point: '孔', count: 4 }
  const save = (locations: unknown) => call('source-balloon-save', { revision: 0, marks: [
    { ...sheet.marks[0], checked: true, inspection: { ...plan, locations } },
  ] })
  for (const invalid of [ring.slice(1), [...ring.slice(1), ring[1]], [...ring.slice(1), { x: 1.5, y: .1 }]]) {
    await expect(save(invalid)).rejects.toThrow()
  }
  const locations = ring.toReversed()
  await save(locations)
  cache = {}
  expect((await load()).marks[0]?.inspection?.locations).toEqual(locations)
  await call('source-balloon-export', { revision: 1 })
  const svg = await readFile(join(directory, 'J41W & DN80-气泡草稿-P1.svg'), 'utf8')
  expect(svg).toContain('id="P1-01-01" data-x="0.5" data-y="0.75"')
  expect(svg).toContain('cx="1500" cy="700"')
  await expect(call('source-balloon-export', { revision: 1, format: 'xlsx' })).rejects.toThrow('Excel 检验表输出不完整')
  expect(vi.mocked(renderEvidence).mock.lastCall?.[4]).toHaveProperty('rows.0.inspection.locations', locations)
})

it('保存前拒绝未核对、越限、无依据及藏在关联标注中的测点，极限尺寸用十进制比较', async () => {
  const mark = (await load()).marks[0]!
  const plan = { name: '阀体长度', unit: 'mm', point: '端面', count: 1 }
  const checked = { ...mark, inspection: plan, checked: true }
  const submit = (marks: unknown[]) => call('source-balloon-save', { revision: 0, marks })
  await expect(submit([{ ...checked, checked: false }])).rejects.toThrow('核对')
  for (const invalid of [
    { count: 1.5 }, { count: 201 }, { count: 0 }, { unit: 'cm' }, { point: ' ' }, { instrument: 'A\nB' },
    { lowerLimit: '300.00' }, { toleranceSource: '只有依据' }, { upperLimit: '1e3', toleranceSource: '图示' },
    { lowerLimit: '310.000000000002', upperLimit: '310.000000000001', toleranceSource: '图示' },
  ]) {
    await expect(submit([{ ...checked, inspection: { ...plan, ...invalid } }])).rejects.toThrow()
  }
  await expect(submit([{ ...mark, references: [{ ...checked, serial: 2 }] }])).rejects.toThrow()
  const excessive = Array.from({ length: 11 }, (_, i) => ({
    ...checked, serial: i + 1, inspection: { ...plan, count: 200 },
  }))
  await expect(submit(excessive)).rejects.toThrow('测点总数')
  expect((await load()).revision).toBe(0)
  await submit([{ ...checked, inspection: {
    ...plan, lowerLimit: '-0.012', upperLimit: '+0.002', toleranceSource: '图示',
  } }])
  expect((await load()).marks[0]?.inspection?.lowerLimit).toBe('-0.012')
})

it('手改尺寸的差异取自原件，删泡再重开仍允许保存并阻止两种导出', async () => {
  const overrides = [{ x: .2, y: .23, handle: '6D', shown: 250, expected: 180 }]
  vi.mocked(renderEvidence).mockResolvedValue(Buffer.from(JSON.stringify({
    pages: 1, method: 'text', incomplete: false, overrides,
    items: [{ ...items[0], text: '250' }, items[1]],
  })))
  const loaded = await load()
  expect(loaded.overrides).toEqual(overrides)
  const changes = { revision: 0, marks: loaded.marks.slice(1) }
  await expect(call('source-balloon-save', { ...changes, overrides: [] })).rejects.toThrow()
  await call('source-balloon-save', changes)
  cache = {}
  expect((await load()).overrides).toEqual(overrides)
  for (const format of ['svg', 'xlsx']) {
    await expect(call('source-balloon-export', { revision: 1, format })).rejects.toThrow('手改尺寸冲突')
  }
})
