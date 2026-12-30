import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { deliverLocalDrawing } from '../src/cad-local-delivery.ts'
import { readbackSchema, verifyReadback } from '../src/cad-readback.ts'

type Args = [script: string, directory: string, stage: string, flag: string, name: string, ...options: string[]]
const run = vi.hoisted(() => vi.fn<(program: string, args: Args) => Promise<void>>())
vi.mock('node:child_process', () => ({
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: run }),
}))

const dwg = Buffer.from('AC1015'.padEnd(1200))
const diameter = { type: 'linear_dimension', id: 'segment-3-diameter', expected: 24, layer: 'DIMENSIONS' }
const length = { type: 'linear_dimension', id: 'thread-length', expected: 12 }
const note = { type: 'text', id: 'thread-note', text: 'M8×1.25-6H 右旋' }
const entities = [diameter, note, length]
const depthReading = { dimensionId: length.id, handle: '6A', value: 12, anchor: [-12, 0] }
const diameterReading = { dimensionId: diameter.id, handle: '6E', value: 24.0000000002, anchor: [160, 8.25] }
const report = {
  schemaVersion: 1, dwgSha256: createHash('sha256').update(dwg).digest('hex'),
  dimensions: [depthReading, diameterReading],
}
const sheet = {
  versionId: 'v2', review: '待工程复核',
  drawing: { drawing_id: 'stem', entities, requirements: [{ id: 'req-1', entities: [diameter.id] }] },
  inspection: {
    parentId: 'v1',
    characteristics: [{ dimensionId: diameter.id, nominal: 24 }, { dimensionId: note.id, nominal: 1.25 }],
  },
}

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'halv-readback-test-'))
  vi.stubEnv('HALV_CAD_PYTHON', join(root, 'python'))
  vi.stubEnv('HALV_CAD_DXF2DWG', join(root, 'dxf2dwg'))
  vi.stubEnv('HALV_CAD_DWGREAD', join(root, 'dwgread'))
})

afterEach(async () => {
  vi.unstubAllEnvs()
  run.mockReset()
  await rm(root, { recursive: true, force: true })
})

function request() {
  return {
    root, script: 'deliver_drawing.py', name: '阀杆', progress: vi.fn(),
    input: JSON.stringify(sheet.drawing), featureSheet: JSON.stringify(sheet),
  }
}

function converter(contents: string | undefined, pdf = true) {
  run.mockImplementation(async (_program, [, folder, stage, , name]) => {
    if (stage === 'convert') {
      await writeFile(join(folder, name + '.dwg'), dwg)
      if (contents !== undefined) await writeFile(join(folder, 'readback.json'), contents)
    }
    if (stage === 'render') {
      if (!pdf) throw new Error('PDF rendering failed')
      await writeFile(join(folder, name + '.pdf'), '%PDF-1.7'.padEnd(1200))
    }
  })
}

it.each([true, false])('binds the actual published UTF-8 sheet to the DWG, including on PDF failure (pdf=%s)', async (pdf) => {
  converter(JSON.stringify(report), pdf)
  const files = await deliverLocalDrawing(request())
  const output = dirname(files.dwgPath)
  const bytes = await readFile(join(output, '图纸特性.json'))
  expect(files.featureHash).toBe(createHash('sha256').update(bytes).digest('hex'))
  expect(files.pdfPath).toBe(pdf ? join(output, '阀杆.pdf') : undefined)
  expect(new Set(await readdir(output))).toEqual(new Set(['阀杆.dwg', '图纸特性.json', ...(pdf ? ['阀杆.pdf'] : [])]))
  const published: unknown = JSON.parse(bytes.toString('utf8'))
  expect(published).toEqual({ ...sheet, cadReadback: report })
  await expect(verifyReadback(report, files.dwgPath, entities)).resolves.toEqual(report)
  await writeFile(files.dwgPath, 'AC1015'.padEnd(1200, 'x'))
  await expect(verifyReadback(report, files.dwgPath, entities)).rejects.toThrow('摘要')
})

it('records an explicit empty readback for older converters, even if the incoming sheet contains stale readings', async () => {
  converter(undefined)
  const files = await deliverLocalDrawing({ ...request(), featureSheet: JSON.stringify({ ...sheet, cadReadback: report }) })
  const bytes = await readFile(join(dirname(files.dwgPath), '图纸特性.json'))
  expect(files.featureHash).toBe(createHash('sha256').update(bytes).digest('hex'))
  expect(JSON.parse(bytes.toString('utf8'))).toEqual({ ...sheet, cadReadback: null })
})

