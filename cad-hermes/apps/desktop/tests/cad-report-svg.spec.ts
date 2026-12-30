// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import type { BalloonCandidate, BalloonMark, BalloonPoint, BalloonSource } from '../src/cad-balloon-contract.ts'
import { layoutBalloons } from '../src/cad-balloon-layout.ts'
import { balloonRender } from '../src/cad-balloon-render.ts'
import type { InspectionItem } from '../src/cad-inspection-contract.ts'
import type { ReportMeta } from '../src/cad-report-contract.ts'
import { reportSvg } from '../src/cad-report-svg.ts'

const jobId = 'e3b8e50d-3ac3-420b-be9d-2b2f2ca0291a'
const meta: ReportMeta = {
  jobId, operation: '钻孔', mode: 'group', revision: 4, batch: 'B01', piece: '001',
  id: '735ca42a-a034-45ca-b8eb-084556190952', requestId: '2dce9fc5-7ff9-47bb-ad03-721cd2ef43ae',
  createdAt: '2026-12-27T12:13:14Z', pointCount: 2, measuredCount: 1,
}

function fixture(mode: ReportMeta['mode'] = 'group') {
  const item: InspectionItem = {
    id: 'holeDiameter', featureId: 'holes', dimensionId: 'hole-dimension', name: '孔径', statement: '2×Ø8',
    unit: 'mm', nominal: 8, designation: null, reference: false, lowerLimit: null, upperLimit: null,
    review: '待复核', toleranceSource: null, views: ['端视图'],
    source: { path: 'flange.recipe.holeDiameter', original: null, status: '待核' },
    readback: { handle: 'D8', value: 8, anchor: [10, 20] },
    positions: [
      { id: 'first', holeId: 'a', instanceId: 'a', label: '通孔 1', center: [-20, 0] },
      { id: 'second', holeId: 'b', instanceId: 'b', label: '通孔 2', center: [20, 0] },
    ],
  }
  const source: BalloonSource = {
    parentId: null,
    sheet: {
      part: 'flange', versionId: jobId, drawingId: 'cb42ee17-a858-406d-aac8-f79113e14a6b',
      ruleVersion: 'flange/1', characteristics: [item],
    },
    scene: {
      radius: 2, box: { left: -60, right: 60, bottom: -70, top: 50 }, obstacles: [], anchors: {},
      texts: [{ at: [10, 20], angle: 90, height: 3, text: '2×Ø8', bounds: { left: 8, right: 12, bottom: 15, top: 25 } }],
      paths: [
        { layer: 'HATCH', d: 'M0 0 L1 1 L2 0 Z' },
        { layer: 'HIDDEN', d: 'M4 0 A4 4 0 0 1 -4 1e-15' },
        { layer: 'CENTER', d: 'M-30 0 L30 0' },
        { layer: 'DIMENSIONS', d: 'M0 10 L20 10' },
      ],
    },
  }
  const { candidates } = balloonCandidates(source, mode)
  const first = candidates[0]
  if (!first) throw new Error('缺少气泡')
  return { source, candidates, first }
}

function mark({ key, number, signature }: BalloonCandidate, center: BalloonPoint): BalloonMark {
  return { key, number, signature, center, locked: true, retired: false, issue: null }
}

function parse(svg: string) {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
  expect(doc.documentElement.localName).toBe('svg')
  expect(doc.querySelector('parsererror')).toBeNull()
  return doc
}

