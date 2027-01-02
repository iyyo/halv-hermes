import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { renderEvidence } from '../src/cad-precision-output.ts'
import { digest } from '../src/cad-precision-record.ts'
import { sourceBalloons } from '../src/cad-source-balloon.ts'
import { sourceDraft, sourceLayout, sourcePage, type SourceMark } from '../src/cad-source-balloon-contract.ts'

vi.mock('../src/cad-precision-output.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/cad-precision-output.ts')>(), renderEvidence: vi.fn(),
}))

const bytes = Buffer.from('valve views')
const source = { sessionId: 'locks', page: 1, name: 'valve.dxf', id: 'sha256:' + digest(bytes) }
const image = { width: 1600, height: 1000, data: 'iVBORw0KGgoAAA==' }
const front = { x: .5, y: .5, text: '200', original: '200', checked: false }
const side = { ...front, x: .25, y: .25 }
const preview = {
  image, items: [front, side].map(({ x, y, text }) => ({ x, y, text })),
  method: 'cad', pages: 1, incomplete: false,
}
let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'halv-source-locks-'))
  await writeFile(join(directory, source.name), bytes)
  vi.mocked(renderEvidence).mockResolvedValue(Buffer.from(JSON.stringify(preview)))
  return () => rm(directory, { recursive: true, force: true })
})

const call = (action: string, data: object = {}) => sourceBalloons({ ...source, action, ...data }, {
  directory, script: 'test', owner: () => 'owner', choose: async () => undefined,
  history: { read: async () => ({
    drawings: [], uploads: [{ ...source, turn: 1, path: join(directory, source.name) }],
  }) },
})
const reopen = async () => sourcePage.parse(await call('source-balloon-read'))

async function saveAndReopen(revision: number, marks: SourceMark[]) {
  const saved = sourceDraft.parse(await call('source-balloon-save', { revision, marks }))
  const sheet = await reopen()
  expect(sheet.revision).toBe(revision + 1)
  expect(sheet.marks).toStrictEqual(JSON.parse(JSON.stringify(saved.marks)))
  return sheet
}

it.each([false, true])('拖动后排在前面的自动项让位，调序和两次重开保留手动圆心，横置 %s', async (sideways) => {
  vi.mocked(renderEvidence).mockResolvedValue(Buffer.from(JSON.stringify({ ...preview, sideways })))
  const sheet = await reopen()
  const initial = sourceLayout(sheet)
  const target = initial.rows[0]?.center
  expect.assert(target)
  const center = initial.original(target)
  const moved = sheet.marks.map(mark => mark.serial === 2 ? { ...mark, center } : mark)
  const adjusted = sourceLayout({ ...sheet, marks: moved })
  expect(adjusted.conflicts).toEqual([])
  expect(adjusted.rows[0]?.center).not.toEqual(target)
  expect(adjusted.rows[1]?.center.x).toBeCloseTo(target.x, 10)
  expect(adjusted.rows[1]?.center.y).toBeCloseTo(target.y, 10)
  const saved = await saveAndReopen(0, moved)
  expect(sourceLayout(saved).rows).toEqual(adjusted.rows)
  const reordered = await saveAndReopen(1, saved.marks.toReversed())
  expect(reordered.marks[0]).toMatchObject({ serial: 2, center })
  expect(reordered.marks[1]?.center).toBeUndefined()
  expect(sourceLayout(reordered).rows[0]).toEqual(adjusted.rows[1])
})

it('旧稿主标注和关联标注均缺号，移动主气泡后拆分再合并，各自恢复锁定位置', async () => {
  const key = digest(JSON.stringify(['owner', source.sessionId, digest(bytes), source.page]))
  const main = { ...front, center: { x: .6, y: .47 } }
  const linked = { ...side, center: { x: .18, y: .3 } }
  const legacy = { revision: 3, marks: [{ ...main, references: [linked] }] }
  await writeFile(join(directory, key + '.json'), JSON.stringify(legacy))
  const sheet = await reopen()
  expect(sheet.marks).toEqual([{ ...main, serial: 1, references: [{ ...linked, serial: 2 }] }])
  const center = { x: .72, y: .625 }
  const moved = await saveAndReopen(3, sheet.marks.map(row => ({ ...row, center })))
  const primary = moved.marks[0]
  const ref = primary?.references?.[0]
  expect.assert(primary && ref)
  const split = await saveAndReopen(4, [ref, { ...primary, references: undefined }])
  expect(sourceLayout(split).rows.map(row => [row.number, row.center])).toEqual([
    ['02', { x: 288, y: 300 }], ['01', { x: 1152, y: 625 }],
  ])
  const [restoredSide, restoredFront] = split.marks
  expect.assert(restoredFront && restoredSide?.serial)
  const merged = await saveAndReopen(5, [{ ...restoredFront, references: [{ ...restoredSide, serial: restoredSide.serial }] }])
  expect(merged.marks).toEqual([{ ...main, center, serial: 1, references: [{ ...linked, serial: 2 }] }])
})

it('重叠位置随草稿保留，恢复自动位置只解锁指定气泡', async () => {
  const center = { x: .45, y: .35 }
  const locked = await saveAndReopen(0, [{ ...front, center }, { ...side, center }])
  expect(sourceLayout(locked).conflicts).toEqual([0, 1])
  const changed = locked.marks.map(mark => mark.serial === 1 ? { ...mark, center: undefined } : mark)
  const unlocked = await saveAndReopen(1, changed)
  expect(unlocked.marks[0]?.center).toBeUndefined()
  expect(unlocked.marks[1]?.center).toEqual(center)
  const layout = sourceLayout(unlocked)
  expect(layout.rows[1]?.center).toEqual({ x: 720, y: 350 })
  expect(layout.conflicts).toEqual([])
})