it('通用图同名形位框沿用原回读范围，法兰必须核对数值格', async () => {
  const frame = {
    id: 'flatness-dimension', type: 'feature_control_frame', insert: [10, 20], height: 8,
    cells: [{ symbol: 'flatness', width: 8 }, { value: '0.02', width: 16 }],
  }
  const drawing = { ...sheet.drawing, entities: [...entities, frame] }
  const options = { ...request(), input: JSON.stringify(drawing) }
  converter(JSON.stringify(report))
  const generic = await deliverLocalDrawing({ ...options, featureSheet: JSON.stringify({ ...sheet, drawing }) })
  expect(generic.featureHash).toBeDefined()
  const featureSheet = JSON.stringify({ ...sheet, drawing, flange: {} })
  await expect(deliverLocalDrawing({ ...options, featureSheet })).rejects.toThrow('回读尺寸数量')
  const reading = { dimensionId: frame.id, handle: 'AA', value: 0.02, anchor: [26, 24] }
  converter(JSON.stringify({ ...report, dimensions: [...report.dimensions, reading] }))
  const flange = await deliverLocalDrawing({ ...options, featureSheet })
  expect(flange.featureHash).toBeDefined()
})

it('requires a native angle report before publishing a new flange drawing', async () => {
  converter(undefined)
  const angle = { type: 'angular_dimension', id: 'cone-angle', expected: 90 }
  const featureSheet = JSON.stringify({ flange: {}, drawing: { entities: [angle] } })
  await expect(deliverLocalDrawing({ ...request(), featureSheet })).rejects.toThrow('缺少原生角度回读报告')
  expect(await readdir(root)).toEqual([])
})

it.each(['g2-counterbore-depth-dimension', 'g2-countersink-angle-dimension'])('交付 %s 必须有同组原生回读', async (id) => {
  const angular = id.includes('angle')
  const dimension = { type: angular ? 'angular_dimension' : 'linear_dimension', id, expected: angular ? 90 : 5 }
  const featureSheet = JSON.stringify({ flange: {}, drawing: { entities: [dimension] } })
  const options = { ...request(), featureSheet }
  converter(undefined)
  await expect(deliverLocalDrawing(options)).rejects.toThrow('多组孔位尺寸回读报告')
  const reading = { dimensionId: id, handle: 'CA', anchor: [8, 12], value: dimension.expected }
  converter(JSON.stringify({ ...report, dimensions: [{ ...reading, dimensionId: id.slice(3) }] }))
  await expect(deliverLocalDrawing(options)).rejects.toThrow('尺寸 ID')
  expect(await readdir(root)).toEqual([])
  converter(JSON.stringify({ ...report, dimensions: [reading] }))
  const files = await deliverLocalDrawing(options)
  const published = await readFile(join(dirname(files.dwgPath), '图纸特性.json'), 'utf8')
  expect(JSON.parse(published)).toMatchObject({ cadReadback: { dimensions: [reading] } })
})

it('附加锥销孔交付要求同组两端回读，拒绝缺报和借用主组同径读数', async () => {
  const nominal = { type: 'linear_dimension', id: 'g2-hole-dimension', expected: 8 }
  const other = { type: 'linear_dimension', id: 'g2-taper-other-dimension', expected: 9 }
  const featureSheet = JSON.stringify({ flange: {}, drawing: { entities: [nominal, other] } })
  const options = { ...request(), featureSheet }
  converter(undefined)
  await expect(deliverLocalDrawing(options)).rejects.toThrow('锥销孔两端直径回读报告')
  const first = { dimensionId: nominal.id, handle: 'CA', anchor: [0, 12], value: 8 }
  const last = { dimensionId: other.id, handle: 'CB', anchor: [0, -12], value: 9 }
  converter(JSON.stringify({ ...report, dimensions: [first] }))
  await expect(deliverLocalDrawing(options)).rejects.toThrow('回读尺寸数量')
  converter(JSON.stringify({ ...report, dimensions: [first, { ...last, dimensionId: 'taper-other-dimension' }] }))
  await expect(deliverLocalDrawing(options)).rejects.toThrow('尺寸 ID')
  expect(await readdir(root)).toEqual([])
  converter(JSON.stringify({ ...report, dimensions: [last, first] }))
  const files = await deliverLocalDrawing(options)
  const published = await readFile(join(dirname(files.dwgPath), '图纸特性.json'), 'utf8')
  expect(JSON.parse(published)).toMatchObject({ cadReadback: { dimensions: [last, first] } })
})

