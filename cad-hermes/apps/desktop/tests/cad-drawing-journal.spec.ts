import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DrawingEvent, DrawingSave, DrawingSaveResult } from '../src/cad-drawing-events.ts'
import { CadDrawingIpc } from '../src/cad-drawing-ipc.ts'
import { CadDrawingSession } from '../src/cad-drawing-session.ts'
import type { CadDrawingSaveRunner } from '../src/cad-drawing-save.ts'
import type { FlangeRecipe } from '../src/cad-flange.ts'

const recipe: FlangeRecipe = { units: 'mm', outerDiameter: 200, boreDiameter: 100, holeCount: 4,
  holeDiameter: 18, pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise' }
const sessionId = 'journal-test'
let directory: string
let journal: string
let connection: string
const readiness = { current: () => connection }
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'cad-drawing-journal-'))
  journal = join(directory, `${createHash('sha256').update(sessionId).digest('hex')}.json`)
  connection = 'native-first'
})
afterEach(() => { rmSync(directory, { recursive: true, force: true }) })

const endpoint = (runner?: CadDrawingSaveRunner) => new CadDrawingIpc(directory, readiness, 10, () => true, undefined, runner)
const read = (ipc: CadDrawingIpc, jobId: string) => ipc.invoke({ action: 'read', sessionId, jobId, afterSeq: 0 })
const save = (ipc: CadDrawingIpc, jobId: string) => ipc.invoke({ action: 'save', sessionId, jobId })
const windowsDevicePaths = [
  'C:\\output\\NUL.dwg', 'C:\\output\\nUl.tar.DWG', 'C:\\output\\AUX .dwg',
  'C:\\output\\COM¹.dwg', 'C:\\output\\lpt³.dwg', 'C:\\output\\COM9.dwg',
  'C:\\con\\法兰.dwg', 'C:/output/PrN.cache/法兰.dwg',
  '\\\\server\\share\\LPT2 \\法兰.dwg', 'C:\\output.\\法兰.dwg',
]
it('reopens uncertain draft creation without dispatch and accepts only an inspected draft identity', async () => {
  const ipc = endpoint()
  const jobId = await ipc.invoke({ action: 'start', sessionId, recipe }) as string
  await ipc.invoke({ action: 'confirm', sessionId, jobId, revision: 1 })
  ipc.draft(sessionId, jobId, { type: 'draft_pending' })
  const restarted = endpoint()
  expect(await read(restarted, jobId)).toMatchObject({ phase: 'reconciling', snapshot: { pendingDraft: true } })
  expect(() => restarted.nextBatch(sessionId, jobId, 'another')).toThrow('drawing_requires_reconciliation')
  restarted.draft(sessionId, jobId, { type: 'draft_checked', documentId: 'original' })
  expect(restarted.nextBatch(sessionId, jobId, 'original')).toMatchObject({ documentId: 'original', sequence: 1 })
  expect(await read(endpoint(), jobId)).toMatchObject({ phase: 'reconciling', snapshot: { documentId: 'original' } })
})
async function draw(ipc: CadDrawingIpc) {
  const jobId = await ipc.invoke({ action: 'start', sessionId, recipe }) as string
  await ipc.invoke({ action: 'confirm', sessionId, jobId, revision: 1 })
  const receipts = Array.from({ length: 3 }, () => {
    const batch = ipc.nextBatch(sessionId, jobId, 'draft')!
    const receipt = { ...batch, checkpointSaved: true, entityCount: batch.operations.length }
    ipc.acknowledge(sessionId, receipt)
    return receipt
  })
  return { jobId, receipts }
}

