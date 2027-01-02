import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { renderEvidence } from '../src/cad-precision-output.ts'
import { digest } from '../src/cad-precision-record.ts'
import { sourceBalloons, type SourcePreviewCache } from '../src/cad-source-balloon.ts'
import { sourceDraft, sourcePage } from '../src/cad-source-balloon-contract.ts'
import { recognizeSourceWords } from '../src/cad-source-ocr.ts'

vi.mock('../src/cad-precision-output.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/cad-precision-output.ts')>(), renderEvidence: vi.fn(),
}))
vi.mock('../src/cad-precision-image.ts', () => ({
  precisionImage: async () => ({ width: 1600, height: 1000, data: 'iVBORw0KGgoAAA==' }),
}))
vi.mock('../src/cad-source-ocr.ts', () => ({ recognizeSourceWords: vi.fn() }))

const file = Buffer.from('%PDF-1.7 vector')
const source = { sessionId: 'recover', page: 1, id: 'sha256:' + digest(file) }
const image = { width: 1600, height: 1000, data: 'iVBORw0KGgoAAA==' }
const bounds = { left: .12, right: .29, top: .25, bottom: .33 }
const position = { x: .2, y: .3, text: '位置度 Ø0.08 B A' }
const groups = [{ ...position, group: 'G2', holes: [{ x: .7, y: .3 }, { x: .3, y: .7 }] }]
const pitch = { x: .5, y: .5, text: 'PCD Ø150' }
const other = { ...pitch, x: .85 }
const items = [{ ...position, bounds }, pitch, other]
const manual = { x: .14, y: .28, original: null, text: '手工核对', serial: 4, checked: true, center: { x: .1, y: .6 } }
let directory: string
let path: string
let cache: SourcePreviewCache
let name: string

function preview(method = 'cad', readings: object[] = items) {
  name = method === 'cad' ? 'part.dwg' : 'part.pdf'
  vi.mocked(renderEvidence).mockResolvedValue(Buffer.from(JSON.stringify({
    image, method, pages: 1, incomplete: false, items: readings, positionGroups: groups,
  })))
  cache = {}
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'halv-source-recover-'))
  path = join(directory, digest(JSON.stringify(['owner', source.sessionId, digest(file), 1])) + '.json')
  await writeFile(join(directory, 'part.dwg'), file)
  await writeFile(join(directory, 'part.pdf'), file)
  preview()
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
  vi.clearAllMocks()
})

function call(action: string, data: object = {}) {
  return sourceBalloons({ ...source, name, action, ...data }, {
    directory, cache, script: 'test', owner: () => 'owner', choose: async () => undefined,
    history: { read: async () => ({
      drawings: [], uploads: [{ ...source, name, turn: 1, path: join(directory, name) }],
    }) },
  })
}

async function reopen() {
  const result = await call('source-balloon-read')
  expect(result).not.toHaveProperty('removed')
  expect(result).not.toHaveProperty('pendingScan')
  return sourcePage.parse(result)
}

async function save(revision: number, marks: object[], extra: object = {}) {
  const receipt = await call('source-balloon-save', { revision, marks, ...extra })
  return sourceDraft.parse(receipt)
}

it.each(['cad', 'text', 'stroke'])('%s 旧空稿保留修订和停用号，确认补入后重开保留来源和孔组', async (method) => {
  preview(method)
  const legacy = JSON.stringify({ marks: [], revision: 3, lastNumber: 6 })
  await writeFile(path, legacy)
  const page = await reopen()
  expect(page.marks).toEqual([])
  expect(page.positionGroups).toEqual(groups)
  expect(page.suggestions).toEqual([position, pitch, other].map((item, index) => ({
    ...item, original: item.text, serial: index + 7, checked: false,
  })))
  expect((await reopen()).suggestions).toEqual(page.suggestions)
  expect(await readFile(path, 'utf8')).toBe(legacy)
  const marks = page.suggestions!.map((item, index) => index ? item : { ...item, text: '人工复核', checked: true })
  cache = {}
  expect(await save(3, marks)).toEqual({ revision: 4, marks })
  const saved = await reopen()
  expect(saved.marks).toEqual(marks)
  expect(saved.suggestions).toBeUndefined()
  expect(saved.positionGroups).toEqual(groups)
})

it('手工框内占位、改过读数的原标注和关联项均去重，同值异位仍可补入', async () => {
  const ref = { ...pitch, original: pitch.text, text: '200', serial: 8, checked: false }
  const primary = { ...ref, x: .6, serial: 2, references: [ref] }
  const marks = [manual, primary]
  await writeFile(path, JSON.stringify({ marks, revision: 1 }))
  const page = await reopen()
  expect(page.marks).toEqual(marks)
  expect(page.suggestions).toEqual([{ ...other, original: other.text, serial: 9, checked: false }])
  const edited = { ...manual, text: '复核调整', checked: false }
  await save(1, [edited])
  cache = {}
  expect((await reopen()).suggestions).toEqual(page.suggestions)
  await save(2, [edited, ...page.suggestions!])
  expect((await reopen()).marks).toEqual([edited, ...page.suggestions!])
})

it('初次保存前删项、保存后删空、后来新增识别项分别处理，内部证据不进入读写协议', async () => {
  const first = await reopen()
  await save(0, first.marks.slice(0, 1), { lastNumber: 3 })
  expect((await reopen()).suggestions).toBeUndefined()
  const cleared = await save(1, [])
  expect(cleared).toEqual({ revision: 2, marks: [], lastNumber: 3 })
  expect(JSON.parse(await readFile(path, 'utf8'))).toHaveProperty('removed.length', 3)
  preview('cad', [other, { ...position, bounds }, pitch, { ...pitch, y: .9 }])
  const next = await reopen()
  expect(next.suggestions).toEqual([{ ...pitch, y: .9, original: pitch.text, serial: 4, checked: false }])
  await expect(save(2, [], { removed: [] })).rejects.toThrow()
  await expect(save(2, [], { pendingScan: true })).rejects.toThrow()
  await save(2, next.suggestions!)
  await save(3, [])
  cache = {}
  expect((await reopen()).suggestions).toBeUndefined()
})