it('matches repeated sizes by ID, without inferring values for text or reordering the report', async () => {
  const path = join(root, 'same-size.dwg')
  await writeFile(path, dwg)
  const repeated = { ...report, dimensions: [depthReading, { ...diameterReading, value: 12 }] }
  const drawing = [{ ...diameter, expected: 12 }, note, length]
  await expect(verifyReadback(repeated, path, drawing)).resolves.toEqual(repeated)
})

it('keeps degrees distinct from radians in a mixed native dimension report', async () => {
  const path = join(root, 'cone.dwg')
  await writeFile(path, dwg)
  const angle = { type: 'angular_dimension', id: 'cone-angle', expected: 90 }
  const reading = { dimensionId: angle.id, handle: 'F3', value: 90, anchor: [-8, 6] }
  const mixed = { ...report, dimensions: [reading, diameterReading] }
  const drawing = [diameter, angle]
  await expect(verifyReadback(mixed, path, drawing)).resolves.toEqual(mixed)
  const wrong = { ...mixed, dimensions: [{ ...reading, value: Math.PI / 2 }, diameterReading] }
  await expect(verifyReadback(wrong, path, drawing)).rejects.toThrow('90°')
  await expect(verifyReadback({ ...mixed, dimensions: [diameterReading] }, path, drawing)).rejects.toThrow('数量')
})

it('preserves floating point noise but rejects a larger discrepancy even on a long axis', async () => {
  const path = join(root, 'long-axis.dwg')
  await writeFile(path, dwg)
  const drawing = [{ ...length, expected: 100000 }]
  const measurement = (value: number) => ({ ...report, dimensions: [{ ...depthReading, value }] })
  const observed = measurement(100000 + 5e-10)
  await expect(verifyReadback(observed, path, drawing)).resolves.toEqual(observed)
  await expect(verifyReadback(measurement(100000 + 2e-9), path, drawing)).rejects.toThrow('回读值')
})

it.each([
  { handle: '' }, { handle: '0000' }, { handle: 'xyz' }, { handle: '06e' },
  { dimensionId: '  ' }, { dimensionId: diameter.id }, { value: 0 }, { value: -1 },
  { value: Number.NaN }, { value: Infinity }, { value: '12' }, { anchor: [0] },
  { anchor: [0, 1, 2] }, { anchor: [1, -Infinity] }, { anchor: ['0', 1] }, { nominal: 12 },
])('rejects malformed or duplicate dimension records %#', (change) => {
  const dimensions = [{ ...depthReading, ...change }, diameterReading]
  expect(readbackSchema.safeParse({ ...report, dimensions }).success).toBe(false)
})

it.each([
  { schemaVersion: 2 }, { dwgSha256: 'invalid' }, { dimensions: null }, { dimensions: [depthReading, null] },
])('rejects malformed report fields %#', (change) => {
  expect(readbackSchema.safeParse({ ...report, ...change }).success).toBe(false)
})

it.each([
  { contents: '', issue: 'JSON' },
  { contents: 'null', issue: '格式' },
  { contents: JSON.stringify({ ...report, dwgSha256: 'f'.repeat(64) }), issue: '摘要' },
  { contents: JSON.stringify({ ...report, dimensions: [depthReading] }), issue: '数量' },
  { contents: JSON.stringify({ ...report, dimensions: [depthReading, { ...diameterReading, dimensionId: note.id }] }), issue: 'ID' },
  { contents: JSON.stringify({ ...report, dimensions: [diameterReading, { ...depthReading, value: 12.001 }] }), issue: '回读值' },
  { contents: JSON.stringify({ ...report, dimensions: [depthReading, depthReading] }), issue: '重复' },
])('stops before rendering and removes partial files on a bad report ($issue)', async ({ contents, issue }) => {
  converter(contents)
  await expect(deliverLocalDrawing(request())).rejects.toThrow(issue)
  expect(run.mock.calls.map(([, args]) => args[2])).toEqual(['build', 'convert'])
  expect(await readdir(root)).toEqual([])
})

