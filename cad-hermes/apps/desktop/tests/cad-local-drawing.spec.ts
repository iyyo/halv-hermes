import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
vi.mock('../src/cad-request-log.ts', () => ({ logCadRequest: vi.fn() }))
import { createLocalCadChannel, localDrawingName, parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { drawingInputHash } from '../src/cad-drawing-replay.ts'

it.each([
  { origin: 'a'.repeat(64), other: 'b'.repeat(64) },
  { origin: 'a'.repeat(64), other: undefined },
  { origin: undefined, other: 'b'.repeat(64) },
])('在途绘图与已完成回执使用相同的原图来源校验 %#', async ({ origin, other }) => {
  const input = JSON.stringify({ version: 1, units: 'mm', entities: [{ type: 'circle', center: [0, 0], radius: 70 }] })
  const receipt = { dwgPath: 'part.dwg', inputHash: drawingInputHash(parseLocalDrawing(input), {}), reviewOrigin: origin }
  const readResult = vi.fn().mockResolvedValue(receipt)
  const channel = createLocalCadChannel(tmpdir(), 'test.py', vi.fn(), vi.fn(),
    undefined, undefined, undefined, undefined, undefined, undefined, readResult)
  const draw = (reviewOrigin?: string) => channel.draw(input, 'cad-session', '2ab08a91-cd33-483e-a768-d720a8263c61',
    undefined, reviewOrigin === undefined ? undefined : { reviewOrigin })

  const first = draw(origin)
  const conflict = draw(other)
  expect(draw(origin)).toBe(first)
  await expect(conflict).rejects.toThrow('请核对原图及重建请求。')
  await expect(first).resolves.toBe(receipt)
  expect(readResult).toHaveBeenCalledTimes(1)
  await expect(draw(other)).rejects.toThrow('请核对原图及重建请求。')
})

it('publishes a verified vector restore result once without starting the drawing writer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'halv-restore-channel-'))
  try {
    const folder = await mkdtemp(join(root, 'HALV-CAD-'))
    const dwgPath = join(folder, 'drawing.dwg')
    const pdfPath = join(folder, 'drawing.pdf')
    await Promise.all([
      writeFile(dwgPath, 'AC1015'.padEnd(1200)),
      writeFile(pdfPath, '%PDF-1.7'.padEnd(1200)),
    ])
    const summary = '已保留纸面比例，模型尺寸未校准。'
    const sessionId = 'cad-session'
    const requestId = '2ab08a91-cd33-483e-a768-d720a8263c61'
    const progress = vi.fn()
    const complete = vi.fn()
    const restore = vi.fn()
    const channel = createLocalCadChannel(root, '', progress, complete, undefined, undefined, restore)
    const response = await new Promise((resolve) => {
      const receive = channel.attach({ connected: true, send(message) { resolve(message); return true }, kill: vi.fn() },
        { fail: vi.fn(), stopping: () => false })
      expect(receive({ type: 'halv-cad-local', operation: 'restore-result', sessionId, requestId,
        input: JSON.stringify({ dwgPath, pdfPath, summary }) })).toBe(true)
    })
    expect(response).toEqual({ type: 'halv-cad-local', requestId, value: '已登记还原结果' })
    expect(restore).toHaveBeenCalledExactlyOnceWith(sessionId, requestId, {
      dwgPath: expect.stringMatching(/drawing\.dwg$/u) as unknown, pdfPath: expect.stringMatching(/drawing\.pdf$/u) as unknown, live: false,
    }, summary)
    expect(progress).not.toHaveBeenCalled()
    expect(complete).not.toHaveBeenCalled()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

describe('local CAD manifest boundary', () => {
  it('accepts the bundled flange sample passed by the desktop host', () => {
    const path = new URL('../../../skills/omnicad-drafting/examples/flange-cad-acceptance.json', import.meta.url)
    const input = readFileSync(path, 'utf8')
    const broken = parseLocalDrawing(input)
    expect(broken).toMatchObject(JSON.parse(input))
    broken.entities.pop()
    expect(() => parseLocalDrawing(JSON.stringify(broken))).toThrow('pitch-dimension')
    broken.entities.push(broken.entities[0]!)
    expect(() => parseLocalDrawing(JSON.stringify(broken))).toThrow('图元 ID')
  })
  const manifest = { version: 1, units: 'mm', entities: [{ type: 'circle', center: [0, 0], radius: 70 }] }
  it('retains the manifest title for drawing filenames', () => {
    const drawing = parseLocalDrawing(JSON.stringify({ ...manifest, title: '花瓶', layers: {} }))
    expect(drawing).toEqual({ ...manifest, title: '花瓶' })
    expect(localDrawingName(drawing)).toBe('花瓶')
  })
  it('derives a safe filename from drawing content when no title exists', () => {
    const drawing = parseLocalDrawing(JSON.stringify({ ...manifest, entities: [
      { type: 'text', text: '阀体总装图', insert: [0, 0], height: 5 },
    ] }))
    expect(localDrawingName(drawing)).toBe('阀体总装图')
    expect(localDrawingName(parseLocalDrawing(JSON.stringify(manifest)))).toBe('圆形零件-1圆')
    const reserved = parseLocalDrawing(JSON.stringify({ ...manifest, title: 'CON' }))
    expect(localDrawingName(reserved)).toBe('_CON')
    const generic = parseLocalDrawing(JSON.stringify({ ...manifest, title: 'drawing' }))
    expect(localDrawingName(generic)).toBe('圆形零件-1圆')
    const unsafe = parseLocalDrawing(JSON.stringify({ ...manifest, title: 'Valve/Body' }))
    expect(localDrawingName(unsafe)).toBe('Valve_Body')
  })
  it('rejects invalid geometry before creating a CAD document', () => {
    for (const entities of [[], [{ type: 'command', command: 'erase' }], [{ type: 'circle', center: [0, 0], radius: -1 }]]) {
      expect(() => parseLocalDrawing(JSON.stringify({ ...manifest, entities }))).toThrow()
    }
    expect(() => parseLocalDrawing(JSON.stringify({ ...manifest, units: 'inch' }))).toThrow()
    expect(() => parseLocalDrawing('x'.repeat(2 * 1024 * 1024 + 1))).toThrow()
  })
  it('accepts spline fit points and defaults dimension angle', () => {
    const result = parseLocalDrawing(JSON.stringify({ ...manifest, entities: [
      { type: 'spline', points: [[0, 0], [70, 100], [32.5, 240]] },
      { type: 'linear_dimension', start: [0, 0], end: [240, 30], base: [120, -90], expected: 240 },
    ] }))
    expect(result.entities[1]).toHaveProperty('angle', 0)
  })
  it.each([{ angle: 90, expected: 40 }, { angle: 180, expected: 30 }, { angle: 45, expected: 70 / Math.SQRT2 }])(
    'checks dimensions against the projection along $angle degrees', ({ angle, expected }) => {
      const drawing = parseLocalDrawing(JSON.stringify({ ...manifest, entities: [
        { type: 'linear_dimension', start: [10, 10], end: [40, 50], base: [0, 60], angle, expected },
      ] }))
      expect(drawing.entities[0]).toMatchObject({ angle, expected })
    },
  )
  it('rejects the point-to-point length when it differs from the dimension projection', () => {
    expect(() => parseLocalDrawing(JSON.stringify({ ...manifest, entities: [
      { type: 'linear_dimension', start: [0, 0], end: [30, 40], base: [-90, 120], angle: 90, expected: 50 },
    ] }))).toThrow('尺寸标注值 50 mm 与标注方向的投影长度 40.000 mm 不一致')
  })
  it('accepts a semantic feature control frame with datum reference', () => {
    const result = parseLocalDrawing(JSON.stringify({ ...manifest, entities: [
      { type: 'feature_control_frame', insert: [100, 20], height: 4, cells: [
        { symbol: 'symmetry', width: 5 }, { value: '0.1', width: 6 }, { datum: 'A', width: 4 },
      ] },
    ] }))
    expect(result.entities[0]?.type).toBe('feature_control_frame')
    const multipleDatums = parseLocalDrawing(JSON.stringify({ ...manifest, entities: [
      { type: 'feature_control_frame', insert: [100, 20], height: 4, cells: [
        { symbol: 'position', width: 5 }, { value: '⌀0.1', width: 8 },
        { datum: 'A', width: 4 }, { datum: 'B', width: 4 },
      ] },
    ] }))
    expect(multipleDatums.entities[0]?.type).toBe('feature_control_frame')
    expect(() => parseLocalDrawing(JSON.stringify({ ...manifest, entities: [
      { type: 'feature_control_frame', insert: [100, 20], height: 4, cells: [
        { symbol: 'position', width: 5 }, { value: '0.1', width: 6 },
        { datum: 'A', width: 4 }, { datum: 'B', width: 4 }, { datum: 'C', width: 4 }, { datum: 'D', width: 4 },
      ] },
    ] }))).toThrow()
    expect(() => parseLocalDrawing(JSON.stringify({ ...manifest, entities: [
      { type: 'feature_control_frame', insert: [100, 20], height: 4, cells: [
        { symbol: 'parallelism', width: 5 }, { value: '0.1', width: 6 }, { datum: 'A', width: 4 },
      ].slice(0, 2) },
    ] }))).toThrow()
  })
  it('infers a sheet from the four frame lines and rejects content outside it', () => {
    const frame = [
      { type: 'line', start: [0, 0], end: [297, 0] },
      { type: 'line', start: [297, 0], end: [297, 210] },
      { type: 'line', start: [297, 210], end: [0, 210] },
      { type: 'line', start: [0, 210], end: [0, 0] },
    ]
    const drawing = parseLocalDrawing(JSON.stringify({ ...manifest, entities: [
      ...frame, { type: 'circle', center: [148, 105], radius: 20 },
    ] }))
    expect(drawing.sheet?.bounds).toEqual([0, 0, 297, 210])
    expect(() => parseLocalDrawing(JSON.stringify({ ...manifest, entities: [
      ...frame, { type: 'circle', center: [290, 105], radius: 10 },
    ] }))).toThrow('超出图框')
  })
  it('checks actual arc bounds and accepts drawings without a frame', () => {
    const frame = { type: 'polyline', closed: true, points: [[0, 0], [297, 0], [297, 210], [0, 210]] }
    expect(() => parseLocalDrawing(JSON.stringify({ ...manifest, entities: [
      frame, { type: 'circle', center: [290, 105], radius: 10 },
    ] }))).toThrow('超出图框')
    expect(() => parseLocalDrawing(JSON.stringify({ ...manifest, entities: [
      frame, { type: 'arc', center: [50, 50], radius: 80, start_angle: 0, end_angle: 90 },
    ] }))).not.toThrow()
    expect(parseLocalDrawing(JSON.stringify(manifest)).sheet).toBeUndefined()
  })
})
