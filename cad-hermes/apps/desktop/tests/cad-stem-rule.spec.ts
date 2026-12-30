/**
 * B108/B109. Main owns the selected square dimension and its release across delivery and replay.
 * @author wwj
 */
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readFeatureSheet } from '../src/cad-feature-sheet.ts'
import * as delivery from '../src/cad-local-delivery.ts'
import { createLocalCadChannel, type LocalCadChannel } from '../src/cad-local-drawing.ts'
import { resolvePart, stemVersion } from '../src/cad-part-version.ts'
import * as rules from '../src/cad-rule.ts'
import type { RuleScope, SquareRule } from '../src/cad-rule-contract.ts'
import { stemInspection } from '../src/cad-stem-manifest.ts'

vi.mock('../src/cad-request-log.ts', () => ({ logCadRequest: vi.fn() }))

const session = 'B109'
const drawingId = '6de31263-2a85-4d41-affc-2618259e944d'
const revisionId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const scope: RuleScope = { series: 'S01', operation: '铣方', end: 'left' }
const rule: SquareRule = {
  ...scope, releaseId: 'c8252fc0-8145-4977-966e-f4f599ccfc0e', version: 1, side: 14,
  location: '企标 A 第 4 页表 2', validFrom: '2025-01-01', validUntil: null,
}
const square = { length: 18, angleDegrees: 0 }
const left = { diameter: 30, length: 50 }
const right = { diameter: 40, length: 70 }
const recipe = { units: 'mm' as const, segments: [{ ...left, square: { ...square, side: 14 } }, right] }
const scoped = { ...recipe, ruleScope: scope, segments: [{ ...left, square }, right] }
const frozen = { drawingId, recipe, ruleScope: scope, squareRule: rule }

afterEach(() => { vi.restoreAllMocks() })

function workspace() {
  const records = new Map<string, delivery.LocalDrawingFiles>()
  const publish = vi.spyOn(delivery, 'deliverLocalDrawing').mockImplementation(async () => ({ dwgPath: 'stem.dwg' }))
  const archive = vi.fn(() => ({ save: vi.fn(), failed: vi.fn() }))
  const channel = () => createLocalCadChannel('test', 'test.py', vi.fn(),
    (_, id, files) => { records.set(id, files) }, undefined, undefined, undefined, undefined, archive,
    undefined, async (owner, id) => owner === session ? records.get(id) : undefined)
  return { records, publish, archive, channel }
}

function reply(channel: LocalCadChannel, stem: object) {
  return new Promise<unknown>((resolve) => {
    const receive = channel.attach({ connected: true, send(message) { resolve(message); return true }, kill: vi.fn() },
      { fail: vi.fn(), stopping: () => false })
    receive({ type: 'halv-cad-local', operation: 'draw', sessionId: session, requestId: drawingId,
      input: JSON.stringify({ stem }) })
  })
}

it('uses only the explicitly selected end and rejects injected snapshots or incomplete opposite ends', async () => {
  const lookup = vi.spyOn(rules, 'resolveSquareRule').mockResolvedValue(rule)
  const resolve = (stem: object) => resolvePart({ stem }, session, drawingId)
  expect((await resolve(recipe)).stem).toEqual({ drawingId, recipe })
  await expect(resolve({ ...scoped, ruleScope: undefined })).rejects.toThrow()
  await expect(resolve({ ...scoped, squareRule: rule })).rejects.toThrow()
  await expect(resolve({ ...scoped, ruleScope: { ...scope, series: ' ' } })).rejects.toThrow()
  await expect(resolve({ ...scoped, ruleScope: { ...scope, end: 'right' } })).rejects.toThrow('右端')
  await expect(resolve({ ...scoped, segments: [{ ...left, square }, { ...right, square }] })).rejects.toThrow('其他方头')
  expect(lookup).not.toHaveBeenCalled()
  expect((await resolve({ ...recipe, ruleScope: scope })).stem).toEqual(frozen)
  expect(lookup).toHaveBeenCalledExactlyOnceWith(scope)
  await expect(resolve({ ...scoped, segments: [{ ...left, diameter: 19, square }, right] })).rejects.toThrow('对角线')
  lookup.mockRejectedValueOnce(new Error('企业规则读取失败'))
  await expect(resolve({ ...recipe, ruleScope: scope })).rejects.toThrow('企业规则读取失败')
})

it('shows both sources and a micrometre-accurate difference before delivery', async () => {
  const { channel, publish, archive } = workspace()
  vi.spyOn(rules, 'resolveSquareRule').mockResolvedValue(rule)
  const segments = [{ ...left, square: { ...square, side: 13.999, original: '合同 A1' } }, right]
  await expect(channel().draw(JSON.stringify({ stem: { ...scoped, segments } }), session, drawingId))
    .rejects.toThrow(/左端方头.*合同 A1.*13\.999 mm.*版本 1.*第 4 页表 2.*14 mm.*相差 0\.001 mm.*取消选用企标/u)
  expect(publish).not.toHaveBeenCalled()
  expect(archive).not.toHaveBeenCalled()
})

