import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, vi } from 'vitest'

export const jobId = '6de31263-2a85-4d41-affc-2618259e944d'
export const ticketId = 'd018f1c5-3b3d-4beb-8a20-c536f25f51ff'
export const recipe = {
  units: 'mm' as const, outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, holeDiameter: 18, holeCount: 4,
  startAngleDegrees: 0, direction: 'counterclockwise' as const,
}
export const first = { jobId, summary: '法兰', hasPdf: true, flange: { recipe, drawingId: jobId } }

/** @returns An isolated IPC spy with the DOM setup used by Animate UI. */
export function workspaceApi() {
  const cadDrawing = vi.fn<(request: unknown) => Promise<unknown>>()
  const originalLang = document.documentElement.lang
  const animations = Object.getOwnPropertyDescriptor(Element.prototype, 'getAnimations')
  beforeEach(() => {
    document.documentElement.lang = 'zh-CN'
    cadDrawing.mockReset()
    if (!window.SVGGeometryElement) vi.stubGlobal('SVGGeometryElement', class extends SVGElement {})
    if (!animations) Object.defineProperty(Element.prototype, 'getAnimations', { configurable: true, value: () => [] })
    vi.stubGlobal('matchMedia', () => ({
      matches: true, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }))
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    if (!animations) Reflect.deleteProperty(Element.prototype, 'getAnimations')
    document.documentElement.lang = originalLang
  })
  return cadDrawing
}

/**
 * @param name Accessible button name.
 * @returns The named workspace control.
 */
export function button(name: string) {
  return screen.getByRole('button', { name })
}

/** @param name Accessible name of the workspace button to click. */
export function click(name: string) {
  fireEvent.click(button(name))
}

/** Open the completed drawing controls when the conversation enters collapsed. */
export async function openDrawingAttachments() {
  const trigger = await screen.findByRole('button', { name: '图纸与附件' })
  if (trigger.getAttribute('aria-expanded') === 'false') fireEvent.click(trigger)
  return trigger
}
