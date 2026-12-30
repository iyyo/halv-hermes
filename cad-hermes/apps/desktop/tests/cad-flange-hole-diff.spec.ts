// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import type { FlangeRecipe } from '../src/cad-flange.ts'

// Host .spec.ts files compile without JSX. Load the real client modules in jsdom.
type Instance = { id: string; number: number }
type Row = { before?: Instance; after?: Instance; kind: string; reasons: string[] }
const { holesOf } = await vi.importActual<{
  holesOf: (recipe: FlangeRecipe) => Instance[]
}>('../src/client/cad-flange-sketch.tsx')
const { flangeHoleDiff } = await vi.importActual<{
  flangeHoleDiff: (before: FlangeRecipe, after: FlangeRecipe, previous: Instance[], holes: Instance[]) => Row[]
}>('../src/client/cad-flange-hole-diff.ts')

const base: FlangeRecipe = {
  units: 'mm', outerDiameter: 200, boreDiameter: 100, thickness: 20,
  holeCount: 4, holeDiameter: 18, pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise',
}
const eight = { ...base, holeCount: 8 }

function compare(before: FlangeRecipe, after: FlangeRecipe) {
  return flangeHoleDiff(before, after, holesOf(before), holesOf(after))
}

it('maps F01 to F02 in new order and appends removed holes in old order on reversal', () => {
  const rows = compare(base, eight)
  expect(rows.map(row => row.kind)).toEqual(['kept', 'added', 'kept', 'added', 'kept', 'added', 'kept', 'added'])
  expect(rows.map(row => row.after?.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  expect(rows.filter(row => row.before).map(row => row.before?.number)).toEqual([1, 2, 3, 4])
  expect(rows[2]?.before?.id).toBe(rows[2]?.after?.id)
  const reverse = compare(eight, base)
  expect(reverse.map(row => row.before?.number)).toEqual([1, 3, 5, 7, 2, 4, 6, 8])
  expect(reverse.slice(4)).toMatchObject(Array(4).fill({ kind: 'removed', reasons: [] }))
})

it('reserves later geometric matches before falling back to IDs, in both directions', () => {
  const shifted = { ...eight, startAngleDegrees: 45 }
  const rows = compare(base, shifted)
  expect(rows.map(row => row.before?.number)).toEqual([undefined, 2, undefined, 3, undefined, 4, undefined, 1])
  expect(rows.filter(row => row.kind === 'kept')).toHaveLength(4)
  expect(compare(shifted, base).map(row => row.before?.number)).toEqual([8, 2, 4, 6, 1, 3, 5, 7])
})

it('keeps reversed and renumbered holes across angle wrap and floating point noise', () => {
  const reversed = compare(base, { ...base, direction: 'clockwise', startAngleDegrees: -270 })
  expect(reversed.map(row => row.before?.number)).toEqual([2, 1, 4, 3])
  expect(reversed.every(row => row.kind === 'kept' && !row.reasons.length)).toBe(true)
  const seven = { ...base, holeCount: 7, startAngleDegrees: 12.3 }
  const rotated = compare(seven, { ...seven, startAngleDegrees: -347.7 + 360 / 7 })
  expect(rotated.map(row => row.before?.number)).toEqual([2, 3, 4, 5, 6, 7, 1])
  expect(rotated.every(row => row.kind === 'kept')).toBe(true)
})

it('uses stable IDs for actual rotation and simultaneous pitch, count and diameter changes', () => {
  const rotated = compare(base, { ...base, startAngleDegrees: 10 })
  expect(rotated.map(row => row.before?.number)).toEqual([1, 2, 3, 4])
  expect(rotated).toMatchObject(Array(4).fill({ kind: 'changed', reasons: ['位置'] }))
  const rows = compare(base, { ...eight, pitchDiameter: 160, holeDiameter: 20 })
  expect(rows.filter(row => row.kind === 'added')).toHaveLength(4)
  expect(rows.filter(row => row.kind === 'changed').map(row => row.after?.number)).toEqual([1, 3, 5, 7])
  expect(rows[2]).toMatchObject({ before: { number: 2 }, reasons: ['分度圆', '孔径', '位置'] })
})

it('handles expansion and removal together without reusing any hole', () => {
  const rows = compare(eight, { ...base, holeCount: 12 })
  expect(rows.filter(row => row.kind === 'added')).toHaveLength(8)
  expect(rows.filter(row => row.kind === 'kept')).toHaveLength(4)
  expect(rows.filter(row => row.kind === 'removed')).toHaveLength(4)
  expect(new Set(rows.flatMap(row => row.before ? [row.before.id] : [])).size).toBe(8)
})

it('isolates groups even when opposite blind holes share centres and a group is replaced', () => {
  const blindHole = { face: 'front', depth: 6, tipDepth: 1 } as const
  const extra = {
    id: 'g2', holeCount: 4, holeDiameter: 10, pitchDiameter: 150, startAngleDegrees: 0,
    direction: 'clockwise', blindHole: { ...blindHole, face: 'back' },
  } as const
  const before = { ...base, blindHole, additionalGroups: [extra] }
  const replaced = compare(before, { ...before, additionalGroups: [{ ...extra, id: 'g3' }] })
  expect(replaced.map(row => row.kind)).toEqual([
    'kept', 'kept', 'kept', 'kept', 'added', 'added', 'added', 'added', 'removed', 'removed', 'removed', 'removed',
  ])
  const revised = { ...extra, blindHole: { ...extra.blindHole, depth: 7, tipDepth: 0 } }
  const rows = compare(before, { ...before, additionalGroups: [revised] })
  expect(rows.slice(0, 4).every(row => row.kind === 'kept')).toBe(true)
  expect(rows.slice(4)).toMatchObject(Array(4).fill({ kind: 'changed', reasons: ['圆柱深度', '钻尖深度'] }))
})

it('compares machining parameters independently of source wording and visible diameter', () => {
  const counterbore = { face: 'front', diameter: 26, depth: 4 } as const
  const bore = { ...base, counterbore }
  const countersink = { face: 'front', diameter: 26, angleDegrees: 90 } as const
  const sink = { ...base, countersink }
  const blindHole = { face: 'front', depth: 8, tipDepth: 2 } as const
  const blind = { ...base, blindHole }
  const taperPin = { face: 'front', ratio: 50, datum: 'small', specification: '按图' } as const
  const pin = { ...base, taperPin }
  function check(before: FlangeRecipe, changes: Partial<FlangeRecipe>, reasons: string[]) {
    const rows = compare(before, { ...before, ...changes })
    expect(rows).toMatchObject(Array(4).fill({ kind: reasons.length ? 'changed' : 'kept', reasons }))
  }
  check(base, { blindHole }, ['孔类型'])
  check(bore, { counterbore: undefined, countersink }, ['孔类型'])
  check(bore, { holeDiameter: 16 }, ['孔径'])
  check(bore, { counterbore: { ...counterbore, depth: 5 } }, ['沉孔深度'])
  check(bore, { counterbore: { ...counterbore, diameter: 24 } }, ['沉孔直径'])
  check(sink, { countersink: { ...countersink, diameter: 28, angleDegrees: 60 } }, ['锥形沉孔大径', '锥角'])
  check(blind, { blindHole: { ...blindHole, face: 'back' } }, ['加工面'])
  check(blind, { blindHole: { ...blindHole, original: '改写标注' } }, [])
  check(pin, { taperPin: { ...taperPin, datum: 'large', ratio: 20, specification: 'A' } }, ['标称径基准', '锥度', '引用规格'])
  check(pin, { thickness: 21 }, ['贯穿深度'])
})
