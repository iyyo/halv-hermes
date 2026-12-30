import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { PrecisionStore } from '../src/cad-precision-store.ts'

const sessionId = 'flange'
const list = { sessionId, action: 'precision-list' }
const raw = {
  sourceSha256: 'a'.repeat(64), units: 4, inserts: [],
  dimensions: ['PCD Ø180', '4×Ø18', 'PCD Ø216', '8×Ø10'].map((text, index) => {
    const value = Number(text.split('Ø')[1])
    return {
      handle: String(index + 1), insertPath: [], unit: 'drawing', status: '待核', nativeMeasurement: value,
      definitionMeasurement: value, circles: [], linearEdges: null,
      labels: [{ handle: `A${index}`, text, value: null }],
    }
  }),
}
const verified = { ...raw, dimensions: raw.dimensions.map(item => ({
  ...item, status: '一致', verifiedSectionLabel: true,
  labels: item.labels.map(label => ({ ...label, value: item.nativeMeasurement })),
})) }

it.each([false, true])('全剖组合标注重新核验后仅收起同源旧待核记录，已有人工选择 %s', async (decided) => {
  const folder = await mkdtemp(join(tmpdir(), 'section-labels-'))
  try {
    const publish = vi.fn()
    const store = new PrecisionStore(folder, () => 'owner', publish)
    const capture = (report: unknown) => store.capture(sessionId, 'owner', report, 'part.dwg')
    const old = await capture(raw)
    const pair = await capture({ ...raw, pdfSha256: 'b'.repeat(64) })
    if (decided) {
      await store.handle({ action: 'precision-save', sessionId, jobId: old?.jobId, revision: 1,
        decisions: [{ id: '1', source: 'native', value: 180 }] })
    }
    await capture({ ...verified, incomplete: true })
    expect(await store.handle(list)).toHaveLength(2)
    await capture(verified)
    const reviews = await store.handle(list)
    expect(reviews).toHaveLength(decided ? 2 : 1)
    expect(reviews).toContainEqual(pair)
    if (decided) expect(reviews).toContainEqual(expect.objectContaining({ jobId: old?.jobId, revision: 2 }))
    else expect(publish).toHaveBeenLastCalledWith(sessionId, expect.any(String), false)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
