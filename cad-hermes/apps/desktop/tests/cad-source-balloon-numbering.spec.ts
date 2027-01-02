import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { digest } from '../src/cad-precision-record.ts'
import { sourceBalloons } from '../src/cad-source-balloon.ts'
import { sourceDraft, sourcePage } from '../src/cad-source-balloon-contract.ts'

vi.mock('../src/cad-precision-output.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/cad-precision-output.ts')>(),
  renderEvidence: async () => Buffer.from(JSON.stringify({
    method: 'cad', pages: 1, incomplete: false, items: [],
    image: { width: 1400, height: 900, data: 'iVBORw0KGgoAAA==' },
  })),
}))

const file = Buffer.from('source drawing')
const source = { sessionId: 'views', page: 1, name: 'valve.dxf', id: 'sha256:' + digest(file) }
const key = digest(JSON.stringify(['owner', source.sessionId, digest(file), source.page]))
const front = { x: .2, y: .3, original: '200', text: '200', checked: false }
const side = { ...front, x: .7, center: { x: .75, y: .4 } }
const manual = { ...front, original: null, y: .8 }
let directory: string
let path: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'halv-source-numbering-'))
  path = join(directory, key + '.json')
  await writeFile(join(directory, source.name), file)
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

const call = (action: string, data: object = {}) => sourceBalloons({ ...source, action, ...data }, {
  directory, script: 'test', owner: () => 'owner', choose: async () => undefined,
  history: { read: async () => ({
    drawings: [], uploads: [{ ...source, turn: 1, path: join(directory, source.name) }],
  }) },
})
const reopen = async () => sourcePage.parse(await call('source-balloon-read'))
const save = async (revision: number, marks: object[]) =>
  sourceDraft.parse(await call('source-balloon-save', { revision, marks }))

it('旧稿优先保留显式编号和可用的原序号，冲突及缺号的关联标注从已发号之后续编', async () => {
  const ref = { ...side, serial: 1 }
  const legacy = JSON.stringify({
    revision: 3, lastNumber: 7, marks: [
      { ...front, references: [ref, manual] }, { ...front, y: .5 }, { ...front, y: .6, serial: 6 },
    ],
  })
  await writeFile(path, legacy)
  const sheet = await reopen()
  expect(sheet.marks.map(mark => mark.serial)).toEqual([8, 2, 6])
  expect(sheet.marks[0]?.references).toEqual([ref, { ...manual, serial: 9 }])
  expect((await reopen()).marks).toEqual(sheet.marks)
  expect(await readFile(path, 'utf8')).toBe(legacy)
  await save(3, sheet.marks)
  expect(sourceDraft.parse(JSON.parse(await readFile(path, 'utf8'))).marks).toEqual(sheet.marks)
  expect((await reopen()).marks).toEqual(sheet.marks)
})

it('同值异位标注合并、补标、拆分和重排时，缺号按原位置与原文恢复，移除的最高号不复用', async () => {
  const ref = { ...side, serial: 8 }
  await save(0, [{ ...front, serial: 3 }, ref])
  const merged = await save(1, [{ ...front, references: [side] }])
  expect(merged.marks).toEqual([{ ...front, serial: 3, references: [ref] }])
  const reopened = await reopen()
  expect(reopened.marks).toEqual(merged.marks)
  const added = await save(2, [...reopened.marks, manual])
  expect(added.marks).toEqual([...merged.marks, { ...manual, serial: 9 }])
  expect((await reopen()).marks).toEqual(added.marks)
  const split = await save(3, [side, { ...front, text: '201' }])
  expect(split).toEqual({ revision: 4, lastNumber: 9, marks: [ref, { ...front, text: '201', serial: 3 }] })
  const sheet = await reopen()
  expect(sheet.lastNumber).toBe(9)
  await save(4, [...sheet.marks, { ...manual, x: .5 }])
  expect((await reopen()).marks.map(mark => mark.serial)).toEqual([8, 3, 10])
})

it('同一位置与原文对应多个历史编号时拒绝猜号', async () => {
  const marks = [{ ...front, serial: 1 }, { ...front, serial: 4 }]
  await save(0, marks)
  await expect(save(1, [front])).rejects.toThrow('对应多个编号')
  expect((await reopen()).marks).toEqual(marks)
})

it('重复的显式编号、调换来源或重编原标注均拒绝保存，保留原修订', async () => {
  const main = { ...front, serial: 1 }
  const ref = { ...side, serial: 2 }
  const merged = { ...main, references: [ref] }
  await save(0, [merged])
  const before = await readFile(path, 'utf8')
  for (const invalid of [
    [main, { ...side, serial: 1 }], [merged, ref], [{ ...main, references: [ref, ref] }],
    [{ ...main, references: [{ ...ref, x: .4 }] }], [main, { ...ref, serial: 3 }],
  ]) {
    await expect(save(1, invalid)).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe(before)
  }
  expect((await reopen()).marks).toEqual([merged])
})

it('旧稿显式重号时阻止读取和覆盖，编号用尽时拒绝补标', async () => {
  const duplicate = JSON.stringify({ revision: 1, marks: [
    { ...front, serial: 2, references: [{ ...side, serial: 2 }] },
  ] })
  await writeFile(path, duplicate)
  await expect(reopen()).rejects.toThrow('读取气泡草稿失败')
  await expect(save(1, [front])).rejects.toThrow('读取气泡草稿失败')
  expect(await readFile(path, 'utf8')).toBe(duplicate)
  await writeFile(path, JSON.stringify({ revision: 1, marks: [], lastNumber: 9999 }))
  await expect(save(1, [manual])).rejects.toThrow()
  expect((await reopen()).lastNumber).toBe(9999)
})
