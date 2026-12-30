import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { createLocalCadChannel } from '../src/cad-local-drawing.ts'
import type { MatchFlange } from '../src/cad-local-queries.ts'

vi.mock('../src/cad-request-log.ts', () => ({ logCadRequest: vi.fn() }))
const digest = 'b'.repeat(64)
const original = {
  jobId: randomUUID(),
  flange: { drawingId: randomUUID(), recipe: {
    units: 'mm', outerDiameter: 200, boreDiameter: 100, holeCount: 4, holeDiameter: 18,
    pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise',
  } },
} as const

async function query(match?: MatchFlange, input = digest, sessionId = 'original', owner = () => 'one') {
  const progress = vi.fn()
  const complete = vi.fn()
  const channel = createLocalCadChannel('', '', progress, complete, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, owner, undefined, match)
  const requestId = randomUUID()
  const response = await new Promise((resolve) => {
    const receive = channel.attach({ connected: true, send(message) { resolve(message); return true }, kill: vi.fn() },
      { fail: vi.fn(), stopping: () => false })
    expect(receive({ type: 'halv-cad-local', operation: 'match-flange', sessionId, requestId, input })).toBe(true)
  })
  expect(response).toMatchObject({ type: 'halv-cad-local', requestId })
  expect(progress).not.toHaveBeenCalled()
  expect(complete).not.toHaveBeenCalled()
  return response
}

it('only returns the selected flange and version to the requesting host', async () => {
  const match = vi.fn().mockResolvedValue({ ...original, dwgPath: 'private' })
  expect(await query(match)).toMatchObject({ value: JSON.stringify(original) })
  expect(match).toHaveBeenCalledExactlyOnceWith('original', digest)
})

it('rejects missing sessions, invalid digests and unavailable lookups before drawing', async () => {
  const match = vi.fn()
  expect(await query(match, digest, '')).toMatchObject({ value: 'null' })
  expect(await query(match, 'sha256:' + digest)).toMatchObject({ value: 'null' })
  expect(await query()).toMatchObject({ value: 'null' })
  expect(match).not.toHaveBeenCalled()
})

it('withholds the result on account change or storage failure', async () => {
  let account = 'one'
  const match = () => {
    account = 'two'
    return Promise.resolve(original)
  }
  expect(await query(match, digest, 'original', () => account)).toMatchObject({ error: '账号已切换，请重新上传原图。' })
  expect(await query(vi.fn().mockRejectedValue(Error('private')))).toMatchObject({ error: '原图版本核对失败，请重新上传原图。' })
})
