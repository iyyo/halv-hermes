import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
vi.mock('../src/cad-request-log.ts', () => ({ logCadRequest: vi.fn() }))
import { localDrawingName, parseLocalDrawing } from '../src/cad-local-drawing.ts'

describe('local CAD manifest boundary', () => {
  it('accepts the bundled flange sample passed by the desktop host', () => {
    const path = new URL('../../../skills/omnicad-drafting/examples/flange-cad-acceptance.json', import.meta.url)
    expect(parseLocalDrawing(readFileSync(path, 'utf8')).entities).toHaveLength(10)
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
      { type: 'linear_dimension', start: [0, 0], end: [0, 240], base: [-90, 120] },
    ] }))
    expect(result.entities[1]).toHaveProperty('angle', 0)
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
