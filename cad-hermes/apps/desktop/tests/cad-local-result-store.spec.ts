import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { CadLocalResultStore } from '../src/cad-local-result-store.ts'

it('recovers the DWG in its owning session with a legacy or DWG-only record', async () => {
  const root = await mkdtemp(join(tmpdir(), 'halv-local-result-'))
  try {
    const folder = await mkdtemp(join(root, 'HALV-CAD-'))
    const dwgPath = join(folder, 'drawing.dwg')
    const pdfPath = join(folder, 'drawing.pdf')
    await Promise.all([
      writeFile(dwgPath, 'AC1015'.padEnd(1200)),
      writeFile(pdfPath, '%PDF-1.7'.padEnd(1200)),
    ])
    const directory = join(root, 'results')
    const jobId = '2ab08a91-cd33-483e-a768-d720a8263c61'
    const summary = '已保留纸面比例，模型尺寸未校准。'
    await new CadLocalResultStore(directory, root).save('session/one', { jobId, dwgPath, pdfPath, summary })
    const recovered = new CadLocalResultStore(directory, root)
    expect(await recovered.read('session/two')).toBeUndefined()
    expect(await recovered.read('session/one')).toEqual({ jobId, dwgPath, pdfPath, summary })
    await recovered.save('session/one', { jobId, dwgPath, summary })
    expect(await new CadLocalResultStore(directory, root).read('session/one')).toEqual({ jobId, dwgPath, pdfPath, summary })
    await writeFile(pdfPath, 'invalid'.padEnd(1200))
    expect(await recovered.read('session/one')).toEqual({ jobId, dwgPath, summary })
    await recovered.save('session/one', { jobId, dwgPath, pdfPath, summary })
    await unlink(pdfPath)
    expect(await recovered.read('session/one')).toEqual({ jobId, dwgPath, summary })
    await recovered.save('session/one', { jobId, dwgPath, summary })
    expect(await recovered.read('session/one')).toEqual({ jobId, dwgPath, summary })
    await unlink(dwgPath)
    expect(await recovered.read('session/one')).toBeUndefined()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
