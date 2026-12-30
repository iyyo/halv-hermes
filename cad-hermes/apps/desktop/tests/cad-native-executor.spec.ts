import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { CadDrawingIpc } from '../src/cad-drawing-ipc.ts'
import { CadNativeExecutor } from '../src/cad-native-executor.ts'
import { CadNativeReadiness } from '../src/cad-native-readiness.ts'
import { CadNativeSaveRunner } from '../src/cad-native-save-runner.ts'
import { recoverNativeDrawing } from '../src/cad-native-recovery.ts'
import { CadNativeHost } from '../src/cad-native-host.ts'
import type { CadExecutionPipe } from '../src/cad-native-protocol.ts'

const identity = { product: 'AutoCAD', version: '25.1', pid: 150 }
const envelope = { connectionId: 'connection-a', pid: 150 }
const recipe = { units: 'mm', outerDiameter: 200, boreDiameter: 100, holeCount: 4,
  holeDiameter: 18, pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise' }
const cleanup: (() => void)[] = []
afterEach(() => { for (const dispose of cleanup.splice(0).reverse()) dispose() })

async function fixture(override?: CadExecutionPipe['request']) {
  const native = new CadNativeReadiness(async () => ({ state: 'not_installed', candidates: [] }))
  const calls: string[] = []
  const pipe: CadExecutionPipe = { ...identity,
    hello: async challenge => ({ ...identity, ...envelope, protocolVersion: 1, pluginBuild: 'test', challenge }),
    onDisconnect: () => () => {},
    async request(operation, payload, signal) {
      if (operation === 'probe') return { ...envelope, ...payload, saved: true, reopened: true, verified: true, disposable: true }
      calls.push(operation)
      if (override) return override(operation, payload, signal)
      if (operation === 'createDraft') return { ...envelope, ...payload, documentId: 'draft-a' }
      if (operation === 'applyBatch') {
        const batch = payload as { operations: readonly object[] }
        return { ...envelope, ...payload, checkpointSaved: true, entityCount: batch.operations.length }
      }
      return { ...envelope, ...payload, result: 'saved', writerStopped: true, reopened: true, verified: true }
    },
  }
  expect(await native.attach(pipe)).toBe(true)
  cleanup.push(() => native.disconnect())
  const dir = mkdtempSync(join(tmpdir(), 'cad-native-host-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const files = { choosePath: async () => 'C:/isolated/result.dwg', open: vi.fn(async () => {}) }
  const save = new CadNativeSaveRunner(native, files)
  const ipc = new CadDrawingIpc(dir, native, 10, () => true, undefined, save)
  const executor = new CadNativeExecutor(ipc, native, 50)
  cleanup.push(() => executor.dispose())
  const host = new CadNativeHost(ipc, native, save, executor, 10)
  const invoke = (action: string, more: object = {}) => host.invoke({ action, sessionId: 'session', ...more })
  const jobId = await invoke('start', { recipe }) as string
  return { native, calls, save, invoke, jobId, files, ipc, executor }
}

it('runs persisted confirmation through the production IPC and verifies the final export', async () => {
  const { invoke, jobId, calls, files } = await fixture()
  await invoke('confirm', { jobId, revision: 1 })
  await vi.waitFor(async () => expect(await invoke('read', { jobId, afterSeq: 0 })).toMatchObject({ phase: 'saving' }))
  expect(calls).toEqual(['createDraft', 'applyBatch', 'applyBatch', 'applyBatch'])
  await invoke('save', { jobId })
  expect(await invoke('read', { jobId, afterSeq: 0 })).toMatchObject({ phase: 'completed' })
  await invoke('open', { jobId })
  expect(files.open).toHaveBeenCalledWith('C:/isolated/result.dwg', false)
})

it.each(['found', 'absent', 'unknown', 'running'])('checks uncertain draft creation before retry (%s)', async outcome => {
  let creations = 0
  const { invoke, jobId, calls, ipc } = await fixture(async (operation, payload) => {
    if (operation === 'createDraft') {
      creations++
      if (creations === 1) throw new Error('disk_failed')
      return { ...envelope, ...payload, documentId: 'draft-a' }
    }
    if (operation === 'inspectDraft') return { ...envelope, ...payload, result: outcome,
      writerStopped: outcome !== 'running', ...(outcome === 'found' ? { documentId: 'draft-a' } : {}) }
    return { ...envelope, ...payload, checkpointSaved: true, entityCount: batchEntityCount(payload) }
  })
  await invoke('confirm', { jobId, revision: 1 })
  await vi.waitFor(async () => expect(await invoke('read', { jobId, afterSeq: 0 })).toMatchObject({ phase: 'reconciling', snapshot: { pendingDraft: true } }))
  if (outcome === 'unknown' || outcome === 'running') {
    await expect(invoke('retry-draft', { jobId })).rejects.toThrow('cad_draft_outcome_unknown')
    expect(ipc.snapshot('session', jobId).pendingDraft).toBe(true)
  } else {
    await invoke('retry-draft', { jobId })
    await vi.waitFor(async () => expect(await invoke('read', { jobId, afterSeq: 0 })).toMatchObject({ phase: 'saving' }))
  }
  expect(calls.filter(call => call === 'createDraft')).toHaveLength(outcome === 'absent' ? 2 : 1)
})

it('keeps cancelled uncertain draft creation from dispatching late batches', async () => {
  let finish: ((value: unknown) => void) | undefined
  const { invoke, jobId, calls } = await fixture(async () => new Promise(resolve => { finish = resolve }))
  await invoke('confirm', { jobId, revision: 1 })
  await vi.waitFor(() => expect(finish).toBeDefined())
  await invoke('cancel', { jobId })
  finish!({ ...envelope, jobId, documentId: 'draft-a' })
  await expect(invoke('retry-draft', { jobId })).rejects.toThrow('cad_draft_retry_unavailable')
  expect(calls).toEqual(['createDraft'])
})

it.each(['timeout', 'cancel', 'wrong-pid'])('pauses an uncertain batch and ignores its late receipt (%s)', async mode => {
  let finish: (() => void) | undefined
  const { invoke, jobId, calls } = await fixture(async (operation, payload) => {
    if (operation === 'createDraft') return { ...envelope, ...payload, documentId: 'draft-a' }
    return new Promise(resolve => { finish = () => resolve({ ...envelope, pid: mode === 'wrong-pid' ? 151 : 150,
      ...payload, checkpointSaved: true, entityCount: 2 }) })
  })
  await invoke('confirm', { jobId, revision: 1 })
  await vi.waitFor(() => expect(finish).toBeDefined())
  if (mode === 'cancel') await invoke('cancel', { jobId })
  if (mode === 'wrong-pid') finish!()
  await vi.waitFor(async () => expect(await invoke('read', { jobId, afterSeq: 0 })).toMatchObject({ phase: 'reconciling' }))
  finish!()
  await new Promise(resolve => setTimeout(resolve, 5))
  expect(await invoke('read', { jobId, afterSeq: 0 })).toMatchObject({ snapshot: { batches: [] } })
  expect(calls.filter(call => call !== 'cancel')).toEqual(['createDraft', 'applyBatch'])
})

it('rejects a successful save for another document and leaves the journal paused', async () => {
  const { save, native } = await fixture(async (_operation, payload) => ({ ...envelope, ...payload,
    documentId: 'wrong', result: 'saved', writerStopped: true, reopened: true, verified: true }))
  const request = { attemptId: 'attempt', jobId: 'job', documentId: 'draft', path: 'C:/isolated/result.dwg' }
  await expect(save.save(request, new AbortController().signal, native.current()!)).rejects.toThrow('invalid_cad_save')
  expect(save.verifyStopped(request, native.current()!)).toBeUndefined()
})

it('keeps hello-only and invalid disposable probes unready', async () => {
  const native = new CadNativeReadiness()
  const pipe: CadExecutionPipe = { ...identity,
    hello: async challenge => ({ ...identity, ...envelope, protocolVersion: 1, pluginBuild: 'test', challenge }),
    onDisconnect: () => () => {}, request: async () => ({ ...envelope, saved: true }) }
  expect(await native.attach(pipe)).toBe(false)
  expect(native.current()).toBeUndefined()
})

it('invalidates a pending native operation when its connection disconnects', async () => {
  const { native } = await fixture(async () => new Promise(() => {}))
  const operation = native.request(native.current()!, 'createDraft', { jobId: 'job' }, new AbortController().signal)
  native.disconnect()
  await expect(operation).rejects.toThrow('cad_native_interrupted')
  expect(native.current()).toBeUndefined()
})

it('requires matching inspected writer termination and rejects unsafe system selections', async () => {
  const { native, save, files } = await fixture()
  const request = { attemptId: 'attempt', jobId: 'job', documentId: 'draft', path: 'C:/isolated/result.dwg' }
  expect(save.verifyStopped(request, native.current()!)).toBeUndefined()
  await save.inspect(request)
  expect(save.verifyStopped(request, native.current()!)).toBe('saved')
  expect(save.verifyStopped({ ...request, path: 'C:/isolated/other.dwg' }, native.current()!)).toBeUndefined()
  files.choosePath = async () => 'C:/isolated/CON.dwg'
  await expect(save.choosePath()).rejects.toThrow('invalid_cad_save_path')
  native.disconnect()
  expect(save.verifyStopped(request, 'connection-a')).toBeUndefined()
})

function batchEntityCount(payload: object): number {
  if ('operations' in payload && Array.isArray(payload.operations)) return payload.operations.length
  throw new Error('Expected batch operations in the request')
}

it.each(['saved', 'failed'])('checks the original save once across polling and manual recovery (%s)', async (result) => {
  const receipts: object[] = []
  let stopped = false
  const { invoke, jobId, ipc, calls } = await fixture(async (operation, payload) => {
    if (operation === 'createDraft') return { ...envelope, ...payload, documentId: 'draft-a' }
    if (operation === 'applyBatch') {
      const receipt = { ...payload, checkpointSaved: true, entityCount: batchEntityCount(payload) }
      receipts.push(receipt)
      return { ...envelope, ...receipt }
    }
    if (operation === 'save') throw new Error('lost save acknowledgement')
    if (operation === 'inspectBatch' && 'sequence' in payload) {
      return { ...envelope, writerStopped: true, receipt: receipts[Number(payload.sequence) - 1] }
    }
    if (operation === 'inspect') return { ...envelope, ...payload, result, writerStopped: stopped, reopened: true, verified: true }
    throw new Error('Unexpected operation')
  })
  await invoke('confirm', { jobId, revision: 1 })
  await vi.waitFor(() => { expect(ipc.snapshot('session', jobId).phase).toBe('saving') })
  await invoke('save', { jobId })
  const attemptId = ipc.snapshot('session', jobId).pendingSave?.attemptId
  expect(attemptId).toBeDefined()
  await expect(invoke('verify-save', { jobId, attemptId: 'stale' })).rejects.toThrow('invalid_cad_save')
  expect(calls).not.toContain('inspect')
  await expect(invoke('verify-save', { jobId, attemptId })).rejects.toThrow('cad_save_outcome_unknown')
  await expect(invoke('save', { jobId })).rejects.toThrow('cad_save_unavailable')
  stopped = true
  const [phase, list] = await Promise.all([invoke('verify-save', { jobId, attemptId }), invoke('list')])
  expect(phase).toBe(result === 'saved' ? 'completed' : 'failed')
  expect(list).toMatchObject([{ phase }])
  expect(calls.filter(call => call === 'inspect')).toHaveLength(2)
  expect(calls.filter(call => call === 'save')).toHaveLength(1)
  expect(ipc.snapshot('session', jobId).pendingSave).toBeUndefined()
  await expect(invoke('verify-save', { jobId, attemptId })).rejects.toThrow('invalid_cad_save')
  await invoke('save', { jobId }).catch(() => undefined)
  expect(calls.filter(call => call === 'save')).toHaveLength(result === 'saved' ? 1 : 2)
})

it.each(['saved', 'unknown', 'running', 'wrong-document', 'cancelled'])('reconciles only identified stopped checkpoints (%s)', async mode => {
  let pending: object | undefined
  let recovering = false
  const state = await fixture(async (operation, payload) => {
    if (operation === 'createDraft') return { ...envelope, ...payload, documentId: 'draft-a' }
    if (operation === 'inspectBatch') {
      if (mode === 'unknown') return { ...envelope, result: 'unknown' }
      if (pending === undefined || !('documentId' in payload)) throw new Error('Expected a pending batch and document ID')
      return { ...envelope, writerStopped: mode !== 'running', receipt: { ...payload,
        documentId: mode === 'wrong-document' ? 'other' : payload.documentId,
        checkpointSaved: true, entityCount: batchEntityCount(pending) } }
    }
    if (operation === 'cancel') return { ...envelope, ...payload }
    if (!recovering) { pending = payload; return new Promise(() => {}) }
    return { ...envelope, ...payload, checkpointSaved: true, entityCount: batchEntityCount(payload) }
  })
  const { invoke, jobId, ipc, native, save, executor, calls } = state
  await invoke('confirm', { jobId, revision: 1 })
  await vi.waitFor(async () => expect(await invoke('read', { jobId, afterSeq: 0 })).toMatchObject({ phase: 'reconciling' }))
  if (mode === 'cancelled') await invoke('cancel', { jobId })
  recovering = true
  const recover = () => recoverNativeDrawing(ipc, native, save, 'session', jobId, 10)
  if (mode === 'wrong-document') await expect(recover()).rejects.toThrow('invalid_cad_receipt')
  else expect(await recover()).toBe(mode === 'saved' || mode === 'cancelled')
  if (mode === 'saved' || mode === 'cancelled') {
    executor.start('session', jobId)
    await vi.waitFor(async () => expect(await invoke('read', { jobId, afterSeq: 0 })).toMatchObject({ phase: mode === 'saved' ? 'saving' : 'cancelled' }))
    expect(calls.filter(call => call === 'createDraft')).toHaveLength(1)
  } else expect(ipc.snapshot('session', jobId).batches).toHaveLength(0)
})
