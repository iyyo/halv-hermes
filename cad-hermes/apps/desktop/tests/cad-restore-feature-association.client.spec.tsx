// @vitest-environment jsdom
import type { ComponentProps } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RestoreReviewForm } from '../src/client/cad-restore-review-form.tsx'
import { restoreReviewCopy } from '../src/client/cad-restore-review-copy.ts'
import { readRestoreDraft } from '../src/client/cad-restore-review-types.ts'
import { q944fRecognition } from './cad-restore-feature-association.fixture.ts'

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

it('shows Q944F feature associations and submits an edited hole-group link before generation', () => {
  const submit = vi.fn<ComponentProps<typeof RestoreReviewForm>['submit']>().mockResolvedValue(true)
  const draft = readRestoreDraft({
    jobId: 'job', revision: 2, state: 'reviewed', calibrationMode: 'unknown', recognition: q944fRecognition,
    dimensionReviews: Object.fromEntries(q944fRecognition.dimensions.map(item => [item.id, 'accepted'])),
    entityReviews: Object.fromEntries(q944fRecognition.entities.map(item => [item.id, 'accepted'])),
  }, 'job')
  render(<RestoreReviewForm zh sessionId="session" draft={draft} copy={restoreReviewCopy(true)} disabled={false} busy={undefined} submit={submit} />)
  expect(screen.getByText('特征关联 · 5')).toBeTruthy()
  const group = screen.getByLabelText('特征组 pcd-a')
  fireEvent.change(group, { target: { value: 'connection-end-B' } })
  expect(screen.getByRole('button', { name: '按图像比例生成 DWG' })).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByRole('button', { name: '保存确认' }))
  const payload = submit.mock.calls[0]?.[1]
  expect(payload).toMatchObject({
    featureAssociations: [{ itemType: 'dimension', itemId: 'pcd-a', association: {
      featureGroup: 'connection-end-B', annotationTarget: 'hole-pattern-a', projectionSource: 'front-view',
    } }],
  })
})

it('keeps calibrated generation disabled until the connection-end association is confirmed', () => {
  const submit = vi.fn<ComponentProps<typeof RestoreReviewForm>['submit']>().mockResolvedValue(true)
  const draft = readRestoreDraft({
    jobId: 'job', revision: 2, state: 'reviewed', calibrationMode: 'unknown', recognition: q944fRecognition,
    dimensionReviews: Object.fromEntries(q944fRecognition.dimensions.map(item => [item.id, 'accepted'])),
    entityReviews: Object.fromEntries(q944fRecognition.entities.map(item => [item.id, 'accepted'])),
  }, 'job')
  render(<RestoreReviewForm zh sessionId="session" draft={draft} copy={restoreReviewCopy(true)} disabled={false} busy={undefined} submit={submit} />)
  expect(screen.getByText('还有特征关联待确认，按基准生成已暂停。可先生成估算审阅草稿。')).toBeTruthy()
  expect(screen.getByRole('combobox', { name: '选择已确认的基准尺寸' })).toHaveProperty('disabled', true)
  expect(screen.getByRole('button', { name: '按基准生成 DWG' })).toHaveProperty('disabled', true)
  expect(screen.getByRole('button', { name: '按图像比例生成 DWG' })).toHaveProperty('disabled', false)
})

it('shows an unlinked diameter in the association editor and blocks both generation modes', () => {
  const submit = vi.fn<ComponentProps<typeof RestoreReviewForm>['submit']>().mockResolvedValue(true)
  const recognition = structuredClone(q944fRecognition)
  const dimension = recognition.dimensions.find(item => item.id === 'pcd-a')
  if (!dimension) throw new Error('missing diameter fixture')
  delete dimension.featureAssociation
  const draft = readRestoreDraft({
    jobId: 'job', revision: 2, state: 'reviewed', calibrationMode: 'unknown', recognition,
    dimensionReviews: Object.fromEntries(recognition.dimensions.map(item => [item.id, 'accepted'])),
    entityReviews: Object.fromEntries(recognition.entities.map(item => [item.id, 'accepted'])),
  }, 'job')
  render(<RestoreReviewForm zh sessionId="session" draft={draft} copy={restoreReviewCopy(true)} disabled={false} busy={undefined} submit={submit} />)
  expect(screen.getByLabelText('标注目标 pcd-a')).toBeTruthy()
  expect(screen.getByText('直径尺寸缺少圆或孔组目标，暂不能生成 DWG。请在特征关联中补充标注目标。')).toBeTruthy()
  expect(screen.getByRole('button', { name: '按基准生成 DWG' })).toHaveProperty('disabled', true)
  expect(screen.getByRole('button', { name: '按图像比例生成 DWG' })).toHaveProperty('disabled', true)
})