it('刚补入即删掉部分候选，后续重开不再建议，新增手动标注继续发号', async () => {
  await writeFile(path, JSON.stringify({ revision: 1, marks: [] }))
  const page = await reopen()
  await save(1, page.suggestions!.slice(0, 1), { lastNumber: 3 })
  const second = await reopen()
  expect(second.suggestions).toBeUndefined()
  expect(second.lastNumber).toBe(3)
  await save(2, [...second.marks, { ...manual, x: .9 }])
  expect((await reopen()).marks.at(-1)).toEqual({ ...manual, x: .9 })
})

it('整批补入后保存前全部移除，已发号上限和删除记录随修订一起保存', async () => {
  await writeFile(path, JSON.stringify({ revision: 1, marks: [manual] }))
  const page = await reopen()
  expect(page.suggestions?.map(item => item.serial)).toEqual([5, 6])
  await save(1, [manual], { lastNumber: 6 })
  cache = {}
  const saved = await reopen()
  expect(saved.suggestions).toBeUndefined()
  expect(saved.lastNumber).toBe(6)
  expect(saved.marks).toEqual([manual])
})

it('已发号上限与每页容量同时计入关联项', async () => {
  const references = Array.from({ length: 198 }, (_, index) => ({
    ...manual, serial: index + 5, x: .02, y: index / 200,
  }))
  const marks = [{ ...manual, references }]
  await writeFile(path, JSON.stringify({ revision: 1, marks }))
  expect((await reopen()).suggestions?.map(item => item.serial)).toEqual([203])
  await writeFile(path, JSON.stringify({ revision: 1, marks: [], lastNumber: 9998 }))
  expect((await reopen()).suggestions?.map(item => item.serial)).toEqual([9999])
  await writeFile(path, JSON.stringify({ revision: 1, marks: [], lastNumber: 9999 }))
  expect((await reopen()).suggestions).toBeUndefined()
})

it('未点补入时，核对、移动和新增手动编号不消耗原件候选', async () => {
  await writeFile(path, JSON.stringify({ revision: 1, marks: [manual] }))
  const page = await reopen()
  const moved = { ...manual, checked: false, center: { x: .38, y: .4 } }
  await save(1, [moved])
  expect((await reopen()).suggestions).toEqual(page.suggestions)
  await save(2, [moved, { ...manual, x: .99, serial: 5 }])
  expect((await reopen()).suggestions?.map(item => item.serial)).toEqual([6, 7])
})

it('拒绝伪造来源、指向、换号、缺号、关联项及过期修订，失败保留旧稿', async () => {
  const legacy = JSON.stringify({ revision: 1, marks: [manual] })
  await writeFile(path, legacy)
  const page = await reopen()
  const extra = page.suggestions![0]!
  for (const change of [{ original: '伪造' }, { x: .50001 }, { y: .51 }, { serial: 4 }, { serial: 6 }, { serial: undefined }]) {
    await expect(save(1, [manual, { ...extra, ...change }])).rejects.toThrow()
  }
  await expect(save(1, [{ ...manual, references: [{ ...extra, text: manual.text, original: '伪造' }] }])).rejects.toThrow()
  await expect(save(0, [manual, extra])).rejects.toThrow('已有更新')
  expect(await readFile(path, 'utf8')).toBe(legacy)
  preview('cad', [other, pitch])
  await expect(save(1, [manual, extra])).rejects.toThrow('手动补标')
  await writeFile(join(directory, name), '换版')
  await expect(save(1, [manual, extra])).rejects.toThrow('换版')
  expect(await readFile(path, 'utf8')).toBe(legacy)
})

it('旧扫描稿先保存手动修改，仍可在当前页或重开后补入冻结的 OCR 候选', async () => {
  preview('scan', [])
  await writeFile(path, JSON.stringify({ revision: 1, marks: [manual] }))
  vi.mocked(recognizeSourceWords).mockResolvedValue({ sideways: false, lines: [
    [{ text: 'Ø18', left: .5, right: .6, top: .55, bottom: .6 }],
  ] })
  const page = await reopen()
  expect(page.suggestions).toMatchObject([{ text: 'Ø18', serial: 5 }])
  const edited = { ...manual, text: '已更正' }
  await save(1, [edited], { scan: page.scan })
  cache = {}
  const restored = await reopen()
  expect(restored.suggestions).toEqual(page.suggestions)
  expect(restored.scan).toEqual(page.scan)
  expect(recognizeSourceWords).toHaveBeenCalledTimes(1)
  await save(2, [edited, ...page.suggestions!], { scan: page.scan })
  expect((await reopen()).suggestions).toBeUndefined()
  await save(3, [edited], { scan: page.scan })
  expect((await reopen()).suggestions).toBeUndefined()
})

it('旧 OCR 空快照升级为矢量 PDF，恢复候选仍由当前原图核验', async () => {
  const scan = { items: [], sideways: false, incomplete: false }
  await writeFile(path, JSON.stringify({ revision: 3, marks: [], scan }))
  preview('stroke')
  const page = await reopen()
  expect(page.suggestions).toHaveLength(3)
  await save(3, page.suggestions!, { scan })
  expect((await reopen()).suggestions).toBeUndefined()
})
