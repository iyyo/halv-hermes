/** Small dimension table on the multi-view DWG, in preview pixels. */
import { expect, it } from 'vitest'
import { sourceLayout } from '../src/cad-source-balloon-contract.ts'

const image = { width: 2400, height: 1698, data: 'iVBORw0KGgoAAA==' }
const cells = [
  ['D 200', 247.23, 1182.72, 258.35, 1188.28],
  ['D1 160', 275.60, 1183.42, 286.22, 1188.98],
  ['D2 132', 304.38, 1183.12, 314.90, 1188.68],
  ['Z-d 8-∅18', 390.25, 1182.78, 409.41, 1188.67],
] as const
const readings = cells.map(([, left, top, right, bottom]) => ({
  x: (left + right) / (2 * image.width), y: (top + bottom) / (2 * image.height),
  bounds: { left: left / image.width, right: right / image.width, top: top / image.height, bottom: bottom / image.height },
}))
const marks = readings.map(({ x, y }, index) => {
  const [text] = cells[index]!
  return { x, y, text, original: text, serial: index + 5, checked: false }
})
const page = { image, marks, readings, sideways: false }

function tableInk(header: boolean) {
  const grid = new Uint8Array(256 * 256)
  function band(left: number, top: number, right: number, bottom: number) {
    for (let y = top; y <= bottom; y++) grid.fill(1, y * 256 + left, y * 256 + right)
  }
  // Adjacent views and title constrain the available blank space above the table.
  band(32, 158, 60, 166)
  band(35, 167, 60, 171)
  band(34, 172, 60, 172)
  band(49, 173, 60, 184)
  band(16, 173, 26, 174)
  band(16, 175, 45, 175)
  if (header) band(16, 176, 45, 176)
  band(16, 177, 45, 180)
  band(8, 185, 80, 185)
  band(8, 187, 80, 187)
  return grid.join('')
}

it('细表头位于读数与首个常规采样点之间时，05 绕到表下，保留其余气泡位置', () => {
  const plain = sourceLayout({ ...page, ink: tableInk(false) })
  const labeled = sourceLayout({ ...page, ink: tableInk(true) })
  const first = plain.rows[0]!
  expect(first.center.x).toBeCloseTo(first.anchor.x)
  expect(first.center.y).toBeLessThan(first.anchor.y)
  expect(labeled.rows[0]!.tip.y).toBeGreaterThan(first.anchor.y)
  expect(labeled.rows.slice(1)).toEqual(plain.rows.slice(1))
  expect(labeled.conflicts).toEqual([])
})

it('墨迹只参与自动选位，手动固定的引线穿过表头也不报几何冲突', () => {
  const plain = sourceLayout({ ...page, ink: tableInk(false) })
  const fixed = plain.rows.map(({ row, center }) => ({ ...row, center: plain.original(center) }))
  const layout = sourceLayout({ ...page, marks: fixed, ink: tableInk(true) })
  expect(layout.rows[0]!.center.y).toBeCloseTo(plain.rows[0]!.center.y)
  expect(layout.conflicts).toEqual([])
})

it('横置页面按预览方向避让已旋转的墨迹', () => {
  const ink = tableInk(true)
  const rotated = sourceLayout({
    image: { ...image, width: image.height, height: image.width }, sideways: true, ink,
    marks: marks.map(mark => ({ ...mark, x: 1 - mark.y, y: mark.x })),
    readings: readings.map(({ x, y, bounds }) => ({
      x: 1 - y, y: x,
      bounds: { left: 1 - bounds.bottom, right: 1 - bounds.top, top: bounds.left, bottom: bounds.right },
    })),
  })
  const upright = sourceLayout({ ...page, ink })
  expect(rotated.conflicts).toEqual([])
  rotated.rows.forEach(({ center }, index) => {
    expect(center.x).toBeCloseTo(upright.rows[index]!.center.x)
    expect(center.y).toBeCloseTo(upright.rows[index]!.center.y)
  })
})

it('所有方向都有密集墨迹时仍给出几何可用的位置', () => {
  const layout = sourceLayout({ ...page, ink: '1'.repeat(256 * 256) })
  expect(layout.conflicts).toEqual([])
  expect(layout.rows).toHaveLength(4)
})

it('总装图 04 与 11 的圆心相距约 47 px 时，自动选位留出描边间隙，手动位置仍可保留', () => {
  const width = 2047
  const height = 1448
  const pair = [1045, 1092].map((x, i) => ({
    ...marks[i]!, x: x / width, y: 1246 / height, serial: i ? 11 : 4,
  }))
  const sheet = { image: { ...image, width, height }, marks: pair, sideways: false, ink: '0'.repeat(256 * 256) }
  const { rows, radius, original } = sourceLayout(sheet)
  const first = rows[0]!.center
  const second = rows[1]!.center
  expect(Math.hypot(first.x - second.x, first.y - second.y) - 2 * radius - 3).toBeGreaterThanOrEqual(1)

  const fixed = pair.map(mark => ({ ...mark, center: original({ x: mark.x * width, y: first.y }) }))
  const locked = sourceLayout({ ...sheet, marks: fixed })
  expect(locked.conflicts).toEqual([])
  expect(locked.rows[1]!.center.y).toBeCloseTo(first.y)
})