it('requires a verified radius record for new stem drawings', async () => {
  const radius = { type: 'radius_dimension', id: 'slot-radius', expected: 4.5005 }
  const drawing = { ...sheet.drawing, entities: [...entities, radius] }
  const featureSheet = JSON.stringify({ ...sheet, stem: {}, drawing })
  const input = { ...request(), featureSheet }
  converter(undefined)
  await expect(deliverLocalDrawing(input)).rejects.toThrow('半径回读报告')
  converter(JSON.stringify(report))
  await expect(deliverLocalDrawing(input)).rejects.toThrow('数量')
  const reading = { dimensionId: radius.id, handle: 'AA', value: 4.501, anchor: [6, 5] }
  converter(JSON.stringify({ ...report, dimensions: [...report.dimensions, reading] }))
  await expect(deliverLocalDrawing(input)).rejects.toThrow('4.5005 mm')
  expect(await readdir(root)).toEqual([])
})

it('rejects a non-file report instead of treating it as an older converter', async () => {
  run.mockImplementation(async (_program, [, folder, stage, , name]) => {
    if (stage === 'convert') {
      await writeFile(join(folder, name + '.dwg'), dwg)
      await mkdir(join(folder, 'readback.json'))
    }
  })
  await expect(deliverLocalDrawing(request())).rejects.toThrow('报告文件无效')
  expect(await readdir(root)).toEqual([])
})

it('requires a matching sheet when a converter provides a report', async () => {
  converter(JSON.stringify(report))
  await expect(deliverLocalDrawing({
    root, script: 'deliver_drawing.py', name: '阀杆', progress: vi.fn(), input: '{}',
  })).rejects.toThrow('缺少对应的图纸特性清单')
  expect(await readdir(root)).toEqual([])
})

it('keeps estimated linear and diameter observations without inventing expected values', async () => {
  const path = join(root, 'estimated.dwg')
  await writeFile(path, dwg)
  const entities = [
    { type: 'linear_dimension', id: 'estimated-length', layer: 'DIMENSIONS' },
    { type: 'diameter_dimension', id: 'estimated-diameter', layer: 'DIMENSIONS' },
  ]
  const observed = { ...report, dimensions: [
    { dimensionId: 'estimated-length', handle: '6A', value: 12, anchor: [-12, 0] },
    { dimensionId: 'estimated-diameter', handle: '6E', value: 24, anchor: [160, 8.25] },
  ] }
  await expect(verifyReadback(observed, path, entities, false, true)).resolves.toEqual(observed)
})

it('publishes the uncalibrated readback on a restored drawing feature sheet', async () => {
  const drawing = { drawing_id: '2ab08a91-cd33-483e-a768-d720a8263c61', entities: [
    { type: 'linear_dimension', id: 'estimated-length', layer: 'DIMENSIONS' },
    { type: 'diameter_dimension', id: 'estimated-diameter', layer: 'DIMENSIONS' },
  ] }
  const restoredReport = { ...report, dimensions: [
    { dimensionId: 'estimated-length', handle: '6A', value: 12, anchor: [-12, 0] },
    { dimensionId: 'estimated-diameter', handle: '6E', value: 24, anchor: [160, 8.25] },
  ] }
  converter(JSON.stringify(restoredReport))
  const files = await deliverLocalDrawing({ root, script: 'deliver_drawing.py', name: '还原图', progress: vi.fn(),
    input: JSON.stringify(drawing), featureSheet: JSON.stringify({ versionId: drawing.drawing_id,
      restore: { sessionId: 'restore-session', jobId: drawing.drawing_id, revision: 2, mode: 'estimated' }, drawing }) })
  const published: unknown = JSON.parse(await readFile(join(dirname(files.dwgPath), '图纸特性.json'), 'utf8'))
  expect(published).toMatchObject({ restore: { mode: 'estimated' }, cadReadback: restoredReport })
})

it.each([
  { type: 'linear_dimension', expected: 12 },
  { type: 'linear_dimension', id: length.id },
  { ...length, id: diameter.id },
  { ...length, expected: Number.NaN },
  { ...length, expected: 0 },
])('requires a unique ID and a valid expected value on each manifest dimension %#', async (invalid) => {
  const path = join(root, 'bad-manifest.dwg')
  await writeFile(path, dwg)
  await expect(verifyReadback(report, path, [diameter, invalid])).rejects.toThrow('图纸特性清单')
})