it('retains an explicit miss across retries and revisions, and requires manual side on a miss', async () => {
  const { channel, publish, archive } = workspace()
  const lookup = vi.spyOn(rules, 'resolveSquareRule').mockResolvedValue(null)
  await expect(resolvePart({ stem: scoped }, session, drawingId)).rejects.toThrow('补填方头对边')
  const input = { ...recipe, ruleScope: scope }
  const expected = { drawingId, ruleScope: scope, recipe }
  const result = await reply(channel(), input)
  expect(result).toHaveProperty('value', expect.stringContaining(`阀杆版本 ID: ${drawingId}\nDWG: stem.dwg`))
  expect(archive).toHaveBeenCalledExactlyOnceWith(session, drawingId, expected)
  lookup.mockResolvedValue(rule)
  expect(await reply(channel(), input)).toEqual(result)
  const edit = { parentId: drawingId, units: 'mm', segments: [left, { ...right, length: 80 }] }
  const revision = await channel().draw(JSON.stringify({ stem: edit }), session, revisionId)
  expect(revision.stem?.ruleScope).toEqual(scope)
  expect(revision.stem?.squareRule).toBeUndefined()
  expect(publish).toHaveBeenCalledTimes(2)
  expect(lookup).toHaveBeenCalledTimes(2)
})

it('reuses the initial match after rollback, including inherited cuts, archive input and the host reply', async () => {
  const { channel, records, publish, archive } = workspace()
  const lookup = vi.spyOn(rules, 'resolveSquareRule').mockResolvedValueOnce(rule).mockResolvedValue(null)
  const result = await reply(channel(), scoped)
  expect(result).toHaveProperty('value', expect.stringContaining(
    `阀杆版本 ID: ${drawingId}\n方头企标: 左端 □14 mm · 版本 1\nDWG: stem.dwg`))
  expect(records.get(drawingId)?.stem).toEqual(frozen)
  expect(archive).toHaveBeenCalledExactlyOnceWith(session, drawingId, frozen)
  expect(await reply(channel(), scoped)).toEqual(result)
  const draw = (stem: object, id = drawingId) => channel().draw(JSON.stringify({ stem }), session, id)
  await expect(draw({ ...scoped, ruleScope: { ...scope, operation: '精铣' } })).rejects.toThrow('其他图纸')
  await expect(draw({ ...scoped, segments: [{ ...left, square }, { ...right, length: 80 }] })).rejects.toThrow('其他图纸')
  const edit = { units: 'mm', parentId: drawingId, segments: [left, { ...right, length: 80 }] }
  const revise = (first: object) => draw({ ...edit, segments: [first, right] }, revisionId)
  await expect(revise(left)).rejects.toThrow('相同')
  await expect(revise({ ...left, diameter: 18 })).rejects.toThrow('对角线')
  await expect(revise({ ...left, square: { ...square, side: 15 } })).rejects.toThrow(/原图冻结企标.*相差 1 mm/u)
  await expect(revise({ ...left, square: null })).rejects.toThrow('保留该端方头')
  await expect(draw({ ...edit, ruleScope: scope }, revisionId)).rejects.toThrow()
  const revision = await draw(edit, revisionId)
  expect(revision.stem).toMatchObject({ parentId: drawingId, drawingId, ruleScope: scope, squareRule: rule })
  expect(archive).toHaveBeenLastCalledWith(session, revisionId, revision.stem)
  expect(await draw(edit, revisionId)).toEqual(revision)
  expect(records.get(drawingId)?.stem).toEqual(frozen)
  expect(publish).toHaveBeenCalledTimes(2)
  expect(lookup).toHaveBeenCalledExactlyOnceWith(scope)
})

it('binds the right-hand decimal dimension to the same source in Python input, inspection and the stored sheet', async () => {
  const { publish, channel, records } = workspace()
  const target: RuleScope = { ...scope, end: 'right' }
  const release = { ...rule, ...target, side: 14.5, version: 2 }
  vi.spyOn(rules, 'resolveSquareRule').mockResolvedValue(release)
  const segments = [recipe.segments[0], { ...right, square: { ...square, original: '加工图 B' } }]
  const response = await reply(channel(), { units: 'mm', ruleScope: target, segments })
  expect(response).toHaveProperty('value', expect.stringContaining('方头企标: 右端 □14.5 mm · 版本 2\nDWG:'))
  const stem = stemVersion.parse(records.get(drawingId)?.stem)
  const deliveryInput = publish.mock.calls[0]![0]
  const drawing: unknown = JSON.parse(deliveryInput.input)
  expect(drawing).toMatchObject({ stem })
  expect(drawing).toHaveProperty('entities', expect.arrayContaining([
    expect.objectContaining({ id: 'stem-detail-2-square-side-dimension', expected: 14.5 }),
  ]))
  const inspection = stemInspection(stem.recipe, drawingId, stem.squareRule)
  expect(inspection.ruleVersion).toContain('square/v2/' + release.releaseId)
  const sides = inspection.characteristics.filter(item => item.parameter === 'side')
  expect(sides[0]).toMatchObject({ nominal: 14, source: { status: '待核对原始要求' } })
  expect(sides[1]).toMatchObject({ nominal: 14.5, source: { original: '加工图 B' } })
  expect(sides[1]?.source.status).toContain(rule.location)
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'halv-stem-rule-')))
  try {
    const files = { jobId: drawingId, dwgPath: join(folder, 'stem.dwg'), stem }
    const path = join(folder, '图纸特性.json')
    const contents = deliveryInput.featureSheet!
    await writeFile(path, contents)
    expect((await readFeatureSheet(files)).sheet.inspection).toMatchObject({ ruleVersion: inspection.ruleVersion })
    await writeFile(path, contents.replace(inspection.ruleVersion, 'stem-machining/1'))
    await expect(readFeatureSheet(files)).rejects.toThrow('方头企标版本')
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('rejects a saved release detached from its scope or nominal dimension', () => {
  for (const change of [
    { ruleScope: undefined }, { ruleScope: { ...scope, operation: '精铣' } },
    { squareRule: { ...rule, side: 15 } }, { squareRule: { ...rule, end: 'right' } },
  ]) expect(stemVersion.safeParse({ ...frozen, ...change }).success).toBe(false)
})
