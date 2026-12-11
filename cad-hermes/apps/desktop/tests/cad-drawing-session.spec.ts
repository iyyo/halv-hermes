import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { CadDrawingSession } from '../src/cad-drawing-session.ts'
import type { FlangeRecipe } from '../src/cad-flange.ts'

const recipe: FlangeRecipe = {
  units: 'mm', outerDiameter: 200, boreDiameter: 100, holeCount: 4,
  holeDiameter: 18, pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise',
}

it('persists only ready tasks and reopens saved checkpoints for reconciliation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'halv-drawing-session-'))
  const journal = join(dir, 'drawings.json')
  let connection: string | undefined
  const readiness = { current: () => connection }
  try {
    const session = new CadDrawingSession(journal, readiness, 10)
    expect(() => session.start(recipe)).toThrow('cad_not_ready')
    expect(existsSync(journal)).toBe(false)
    connection = 'authenticated-cad'
    const task = session.start(recipe)
    session.confirm(task.jobId, 1)
    const cursor = task.snapshot().lastSeq
    const batch = task.nextBatch('draft')!
    const receipt = { ...batch, entityCount: 2, checkpointSaved: true }
    task.acknowledge(receipt)
    task.acknowledge(receipt)
    const refreshed = session.read(task.jobId, cursor)
    expect(refreshed.phase).toBe('drawing')
    expect(refreshed.events).toHaveLength(2)
    const reopened = new CadDrawingSession(journal, readiness, 10)
    expect(reopened.list()).toEqual([task.jobId])
    expect(reopened.read(task.jobId, cursor)).toEqual({ ...refreshed, phase: 'reconciling', cadReady: false })
    expect(() => reopened.confirm(task.jobId, 1)).toThrow('drawing_requires_reconciliation')
    const holes = session.nextBatch(task.jobId, 'draft')!
    const savedHoles = { ...holes, entityCount: 4, checkpointSaved: true }
    expect(session.read(task.jobId, cursor)).toMatchObject({ phase: 'drawing', cadReady: true })
    expect(() => session.nextBatch(task.jobId, 'draft')).toThrow('drawing_requires_reconciliation')
    expect(session.read(task.jobId, cursor)).toMatchObject({ phase: 'reconciling', cadReady: false })
    const restarted = new CadDrawingSession(journal, readiness, 10)
    expect(restarted.read(task.jobId, cursor).snapshot.phase).toBe('reconciling')
    expect(() => restarted.reconcile(task.jobId, 'other-draft', [receipt, savedHoles])).toThrow('cad_draft_mismatch')
    expect(() => restarted.reconcile(task.jobId, 'draft', [])).toThrow('cad_checkpoint_mismatch')
    expect(() => restarted.reconcile(task.jobId, 'draft', [receipt, { ...savedHoles, payloadHash: 'bad' }])).toThrow('invalid_cad_receipt')
    expect(restarted.read(task.jobId, cursor).snapshot.batches).toHaveLength(1)
    expect(() => restarted.nextBatch(task.jobId, 'draft')).toThrow('drawing_requires_reconciliation')
    restarted.reconcile(task.jobId, 'draft', [receipt, savedHoles])
    restarted.acknowledge(savedHoles)
    expect(restarted.read(task.jobId, cursor).snapshot.batches).toHaveLength(2)
    const dimensions = restarted.nextBatch(task.jobId, 'draft')!
    expect(dimensions.batchId).toBe('dimensions')
    restarted.reconcile(task.jobId, 'draft', [receipt, savedHoles])
    expect(restarted.nextBatch(task.jobId, 'draft')).toEqual(dimensions)
    restarted.cancel(task.jobId)
    const cancelled = new CadDrawingSession(journal, readiness, 10)
    expect(cancelled.read(task.jobId, cursor).snapshot.cancellationRequested).toBe(true)
    cancelled.reconcile(task.jobId, 'draft', [receipt, savedHoles])
    expect(cancelled.read(task.jobId, cursor)).toMatchObject({ phase: 'cancelled', cadReady: false })
  } finally {
    rmSync(dir, { recursive: true })
  }
})

it('restores the latest unconfirmed revision without replaying CAD writes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'halv-drawing-revision-'))
  let connection: string | undefined = 'first'
  const readiness = { current: () => connection }
  const journal = join(dir, 'drawings.json')
  try {
    const task = new CadDrawingSession(journal, readiness, 10).start(recipe)
    task.revise({ ...recipe, outerDiameter: 210 })
    connection = undefined
    const reopened = new CadDrawingSession(journal, readiness, 10)
    expect(() => reopened.confirm(task.jobId, 2)).toThrow('drawing_requires_reconciliation')
    connection = 'second'
    expect(reopened.read(task.jobId, 0)).toMatchObject({ cadReady: true, phase: 'waiting_confirmation', snapshot: { revision: 2 } })
    expect(() => reopened.confirm(task.jobId, 1)).toThrow('stale_recipe_revision')
    reopened.confirm(task.jobId, 2)
    expect(reopened.nextBatch(task.jobId, 'draft')?.operations[0]).toMatchObject({ radius: 105 })
  } finally {
    rmSync(dir, { recursive: true })
  }
})
