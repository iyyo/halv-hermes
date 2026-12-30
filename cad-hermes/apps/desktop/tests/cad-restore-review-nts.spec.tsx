// @vitest-environment jsdom
import type { ComponentProps } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { restoreReviewCopy } from '../src/client/cad-restore-review-copy.ts'
import { RestoreReviewForm } from '../src/client/cad-restore-review-form.tsx'
import { readRestoreDraft, type RestoreDraft } from '../src/client/cad-restore-review-types.ts'
import { choose } from './cad-flange-group-controls.fixture.ts'

const zh = restoreReviewCopy(true)
const en = restoreReviewCopy(false)
const attachmentId = `sha256:${'a'.repeat(64)}`
const animations = Object.getOwnPropertyDescriptor(Element.prototype, 'getAnimations')

beforeEach(() => {
  if (!window.SVGGeometryElement) vi.stubGlobal('SVGGeometryElement', class extends SVGElement {})
  Object.defineProperty(Element.prototype, 'getAnimations', { configurable: true, value: () => [] })
  vi.stubGlobal('matchMedia', (query: string) => ({
    media: query, matches: query.includes('prefers-reduced-motion'), onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  if (animations) Object.defineProperty(Element.prototype, 'getAnimations', animations)
  else Reflect.deleteProperty(Element.prototype, 'getAnimations')
})

function show(overrides: Partial<RestoreDraft> = {}, { second = false, detected = false, copy = zh } = {}) {
  const pageIds = second ? ['p1', 'p2'] : ['p1']
  const lines = pageIds.map(pageId => ({
    id: 'line-' + pageId, pageId, geometry: { type: 'line', start: [0, 0], end: [20, 0] },
    sourceRegion: { pageId, bounds: [1, 2, 30, 40] }, confidence: 0.9,
  }))
  const note = { ...lines[0], id: 'note', geometry: { type: 'text', insert: [1, 2], value: 'NTS', height: 2, rotation: 0 } }
  const draft = readRestoreDraft({
    jobId: 'job', revision: 1, state: 'reviewed', calibrationMode: 'unknown',
    dimensionReviews: { dim: 'accepted' }, entityReviews: detected ? { note: 'ignored' } : {},
    recognition: {
      schemaVersion: 1, units: 'mm',
      sourceFiles: [{ attachmentId, sha256: 'a'.repeat(64), name: 'valve.pdf', bytes: 100, format: 'pdf' }],
      pages: pageIds.map((id, index) => ({
        id, sourceAttachmentId: attachmentId, pageNumber: index + 1, kind: 'raster-pdf',
        coordinateSpace: 'image-pixels', width: 100, height: 100,
      })),
      entities: detected ? [...lines, note] : lines,
      dimensions: [{
        id: 'dim', pageId: 'p1', kind: 'linear', value: 20, unit: 'mm', source: 'printed-dimension',
        sourceRegion: lines[0]?.sourceRegion, confidence: 0.9, measurement: { start: [0, 0], end: [20, 0] },
      }],
    },
    ...overrides,
  }, 'job')
  const submit = vi.fn<ComponentProps<typeof RestoreReviewForm>['submit']>().mockResolvedValue(true)
  render(<RestoreReviewForm sessionId="session" draft={draft} copy={copy} disabled={false} busy={undefined} submit={submit} />)
  return submit
}

function button(name: string) {
  return screen.getByRole('button', { name })
}

it('忽略 NTS 文字仍锁定本页，禁止基准校准并保留估算草稿', () => {
  const submit = show({}, { detected: true, copy: en })
  const checkbox = screen.getByLabelText(en.nts)
  expect(checkbox).toHaveProperty('checked', true)
  expect(checkbox).toHaveProperty('disabled', true)
  expect(screen.getByText(en.ntsBlocked)).toBeTruthy()
  expect(screen.getByRole('combobox', { name: en.noBaseline })).toHaveProperty('disabled', true)
  expect(button(en.generate)).toHaveProperty('disabled', true)
  fireEvent.click(button(en.estimated))
  expect(submit).toHaveBeenCalledWith('generate', { mode: 'estimated' })
})

it('普通多输出页也提前说明无法统一校准，允许估算', () => {
  show({}, { second: true })
  expect(screen.getByText(zh.multiplePages)).toBeTruthy()
  expect(screen.getByRole('combobox', { name: zh.noBaseline })).toHaveProperty('disabled', true)
  expect(button(zh.estimated)).toHaveProperty('disabled', false)
})

it('切页手动标记时只提交手动页', async () => {
  const submit = show({}, { second: true, detected: true })
  await choose(zh.page, 'valve.pdf · 第 2 页')
  const checkbox = screen.getByLabelText(zh.nts)
  expect(checkbox).toHaveProperty('checked', false)
  fireEvent.click(checkbox)
  expect(button(zh.estimated)).toHaveProperty('disabled', true)
  fireEvent.click(button(zh.save))
  expect(submit).toHaveBeenCalledWith('save', expect.objectContaining({ notToScalePageIds: ['p2'] }))
})

it('回显手动标记，清空传空数组，恢复原值后省略字段', () => {
  const submit = show({ notToScalePageIds: ['p1'] })
  const checkbox = screen.getByLabelText(zh.nts)
  expect(checkbox).toHaveProperty('checked', true)
  expect(screen.getByText(zh.ntsBlocked)).toBeTruthy()
  fireEvent.click(checkbox)
  expect(screen.queryByText(zh.ntsBlocked)).toBeNull()
  fireEvent.click(button(zh.save))
  expect(submit).toHaveBeenCalledWith('save', expect.objectContaining({ notToScalePageIds: [] }))
  fireEvent.click(checkbox)
  expect(button(zh.estimated)).toHaveProperty('disabled', false)
  fireEvent.click(button(zh.save))
  expect(submit.mock.lastCall?.[1]).not.toHaveProperty('notToScalePageIds')
})

it('已全部忽略的非比例页不参与输出页计数和校准限制', () => {
  show({ notToScalePageIds: ['p2'], entityReviews: { 'line-p2': 'ignored' } }, { second: true })
  expect(screen.queryByText(zh.ntsBlocked)).toBeNull()
  expect(screen.queryByText(zh.multiplePages)).toBeNull()
  expect(screen.getByRole('combobox', { name: zh.noBaseline })).toHaveProperty('disabled', false)
})

it('生成失败可直接重试，修改后仍须先保存', () => {
  const submit = show({ state: 'failed' })
  fireEvent.click(button(zh.estimated))
  expect(submit).toHaveBeenCalledWith('generate', { mode: 'estimated' })
  fireEvent.click(screen.getByLabelText(zh.nts))
  expect(button(zh.estimated)).toHaveProperty('disabled', true)
})

it('所有图元均已忽略时说明原因并阻止估算重试', () => {
  const submit = show({ state: 'failed', entityReviews: { 'line-p1': 'ignored' } })
  expect(screen.getByText(zh.noOutput)).toBeTruthy()
  expect(button(zh.estimated)).toHaveProperty('disabled', true)
  fireEvent.click(button(zh.estimated))
  expect(submit).not.toHaveBeenCalled()
})
