import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PrecisionStore } from '../src/cad-precision-store.ts'
import { digest } from '../src/cad-precision-record.ts'
import { sourceBalloons } from '../src/cad-source-balloon.ts'
import { sourcePage } from '../src/cad-source-balloon-contract.ts'

const reading = { text: '位置度 Ø0.2 A B', x: .4, y: .2 }
const group = { ...reading, group: 'G3', holes: [{ x: .2, y: .5 }, { x: .7, y: .5 }] }
const report = { sourceSha256: digest('A'), units: 4, dimensions: [], inserts: [], positionGroups: [group] }
const name = '法兰.dwg'
const sessionId = 'qa'
const id = 'sha256:' + report.sourceSha256
const request = { sessionId, id, name, page: 1, action: 'source-balloon-read' }

vi.mock('../src/cad-precision-output.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/cad-precision-output.ts')>(),
  renderEvidence: async () => Buffer.from(JSON.stringify({
    image: { data: 'iVBORw0KGgoAAA==', width: 1600, height: 1200 }, pages: 1, method: 'cad',
    incomplete: false, items: [reading], positionGroups: [group],
  })),
}))

let folder: string
let path: string
let account: string
let store: PrecisionStore
const owner = () => account
function options(turn = 1) {
  return {
    script: 'test', directory: folder, owner, precisionStore: store, choose: async () => undefined,
    history: { read: async () => ({ drawings: [], uploads: [{ name, id, path, turn }] }) },
  }
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'halv-positions-'))
  path = join(folder, name)
  account = 'owner'
  store = new PrecisionStore(folder, owner, vi.fn())
  await writeFile(path, 'A')
})
afterEach(async () => { await rm(folder, { recursive: true, force: true }) })

it('无冲突的手选原图可直接标泡，重开共享同一份附件草稿', async () => {
  const review = await store.capture(sessionId, account, report, path)
  const source = { ...request, precisionJobId: review?.jobId }
  const picker = { ...options(), history: { read: async () => ({ drawings: [], uploads: [] }) } }
  const reviews = await store.handle({ action: 'precision-list', sessionId })
  expect(reviews).toMatchObject([{ balloonSource: { id, name, groups: [group] } }])
  expect(JSON.stringify(reviews)).not.toContain('halv-positions-')
  const sheet = sourcePage.parse(await sourceBalloons(source, picker))
  expect(sheet.positionGroups).toEqual([group])
  const marks = sheet.marks.map(mark => ({ ...mark, checked: true }))
  await sourceBalloons({ ...source, action: 'source-balloon-save', revision: 0, marks }, picker)
  expect(await sourceBalloons(request, options())).toMatchObject({ revision: 1, marks })
  await writeFile(path, 'B')
  await expect(sourceBalloons(source, picker)).rejects.toThrow()
})

it('上传来源须核对原始轮次、会话、账号及同名文件摘要，失效后禁止回退到附件栏', async () => {
  const review = await store.capture(sessionId, account, report, path, undefined, undefined, undefined, 1)
  const source = { ...request, precisionJobId: review?.jobId }
  expect(await sourceBalloons(source, options())).toMatchObject({ positionGroups: [group] })
  await expect(sourceBalloons(source, options(2))).rejects.toThrow('找不到原件')
  for (const change of [{ sessionId: 'other' }, { id: 'sha256:' + digest('B') }, { name: '另一张.dwg' }]) {
    await expect(sourceBalloons({ ...source, ...change }, options())).rejects.toThrow('重新读图')
  }
  account = 'other'
  await expect(sourceBalloons(source, options())).rejects.toThrow('重新读图')
  account = 'owner'
  await store.capture(sessionId, account, { ...report, positionGroups: [] }, path)
  await expect(sourceBalloons(source, options())).rejects.toThrow('重新读图')
})
