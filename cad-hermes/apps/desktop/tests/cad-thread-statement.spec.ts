import { expect, it } from 'vitest'
import { threadGauge } from '../src/cad-thread-statement.ts'

const pitch = {
  featureId: 'stem-detail-3-thread-internal', dimensionId: 'stem-detail-3-thread-note-1',
  name: '螺距', nominal: 1.25, unit: 'mm', designation: '5H6H',
  source: { path: 'stem.segments[2].thread.pitch' },
  statement: '轴段 3 · 右端内螺纹 M8×1.25-5H6H 右旋 · 螺距 1.25 mm',
}

it('按该版完整注法提供量规', () => {
  expect(threadGauge(pitch)?.instrument).toBe('螺纹塞规 M8×1.25-5H6H 右旋')
})

it.each([
  { part: 'flange' }, { name: '螺纹有效深度' }, { unit: '°' }, { nominal: 1.5 },
  { dimensionId: 'stem-detail-2-thread-note-1' }, { source: { path: 'stem.segments[1].thread.pitch' } },
  { designation: '6H' }, { featureId: 'stem-detail-3-thread-external' },
  { statement: pitch.statement.replace('右旋', '') },
  { statement: pitch.statement.replace('1.25 mm', '1.5 mm') },
  { statement: pitch.statement.replace('5H6H', '5H6h'), designation: '5H6h' },
  { statement: pitch.statement.replace('M8', 'M' + '1'.repeat(64)) },
])('信息不全或测点冲突时保留手填 %o', (change) => {
  expect(threadGauge({ ...pitch, ...change })).toBeUndefined()
})
