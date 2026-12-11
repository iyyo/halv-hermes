// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CadDrawingCard, type CadDrawingCardCopy } from '../src/client/CadDrawingCard.tsx'
import { CadDrawingTask } from '../src/cad-drawing-task.ts'

const copy: CadDrawingCardCopy = {
  title: 'Flange', outerDiameter: 'Outer diameter', boreDiameter: 'Bore diameter', holeCount: 'Hole count',
  holeDiameter: 'Hole diameter', pitchDiameter: 'Pitch diameter', startAngle: 'Starting angle', direction: 'Direction',
  clockwise: 'Clockwise', counterclockwise: 'Counterclockwise', confirm: 'Confirm dimensions',
  confirmationFailed: 'Refresh the recipe to confirm again.', cadUnavailable: 'AutoCAD is unavailable.',
  waitingForDraw: 'Waiting for CAD', awaitingSave: 'Draft ready to save', preview: 'Flange preview',
  saving: 'Saving DWG', saveFailed: 'DWG save failed', completed: 'DWG saved',
  outline: 'Outline', holes: 'Holes', dimensions: 'Dimensions',
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('submits the displayed revision only when CAD is ready and draws saved operations', async () => {
  const task = new CadDrawingTask('job', { current: () => 'cad' }, {
    units: 'mm', outerDiameter: 200, boreDiameter: 100, holeCount: 4,
    holeDiameter: 18, pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise',
  }, 10)
  const arc = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return { canvas: this, arc, clearRect: vi.fn(), beginPath: vi.fn(), stroke: vi.fn() } as CanvasRenderingContext2D
  })
  const actions = { confirm: vi.fn(async (_id: string, revision: number) => { task.confirm(revision) }) }
  const view = render(<CadDrawingCard snapshot={task.snapshot()} cadReady={false} copy={copy} actions={actions} />)
  fireEvent.click(screen.getByRole('button', { name: copy.confirm }))
  expect(actions.confirm).not.toHaveBeenCalled()
  expect(screen.getByText('200 mm')).toBeTruthy()
  view.rerender(<CadDrawingCard snapshot={task.snapshot()} cadReady copy={copy} actions={actions} />)
  fireEvent.click(screen.getByRole('button', { name: copy.confirm }))
  await waitFor(() => { expect(actions.confirm).toHaveBeenCalledWith('job', 1) })
  view.rerender(<CadDrawingCard snapshot={task.snapshot()} cadReady copy={copy} actions={actions} />)
  expect(arc).not.toHaveBeenCalled()
  const outline = task.nextBatch('draft')!
  task.acknowledge({ ...outline, checkpointSaved: true, entityCount: 2 })
  view.rerender(<CadDrawingCard snapshot={task.snapshot()} cadReady copy={copy} actions={actions} />)
  expect(arc).toHaveBeenCalledTimes(2)
  expect(screen.getByText('Outline · 2')).toBeTruthy()
  expect(screen.getAllByRole('article')).toHaveLength(1)
})
