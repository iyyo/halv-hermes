// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { sourceSvg } from '../src/cad-source-balloon.ts'
import { sourcePage } from '../src/cad-source-balloon-contract.ts'

const name = '总装 & 端视图.pdf'
const sha256 = 'a2'.repeat(32)
const primary = { text: 'Ø200', original: 'Ø2O0', x: .2316627078384798, y: .42, checked: true }
const side = { text: '∅200.0', original: '</metadata><script>&', x: .8, y: .3, checked: false }
const manual = { text: '200', original: null, x: 0, y: 1, checked: true }
const other = { text: 'Ø200', original: 'Ø200', x: .7, y: .6, checked: false }
const page = {
  page: 2, pages: 3, revision: 7, method: 'text', incomplete: false, sideways: true,
  image: { width: 1400, height: 2000, data: 'iVBORw0KGgoAAA==' },
}

it('横置图按原始比例坐标追溯主标注、关联原文和补标，合并组只绘制一个气泡', () => {
  const sheet = sourcePage.parse({
    ...page,
    marks: [{
      ...primary, serial: 7, center: { x: .27, y: .45 },
      references: [{ ...side, serial: 104, center: { x: .72, y: .38 } }, { ...manual, serial: 3 }],
      inspection: { name: '外径', point: '端面', count: 1, unit: 'mm', locations: [{ x: .25, y: .75 }] },
    }, { ...other, serial: 12 }],
  })
  const svg = sourceSvg(name, sheet, sha256)
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
  expect(doc.querySelector('parsererror,script')).toBeNull()
  expect(doc.querySelectorAll('metadata')).toHaveLength(1)
  expect(JSON.parse(doc.querySelector('metadata')!.textContent)).toEqual({
    name, sha256, page: 2, revision: 7, sideways: true,
    rows: [
      {
        id: 'P2-07', primary: { ...primary, number: '07' },
        references: [{ ...side, number: '104' }, { ...manual, number: '03' }],
      },
      { id: 'P2-12', primary: { ...other, number: '12' }, references: [] },
    ],
  })
  expect(doc.querySelectorAll('line')).toHaveLength(2)
  expect(doc.getElementById('P2-07')?.textContent).toContain('关联标注 104、03')
  expect(doc.getElementById('P2-07-01')?.getAttribute('data-x')).toBe('0.25')
  expect(doc.getElementById('P2-104')).toBeNull()
})

it('旧稿无编号按原顺序显示，同值异位的独立标注各自保留来源', () => {
  const sheet = sourcePage.parse({ ...page, marks: [primary, other] })
  const doc = new DOMParser().parseFromString(sourceSvg(name, sheet), 'image/svg+xml')
  expect(JSON.parse(doc.querySelector('metadata')!.textContent)).toEqual({
    name, page: 2, revision: 7, sideways: true,
    rows: [
      { id: 'P2-01', primary: { ...primary, number: '01' }, references: [] },
      { id: 'P2-02', primary: { ...other, number: '02' }, references: [] },
    ],
  })
})
