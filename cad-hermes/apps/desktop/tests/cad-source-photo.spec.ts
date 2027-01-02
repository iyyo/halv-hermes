import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { renderEvidence } from '../src/cad-precision-output.ts'
import { digest } from '../src/cad-precision-record.ts'
import { sourceBalloons, type SourcePreviewCache } from '../src/cad-source-balloon.ts'
import { sourcePage } from '../src/cad-source-balloon-contract.ts'
import { recognizeSourceWords } from '../src/cad-source-ocr.ts'
import { readScanLabels } from '../src/cad-source-scan-labels.ts'

vi.mock('../src/cad-precision-output.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/cad-precision-output.ts')>(), renderEvidence: vi.fn(),
}))
vi.mock('../src/cad-source-ocr.ts', () => ({ recognizeSourceWords: vi.fn() }))

const photo = { originalWidth: 3024, originalHeight: 4032, orientation: 6, deskew: -2.25 }
const image = { data: 'iVBORw0KGgoAAA==', width: 2048, height: 1560 }
const report = { method: 'scan', pages: 1, items: [], incomplete: false, photo, image }
const data = Buffer.alloc(1024 * 1024 + 1)
const upload = { name: '阀体端面.JPEG', id: 'sha256:' + digest(data), turn: 1 }
const read = vi.mocked(renderEvidence)
const recognize = vi.mocked(recognizeSourceWords)
let directory: string
let cache: SourcePreviewCache

function call(action: string, values: object = {}) {
  const { id, name } = upload
  return sourceBalloons({ action, sessionId: 'test', page: 1, id, name, ...values }, {
    directory, script: 'test', cache, owner: () => 'owner', choose: async title => join(directory, title),
    history: { read: async () => ({ drawings: [], uploads: [{ ...upload, path: join(directory, name) }] }) },
  })
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'halv-photo-'))
  await writeFile(join(directory, upload.name), data)
  cache = {}
  read.mockResolvedValue(Buffer.from(JSON.stringify(report)))
  recognize.mockResolvedValue({ sideways: false, lines: [[{ text: 'Ø18', left: .2, top: .4, right: .25, bottom: .43 }]] })
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
  vi.clearAllMocks()
})

it('超过 1 MiB 的原件按校正图识别，保存和重开沿用字框、编号及 OCR 来源', async () => {
  const page = sourcePage.parse(await call('source-balloon-read'))
  expect(page).toMatchObject({ image, photo, marks: [{ text: 'Ø18', original: 'Ø18', serial: 1, checked: false }] })
  expect(recognize).toHaveBeenCalledWith(Buffer.from(image.data, 'base64'))
  const marks = page.marks.map(mark => ({ ...mark, text: 'Ø16', checked: true }))
  await call('source-balloon-save', { revision: 0, marks, scan: page.scan })
  cache = {}
  expect(await call('source-balloon-read')).toMatchObject({ revision: 1, marks, photo, readings: page.readings })
  expect(recognize).toHaveBeenCalledTimes(1)
  await call('source-balloon-export', { revision: 1 })
  const svg = await readFile(join(directory, '阀体端面-气泡草稿-P1.svg'), 'utf8')
  expect(svg).toContain('图纸照片')
  expect(svg).toContain('OCR Ø18')
  expect(svg).toContain('Ø16')
  expect(svg).toContain(image.data)
})

it('同名换版、非本会话附件、无效页码或解析方法不符时拒绝识别', async () => {
  await expect(call('source-balloon-read', { page: 2 })).rejects.toThrow('只有一页')
  await expect(call('source-balloon-read', { name: '其他.png' })).rejects.toThrow('找不到原件')
  expect(read).not.toHaveBeenCalled()
  read.mockResolvedValueOnce(Buffer.from(JSON.stringify({ ...report, method: 'text' })))
  await expect(call('source-balloon-read')).rejects.toThrow('格式不符')
  await writeFile(join(directory, upload.name), Buffer.from('changed'))
  await expect(call('source-balloon-read')).rejects.toThrow('换版')
  expect(recognize).not.toHaveBeenCalled()
})

it('阻止伪造照片尺寸和校正信息，手工补标重开时还要核对校正角度', async () => {
  const entry = { x: .5, y: .3, serial: 1, text: '18', original: null, checked: true }
  const draft = { revision: 0, marks: [entry] }
  await expect(call('source-balloon-save', { ...draft, photo })).rejects.toThrow()
  await expect(call('source-balloon-save', { revision: 0, marks: [{ ...entry, original: '18' }] })).rejects.toThrow()
  recognize.mockRejectedValueOnce(new Error('offline'))
  await call('source-balloon-save', draft)
  cache = {}
  read.mockResolvedValueOnce(Buffer.from(JSON.stringify({ ...report, photo: { ...photo, deskew: 0 } })))
  await expect(call('source-balloon-read')).rejects.toThrow('校正方式已变化')
  expect(await call('source-balloon-read')).toMatchObject({ marks: [entry], suggestions: [{ text: 'Ø18', serial: 2 }] })
})

it('旧预览即使与文件同名也不能冒充原图', async () => {
  const { id, name } = upload
  const preview = { ...upload, path: join(directory, name), imageSource: 'preview' as const }
  await expect(sourceBalloons({ action: 'source-balloon-read', sessionId: 'test', page: 1, id, name }, {
    directory, script: 'test', owner: () => 'owner', choose: async () => undefined,
    history: { read: async () => ({ drawings: [], uploads: [preview] }) },
  })).rejects.toThrow('重新添加图纸')
  expect(read).not.toHaveBeenCalled()
})

it('直径符号只按独立字形和完整字符数复位，拒绝缺字、截断与错误的孔数前缀', async () => {
  const values = ['200', '8-18', '20', '4200', '82', '8+18', '4200']
  const diameter = [{ index: 0, count: 4 }, { index: 2, count: 5 }]
  const cells = values.map((_, i) => {
    const slot = { left: i / 8, top: .2, right: i / 8 + .1, bottom: .6 }
    return { slot, bounds: slot, diameter: i === 6 ? undefined : diameter[i === 1 || i === 5 ? 1 : 0] }
  })
  recognize.mockResolvedValueOnce({ sideways: false, lines: [values.map((text, i) => ({ ...cells[i]!.slot, text }))] })
  const result = await readScanLabels({ cells, data: image.data })
  expect(result?.items.map(item => item.text)).toEqual(['Ø200', '8-Ø18', '4200'])
  expect(result?.incomplete).toBe(true)
})
