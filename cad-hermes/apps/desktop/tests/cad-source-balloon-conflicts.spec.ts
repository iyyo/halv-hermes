import { expect, it } from 'vitest'
import { sourceLayout, type SourceMark } from '../src/cad-source-balloon-contract.ts'

const image = { width: 1320, height: 660, data: 'iVBORw0KGgoAAA==' }

function locked(serial: number, x: number, y: number, cx: number, cy: number): SourceMark {
  return { serial, x, y, center: { x: cx, y: cy }, text: '200', original: '200', checked: false }
}

it.each([false, true])('交叉引线、重叠圆和一行多次碰撞均按行号去重，横置 %s', (sideways) => {
  const marks = [
    locked(70, .1, .1, .2, .1),
    locked(51, .1, .3, .3, .5),
    locked(18, .7, .7, .8, .7),
    locked(25, .5, .1, .6, .1),
    locked(9, .9, .7, .812, .7),
    locked(2, .1, .5, .3, .3),
    locked(6, .45, .5, .3, .5),
  ]
  const layout = sourceLayout({ image, marks, sideways })
  expect(layout.conflict).toBe(1)
  expect(layout.conflicts).toEqual([1, 2, 4, 5, 6])
  expect(layout.rows.map(row => row.number)).toEqual(['70', '51', '18', '25', '09', '02', '06'])
})

it('引线擦入另一气泡和气泡遮挡另一锚点时都列出双方，修正一对后首项随之更新', () => {
  const marks = [
    locked(1, .1, .3, .7, .3),
    locked(2, .4, .45, .4, .31),
    locked(3, .5, .71, .5, .9),
    locked(4, .1, .7, .5, .7),
  ]
  const page = { image, marks, sideways: false }
  expect(sourceLayout(page)).toMatchObject({ conflict: 0, conflicts: [0, 1, 2, 3] })
  marks[1] = locked(2, .4, .45, .4, .37)
  expect(sourceLayout(page)).toMatchObject({ conflict: 2, conflicts: [2, 3] })
  marks[3] = locked(4, .1, .7, .35, .7)
  expect(sourceLayout(page)).toMatchObject({ conflict: -1, conflicts: [] })
})

it('越界、遮住自身锚点、引线穿字和圆压字分别定位到对应行', () => {
  const readings = [.65, .8].map(y => ({
    x: .4, y, bounds: { left: .38, right: .42, top: y - .01, bottom: y + .01 },
  }))
  const marks = [
    locked(1, .2, .1, .35, .1),
    locked(2, .2, .3, .005, .3),
    locked(3, .2, .45, .2, .45),
    locked(4, .2, .65, .55, .65),
    locked(5, .2, .8, .4, .8),
    locked(6, .25, .93, .35, .93),
  ]
  const layout = sourceLayout({ image, marks, readings, sideways: false })
  expect(layout.conflict).toBe(1)
  expect(layout.conflicts).toEqual([1, 2, 3, 4])
})

it('空页和仅共用锚点的分离引线没有冲突', () => {
  const marks = [locked(1, .5, .5, .3, .5), locked(2, .5, .5, .7, .5)]
  for (const rows of [[], marks]) {
    expect(sourceLayout({ image, marks: rows, sideways: false })).toMatchObject({ conflict: -1, conflicts: [] })
  }
})