it('keeps the archived drawing, scaled line types, rotated text and leader at the text edge', () => {
  const { source, candidates, first } = fixture()
  const frozen = mark(first, [30, 40])
  const doc = parse(reportSvg(source, candidates, [frozen], meta))
  expect(doc.querySelector('title')?.textContent).toContain('草稿')
  for (const text of [
    '法兰', '工序 钻孔', '批次 B01', '件号 001', '按组', '修订 4', '已测 1/2', '待复核', meta.createdAt, meta.id, jobId,
  ]) expect(doc.documentElement.textContent).toContain(text)
  expect(doc.documentElement.textContent).not.toContain('合格')
  const paths = doc.querySelectorAll('g[transform="scale(1 -1)"] path')
  expect(Array.from(paths, node => node.getAttribute('d'))).toEqual(source.scene.paths.map(path => path.d))
  expect(paths[0]?.getAttribute('stroke')).toBe('none')
  expect(paths[1]?.getAttribute('stroke-dasharray')).toBe('0.5 0.25')
  expect(paths[2]?.getAttribute('stroke-dasharray')).toBe('0.75 0.375 0.125 0.375')
  expect(paths[3]?.getAttribute('stroke-width')).toBe('0.1')
  expect(doc.querySelector('text[transform="translate(10 -20) rotate(-90)"]')?.textContent).toBe('2×Ø8')
  const group = doc.querySelector('g[data-number="01"]')
  expect(group?.getAttribute('data-item-id')).toBe('holeDiameter')
  expect(group?.querySelector('text')?.textContent).toBe('01')
  expect(group?.querySelectorAll('circle')).toHaveLength(1)
  expect(group?.querySelector('line[x1="30"][y1="-40"][x2="12"][y2="-22"]')).toBeTruthy()
  expect(frozen.center).toEqual([30, 40])
  expect(first.anchor).toEqual([10, 20])
})

it('honors a frozen alternate leader and falls back to a dot on an old unbounded label', () => {
  const { source, candidates, first } = fixture()
  source.sheet.part = 'stem'
  const frozen = mark(first, [30, -20])
  frozen.leader = [10, 10]
  const doc = parse(reportSvg(source, candidates, [frozen], meta))
  expect(doc.querySelector('title')?.textContent).toContain('阀杆')
  expect(doc.querySelector('line[x2="10"][y2="-10"]')).toBeTruthy()
  expect(doc.querySelector('circle[cx="10"][cy="-10"][r="0.24"]')).toBeTruthy()
  delete frozen.leader
  source.scene.texts = source.scene.texts.map(({ at, text, angle, height }) => ({ at, text, angle, height }))
  const old = parse(reportSvg(source, candidates, [frozen], meta))
  expect(old.querySelector('circle[cx="10"][cy="-20"][r="0.24"]')).toBeTruthy()
})

it('pairs reversed marks by key and keeps six-digit inherited numbers, omitting retired rows', () => {
  const { source, candidates, first } = fixture('hole')
  const second = candidates[1]
  if (!second) throw new Error('缺少第二孔')
  second.number = 999999
  const retired = { ...mark(first, [0, 0]), key: 'old', number: 3, retired: true }
  const rows = [mark(second, [40, 10]), retired, mark(first, [-40, -10])]
  const doc = parse(reportSvg(source, candidates, rows, { ...meta, mode: 'hole' }))
  expect(doc.documentElement.textContent).toContain('逐孔')
  expect(doc.querySelectorAll('[data-number]')).toHaveLength(2)
  expect(doc.querySelector('[data-number="999999"] line[x1="40"][x2="20"]')).toBeTruthy()
  expect(doc.querySelector('[data-number="01"] line[x1="-40"][x2="-20"]')).toBeTruthy()
  expect(Number(doc.querySelector('[data-number="999999"] text')?.getAttribute('font-size'))).toBeCloseTo(2 * 2.65 / 6)
})