it('reopens a lawful legacy draft and rejects corrupt journals before dispatch or rewrite', async () => {
  const { jobId } = await draw(endpoint())
  const original: { version: number; events: DrawingEvent[] } = JSON.parse(readFileSync(journal, 'utf8'))
  const write = (value: unknown) => writeFileSync(journal, JSON.stringify(value))
  const list = () => endpoint().invoke({ action: 'list', sessionId })
  const legacy = original.events.filter(event => event.data.type !== 'batch_dispatched').map((event, i) => ({ ...event, seq: i + 1 }))
  write({ version: 1, events: legacy })
  await expect(list()).resolves.toMatchObject([{ phase: 'reconciling', legacyDraft: true, snapshot: { batches: expect.arrayContaining(legacy.slice(2).map(event => event.data)) } }])
  write({ ...original, version: 2 })
  await expect(list()).rejects.toThrow('unsupported_cad_journal')
  writeFileSync(journal, '{')
  await expect(list()).rejects.toThrow('invalid_cad_journal')
  writeFileSync(journal, Buffer.concat([Buffer.from('{"version":1,"events":[],"'), Buffer.of(0xff), Buffer.from('":0}')]))
  await expect(list()).rejects.toMatchObject({ message: 'invalid_cad_journal', cause: expect.any(TypeError) })
  const next = { jobId, seq: original.events.length + 1, time: 0 }
  const started = (path: string, documentId = 'draft') => ({ ...next, data: { type: 'save_started', save: { jobId, attemptId: 'attempt', documentId, path } } })
  const target = join(directory, 'drawing.dwg')
  const last = original.events.at(-1)!
  const corrupt = [
    [...original.events, { ...next, data: { type: 'unknown' } }],
    [...original.events, last],
    [...original.events.slice(0, -2), last],
    [...original.events.slice(0, -1), { ...last, data: { ...last.data, entityCount: 99 } }],
    [...original.events, { ...next, data: { type: 'completed', artifactPath: target } }],
    [...original.events, { ...next, data: { type: 'cancelled' } }, { ...next, seq: next.seq + 1, data: { type: 'confirmed', revision: 1 } }],
    [...original.events, started('relative.dwg')],
    [...original.events, started(join(directory, 'script.exe'))],
    [...original.events, started(`${target}\u0000`)],
    [...original.events, started(target, 'wrong-draft')],
    [...original.events, { ...next, data: { type: 'completed' } }],
    ...(process.platform === 'win32' ? windowsDevicePaths.map(path => [...original.events, started(path)]) : []),
  ]
  for (const events of corrupt) {
    write({ version: 1, events })
    const damaged = readFileSync(journal, 'utf8')
    await expect(list()).rejects.toThrow('invalid_cad_journal')
    await expect(endpoint().invoke({ action: 'start', sessionId, recipe })).rejects.toThrow('invalid_cad_journal')
    expect(readFileSync(journal, 'utf8')).toBe(damaged)
  }
})

it.skipIf(process.platform !== 'win32')('rejects device destinations before saving and reopens ordinary Windows DWG paths', async () => {
  const choosePath = vi.fn<() => Promise<string | undefined>>()
  const runSave = vi.fn(async () => 'saved' as const)
  const ipc = endpoint({ timeoutMs: 1000, choosePath, save: runSave, open: async () => {} })
  const { jobId } = await draw(ipc)
  const before = readFileSync(journal, 'utf8')
  for (const path of [...windowsDevicePaths, 'relative.dwg', '\\root-relative.dwg', 'C:drive-relative.dwg']) {
    choosePath.mockResolvedValueOnce(path)
    await expect(save(ipc, jobId)).rejects.toThrow('invalid_cad_save_path')
  }
  expect(runSave).not.toHaveBeenCalled()
  expect(readFileSync(journal, 'utf8')).toBe(before)
  for (const path of ['C:/output/法兰 图纸.DWG', 'C:\\output\\NUL-AUX.COM0.LPT10.dwg', '\\\\server\\share\\图纸\\法兰.dwg']) {
    const fresh = await draw(ipc)
    choosePath.mockResolvedValueOnce(path)
    await save(ipc, fresh.jobId)
    await expect(read(endpoint(), fresh.jobId)).resolves.toMatchObject({ phase: 'completed', snapshot: { artifactPath: path } })
  }
})

it('blocks live writers after timeout and requires positive verification after reopening', async () => {
  let request: DrawingSave | undefined
  let complete: ((result: DrawingSaveResult) => void) | undefined
  const verifyStopped = vi.fn<NonNullable<CadDrawingSaveRunner['verifyStopped']>>()
  const runner = { timeoutMs: 10, choosePath: async () => join(directory, 'drawing.dwg'), open: async () => {}, verifyStopped,
    save: vi.fn((pending: DrawingSave) => {
      request = pending
      return new Promise<DrawingSaveResult>(resolve => { complete = resolve })
    }),
  }
  const first = endpoint(runner)
  const { jobId, receipts } = await draw(first)
  await save(first, jobId)
  const attemptId = request!.attemptId
  expect(() => first.reconcile(sessionId, jobId, 'draft', receipts, attemptId)).toThrow('cad_save_in_progress')
  const restarted = endpoint(runner)
  await read(restarted, jobId)
  restarted.reconcile(sessionId, jobId, 'draft', receipts, attemptId)
  await expect(read(restarted, jobId)).resolves.toMatchObject({ phase: 'reconciling', snapshot: { pendingSave: request } })
  await expect(save(restarted, jobId)).rejects.toThrow('cad_save_unavailable')
  complete?.('saved')
  verifyStopped.mockImplementationOnce(() => { connection = 'native-second'; return 'saved' })
  expect(() => restarted.reconcile(sessionId, jobId, 'draft', receipts, attemptId)).toThrow('cad_not_ready')
  verifyStopped.mockReturnValue('saved')
  expect(() => restarted.reconcile(sessionId, jobId, 'draft', receipts.slice(0, 2), attemptId)).toThrow('cad_checkpoint_mismatch')
  await expect(read(restarted, jobId)).resolves.toMatchObject({ phase: 'reconciling', snapshot: { pendingSave: request } })
  restarted.reconcile(sessionId, jobId, 'draft', receipts, attemptId)
  await expect(read(endpoint(), jobId)).resolves.toMatchObject({ phase: 'completed', snapshot: { artifactPath: request!.path } })
  expect(runner.save).toHaveBeenCalledTimes(1)
})

