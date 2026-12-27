import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { CadLocalResultStore } from '../src/cad-local-result-store.ts'

it('reopens specific jobs after restart and recovers older CAD outputs only in their owning session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'halv-history-'))
  try {
    const directory = join(root, 'results')
    const drawing = async (turn: number) => {
      const folder = await mkdtemp(join(root, 'HALV-CAD-'))
      const dwgPath = join(folder, '同名图纸.dwg')
      const pdfPath = join(folder, '同名图纸.pdf')
      await writeFile(dwgPath, 'AC1032'.padEnd(1200))
      await writeFile(pdfPath, '%PDF-1.7'.padEnd(1200))
      return { turn, dwgPath, pdfPath }
    }
    const [first, second, third] = await Promise.all([drawing(1), drawing(2), drawing(3)])
    const store = new CadLocalResultStore(directory, root)
    const jobId = randomUUID()
    await store.save('one', { jobId, dwgPath: second.dwgPath, summary: 'second' })
    await store.save('one', { jobId: randomUUID(), dwgPath: third.dwgPath, pdfPath: third.pdfPath, summary: 'third' })
    const restarted = new CadLocalResultStore(directory, root)
    const list = await restarted.list('one', [first, second, third])
    expect(list.map(row => row.turn)).toEqual([1, 2, 3])
    expect(list[1]?.hasPdf).toBe(true)
    expect((await restarted.read('one', list[0]?.jobId))?.dwgPath).toBe(first.dwgPath)
    expect((await restarted.read('one', jobId))?.pdfPath).toBe(second.pdfPath)
    expect((await restarted.read('one'))?.dwgPath).toBe(third.dwgPath)
    expect(await restarted.read('two', list[0]?.jobId)).toBeUndefined()
    await rm(first.dwgPath)
    expect(await restarted.read('one', list[0]?.jobId)).toBeUndefined()
    expect((await restarted.read('one', jobId))?.pdfPath).toBe(second.pdfPath)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