it('密集逐孔模式重开后保持锁定圆心，预览与导出共用气泡半径，按组恢复原图半径', () => {
  const { source } = fixture()
  const { scene, sheet } = source
  scene.flange = { center: [0, 0], radius: 20 }
  const item = sheet.characteristics[0]
  if (!item) throw new Error('缺少孔径特性')
  item.positions = Array.from({ length: 32 }, (_, i) => {
    const angle = i * Math.PI / 16
    const id = 'hole-' + String(i)
    return { id, holeId: id, instanceId: id, label: id, center: [16 * Math.cos(angle), 16 * Math.sin(angle)] }
  })
  const { candidates } = balloonCandidates(source, 'hole')
  const render = balloonRender(scene, candidates)
  expect(render.radius).toBeLessThan(scene.radius)
  const rows = layoutBalloons(scene, candidates, [], true)
  const first = rows[0]
  if (!first?.center) throw new Error('缺少首孔的气泡')
  first.locked = true
  const restored = layoutBalloons(scene, candidates, rows, false)
  expect(restored).toEqual(rows)
  const doc = parse(reportSvg(source, candidates, restored, { ...meta, mode: 'hole', pointCount: 32 }))
  const rings = doc.querySelectorAll('[data-number] circle[stroke="black"]')
  expect(rings).toHaveLength(32)
  for (const ring of rings) expect(Number(ring.getAttribute('r'))).toBe(render.radius)
  expect(rings[0]?.getAttribute('cx')).toBe(String(first.center[0]))
  expect(rings[0]?.getAttribute('cy')).toBe(String(-first.center[1]))
  expect(balloonRender(scene, balloonCandidates(source, 'group').candidates).radius).toBe(2)
})

it('escapes metadata, labels and feature IDs and keeps long workpiece details above the original frame', () => {
  const { source, candidates, first } = fixture()
  const attack = '</text><script>alert("X")</script>&\''
  first.item.id = '" onload="alert(1)'
  source.scene.texts.push({ text: attack + '\u0000\ud800', at: [-3, 8], angle: 0, height: 1 })
  source.scene.paths.push({ layer: 'url(https://example.invalid)', d: 'M1 1 L2 2' })
  const piece = '工件'.repeat(32)
  const doc = parse(reportSvg(source, candidates, [mark(first, [30, 40])], { ...meta, operation: attack, piece }))
  expect(doc.querySelector('script, image, style, foreignObject, [href], [onload]')).toBeNull()
  expect(doc.documentElement.outerHTML).not.toContain('example.invalid')
  expect(doc.querySelector('[data-number]')?.getAttribute('data-item-id')).toBe(first.item.id)
  expect(doc.documentElement.textContent).toContain('工序 ' + attack)
  expect(doc.documentElement.textContent).toContain('件号 ' + piece)
  expect(doc.querySelector('text[transform="translate(-3 -8) rotate(0)"]')?.textContent).toBe(attack + '\ufffd\ufffd')
  for (const line of doc.querySelectorAll('g[text-anchor="start"] text')) {
    const bottom = Number(line.getAttribute('y')) + Number(line.getAttribute('font-size'))
    expect(bottom).toBeLessThan(-source.scene.box.top)
  }
})

it('rejects injected paths and non-finite coordinates', () => {
  const { source, candidates, first } = fixture()
  const frozen = mark(first, [30, 40])
  source.scene.paths.push({ d: 'M1 0" onload="alert(1)', layer: '0' })
  expect(() => reportSvg(source, candidates, [frozen], meta)).toThrow('图元')
  source.scene.paths.pop()
  frozen.leader = [NaN, 0]
  expect(() => reportSvg(source, candidates, [frozen], meta)).toThrow()
  source.scene.radius = Infinity
  expect(() => reportSvg(source, candidates, [mark(first, [30, 40])], meta)).toThrow('图元')
})

it('refuses stale, orphaned, duplicate and unplaced marks or an incomplete measured-point set', () => {
  const { source, candidates, first } = fixture()
  const row = mark(first, [30, 40])
  const render = (marks: BalloonMark[], receipt = meta) => reportSvg(source, candidates, marks, receipt)
  expect(() => render([row], { ...meta, jobId: meta.id })).toThrow('图版')
  expect(() => render([row], { ...meta, pointCount: 1 })).toThrow('测点')
  expect(() => render([])).toThrow('气泡')
  expect(() => render([row, row])).toThrow('气泡')
  expect(() => render([{ ...row, signature: 'changed' }])).toThrow('气泡')
  expect(() => render([{ ...row, key: 'missing' }])).toThrow('气泡')
  expect(() => render([{ ...row, center: null, locked: false }])).toThrow('气泡')
  expect(() => render([{ ...row, issue: '引线相交' }])).toThrow('气泡')
  first.anchor = null
  expect(() => render([row])).toThrow('气泡')
})
