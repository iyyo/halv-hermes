import { describe, expect, it } from 'vitest'
import { applyDrawingEvent } from '../src/cad-drawing-events.ts'
import { CadDrawingTask, type DrawingBatch } from '../src/cad-drawing-task.ts'
import { flangeBatches, type FlangeRecipe } from '../src/cad-flange.ts'

const sample: FlangeRecipe = {
  units: 'mm', outerDiameter: 200, boreDiameter: 100, holeCount: 4,
  holeDiameter: 18, pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise',
}

function receipt(batch: DrawingBatch) {
  return { ...batch, checkpointSaved: true, entityCount: batch.operations.length }
}

describe('confirmed flange', () => {
  it('produces two outlines, four equidistant holes and four dimensions', () => {
    const [outline, holes, dimensions] = flangeBatches(sample, 10)
    expect(outline?.operations).toMatchObject([{ radius: 100 }, { radius: 50 }])
    expect(holes?.operations).toHaveLength(4)
    holes?.operations.forEach((hole, index) => {
      expect(hole.type).toBe('circle')
      if (hole.type !== 'circle') return
      expect(hole.radius).toBe(9)
      expect(hole.center[0]).toBeCloseTo([75, 0, -75, 0][index] ?? NaN)
      expect(hole.center[1]).toBeCloseTo([0, 75, 0, -75][index] ?? NaN)
    })
    expect(dimensions?.operations).toHaveLength(4)
  })

  it('rejects overlapping holes and holes intersecting the flange edge', () => {
    expect(() => flangeBatches({ ...sample, holeCount: 50 }, 60)).toThrow('overlapping_holes')
    expect(() => flangeBatches({ ...sample, pitchDiameter: 190 }, 10)).toThrow('hole_outside_flange')
  })

  it('requires current CAD readiness and confirmation of the displayed revision', () => {
    let connection: string | undefined
    const ready = { current: () => connection }
    expect(() => new CadDrawingTask('job', ready, sample, 10)).toThrow('cad_not_ready')
    connection = 'verified'
    const task = new CadDrawingTask('job', ready, sample, 10)
    expect(() => task.nextBatch('draft')).toThrow('invalid_drawing_document')
    task.revise({ ...sample, outerDiameter: 210 })
    expect(() => task.confirm(1)).toThrow('stale_recipe_revision')
    expect(task.snapshot().confirmed).toBe(false)
    task.confirm(2)
    task.confirm(2)
    expect(task.eventsAfter(0).map(event => event.data.type)).toEqual(['recipe', 'recipe', 'confirmed'])
    expect(task.nextBatch('draft')?.operations[0]).toMatchObject({ radius: 105 })
    connection = 'replacement'
    expect(() => task.nextBatch('draft')).toThrow('cad_not_ready')
  })

  it('replays saved checkpoints after reconnect without redrawing or duplicating a batch', () => {
    const task = new CadDrawingTask('job', { current: () => 'verified' }, sample, 10)
    task.confirm(1)
    const outline = task.nextBatch('draft')!
    expect(() => task.acknowledge({ ...receipt(outline), checkpointSaved: false })).toThrow('invalid_cad_receipt')
    expect(task.snapshot().batches).toHaveLength(0)
    task.acknowledge(receipt(outline))
    const snapshot = task.snapshot()
    task.acknowledge(receipt(outline))
    expect(task.snapshot()).toBe(snapshot)
    expect(() => task.acknowledge({ ...receipt(outline), payloadHash: 'different' })).toThrow('invalid_cad_receipt')
    expect(() => task.nextBatch('other-drawing')).toThrow('invalid_drawing_document')
    task.acknowledge(receipt(task.nextBatch('draft')!))
    task.acknowledge(receipt(task.nextBatch('draft')!))
    const missed = task.eventsAfter(snapshot.lastSeq)
    expect(() => applyDrawingEvent(snapshot, missed[1]!)).toThrow('drawing_event_gap')
    const replayed = [...missed, ...missed].reduce(applyDrawingEvent, snapshot)
    expect(replayed).toEqual(task.snapshot())
    expect(replayed.batches.map(entry => [entry.batch.id, entry.entityCount])).toEqual([
      ['outline', 2], ['holes', 4], ['dimensions', 4],
    ])
    expect(task.nextBatch('draft')).toBeUndefined()
  })
})