it('reopens a failed save only after validating the original draft checkpoints', async () => {
  const runner = {
    timeoutMs: 1000, choosePath: () => Promise.resolve(join(directory, 'drawing.dwg')),
    open: vi.fn(), save: vi.fn<() => Promise<DrawingSaveResult>>().mockResolvedValueOnce('failed').mockResolvedValue('saved'),
  }
  const ipc = endpoint(runner)
  const { jobId, receipts } = await draw(ipc)
  await save(ipc, jobId)
  const reopened = endpoint(runner)
  await expect(read(reopened, jobId)).resolves.toMatchObject({ phase: 'reconciling', cadReady: false })
  await expect(save(reopened, jobId)).rejects.toThrow('cad_save_unavailable')
  reopened.reconcile(sessionId, jobId, 'draft', receipts)
  await expect(read(reopened, jobId)).resolves.toMatchObject({ phase: 'failed', cadReady: true })
  await save(reopened, jobId)
  await expect(read(reopened, jobId)).resolves.toMatchObject({ phase: 'completed' })
  expect(runner.save).toHaveBeenCalledTimes(2)
})

it('keeps the durable pending save after a failed result write and a connection switch', async () => {
  const backup = `${journal}.backup`
  let request: DrawingSave | undefined
  let failWrite = true
  const runner = { timeoutMs: 1000, choosePath: async () => join(directory, 'drawing.dwg'), open: async () => {},
    save: vi.fn(async (pending: DrawingSave, _signal: AbortSignal, boundConnection: string) => {
      expect(boundConnection).toBe('native-first')
      request = pending
      if (failWrite) {
        renameSync(journal, backup)
        mkdirSync(journal)
      } else connection = 'replacement'
      return 'saved' as const
    }),
    verifyStopped: () => 'failed' as const,
  }
  const ipc = endpoint(runner)
  const { jobId, receipts } = await draw(ipc)
  renameSync(journal, backup)
  mkdirSync(journal)
  await expect(save(ipc, jobId)).rejects.toThrow()
  expect(runner.save).not.toHaveBeenCalled()
  expect(readdirSync(directory).some(name => name.endsWith('.tmp'))).toBe(false)
  rmdirSync(journal)
  renameSync(backup, journal)
  await expect(save(ipc, jobId)).rejects.toThrow()
  await expect(read(ipc, jobId)).resolves.toMatchObject({ phase: 'reconciling', snapshot: { pendingSave: request } })
  rmdirSync(journal)
  renameSync(backup, journal)
  const restarted = endpoint(runner)
  await expect(read(restarted, jobId)).resolves.toMatchObject({ phase: 'reconciling', snapshot: { pendingSave: request } })
  renameSync(journal, backup)
  mkdirSync(journal)
  expect(() => restarted.reconcile(sessionId, jobId, 'draft', receipts, request!.attemptId)).toThrow()
  await expect(read(restarted, jobId)).resolves.toMatchObject({ phase: 'reconciling', snapshot: { pendingSave: request } })
  rmdirSync(journal)
  renameSync(backup, journal)
  restarted.reconcile(sessionId, jobId, 'draft', receipts, request!.attemptId)
  failWrite = false
  await expect(save(restarted, jobId)).rejects.toThrow('cad_not_ready')
  await expect(read(restarted, jobId)).resolves.toMatchObject({ phase: 'reconciling', snapshot: { pendingSave: request } })
  expect(new CadDrawingSession(journal, readiness, 10).read(jobId, 0).snapshot.artifactPath).toBeUndefined()
})

it('does not bind a draft when writing its first dispatch fails', async () => {
  const ipc = endpoint()
  const jobId = await ipc.invoke({ action: 'start', sessionId, recipe }) as string
  await ipc.invoke({ action: 'confirm', sessionId, jobId, revision: 1 })
  const backup = `${journal}.backup`
  renameSync(journal, backup)
  mkdirSync(journal)
  expect(() => ipc.nextBatch(sessionId, jobId, 'first-draft')).toThrow()
  rmdirSync(journal)
  renameSync(backup, journal)
  expect(ipc.nextBatch(sessionId, jobId, 'replacement-draft')).toMatchObject({ documentId: 'replacement-draft', sequence: 1 })
  await expect(read(endpoint(), jobId)).resolves.toMatchObject({ snapshot: { documentId: 'replacement-draft' } })
})
