import { expect, it, vi } from 'vitest'
import { conversation } from './cad-draft-conversation.fixture.ts'
import { parseLocalDrawing } from '../../desktop/src/cad-local-drawing.ts'
import { drawingRoute } from '../src/cad-draft-routing.ts'
import { requestLocalCad } from '../src/cad-local-request.ts'

it('delivers a validated globe valve schematic on the first tool call', async () => {
  const { submit, saved } = await conversation()
  const result = await submit('画一个截止阀', { kind: 'globe-valve' })
  expect(result.reminder).toContain('halv_cad_draft({"kind":"globe-valve"})')
  expect(result.errors).toEqual([undefined])
  expect(result.output).toContain('截止阀开启状态，纵剖示意，模型尺寸未校准')
  expect(saved.size).toBe(1)
  expect(vi.mocked(requestLocalCad)).toHaveBeenCalledTimes(1)
  const drawing = parseLocalDrawing(vi.mocked(requestLocalCad).mock.calls[0]?.[0])
  expect(drawing.title).toContain('截止阀纵剖示意图')
  expect(drawing.entities.map(entity => entity.layer)).toEqual(expect.arrayContaining(['SEAT', 'DISC', 'STEM']))
  expect(drawing.entities.some(entity => entity.type === 'linear_dimension')).toBe(false)
})

it('blocks the ball valve template for a globe valve request', async () => {
  const { submit } = await conversation()
  const result = await submit('画一个截止阀', { kind: 'ball-valve' })
  expect(result.errors).toEqual(['CAD_ROUTE_MISMATCH'])
  expect(requestLocalCad).not.toHaveBeenCalled()
})

it.each(['画一个 DN50 PN16 截止阀', '画一个截止阀，长度 230 mm', '画一个电动截止阀'])(
  'keeps user-specified details on the manifest route for %s', async (request) => {
    expect(drawingRoute(request)).toBe('manifest')
    const { submit } = await conversation()
    const result = await submit(request, { kind: 'globe-valve' })
    expect(result.errors).toEqual(['CAD_ROUTE_MISMATCH'])
    expect(requestLocalCad).not.toHaveBeenCalled()
  },
)
