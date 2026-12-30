// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { createDocumentPortal } from '@deepseek-ai/dsh-client-ui-renderer/src/client/document-portal.tsx'
import type { ComposerAttachment } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { ComposerAttachments } from '../src/client/ComposerAttachments.tsx'

afterEach(cleanup)

type Props = Parameters<typeof ComposerAttachments>[0]
const Portal = createDocumentPortal(document)
const t = ((key: string, params?: { name: string }) => params ? `${key} ${params.name}` : key) as Props['t']

function draft(id: string, name: string): ComposerAttachment {
  return { id: id as ComposerAttachment['id'], kind: 'file', file: new File([id], name) }
}

function composer(attachments: ComposerAttachment[], uploads: Props['uploads']) {
  const onRetryFile = vi.fn()
  const onRemoveAttachment = vi.fn()
  const props: Props = {
    attachments, uploads, t, onRetryFile, onRemoveAttachment,
    canAcceptDrop: true,
    onAddFiles: vi.fn(),
    readFileDrag: () => undefined,
    uploadFailureText: reason => `image:${reason}`,
    useDocumentPortal: () => Portal,
  }
  const view = render(<ComposerAttachments {...props} />)
  return {
    ...view, onRetryFile, onRemoveAttachment,
    update: (changes: Partial<Props>) => { view.rerender(<ComposerAttachments {...props} {...changes} />) },
  }
}

const failed = { status: 'error', message: 'network lost' } as const
const ready = { status: 'ready', receiptId: 'uploaded' as never } as const

it('targets one of two failed DWGs by draft id across retry, repeated failure and removal', () => {
  const first = draft('a', '原图.dwg')
  const second = draft('b', '原图.dwg')
  const pdf = draft('c', '图签.pdf')
  const dxf = draft('d', '轮廓.dxf')
  const uploads = { a: failed, b: failed, c: ready, d: { status: 'uploading', loaded: 1 } } as const
  const view = composer([first, second, pdf, dxf], uploads)
  const button = (name: string) => view.getByRole('button', { name })
  fireEvent.click(button('file.retry [2] 原图.dwg'))
  expect(view.onRetryFile.mock.calls).toEqual([['b']])
  expect(view.onRemoveAttachment).not.toHaveBeenCalled()
  view.update({ uploads: { ...uploads, b: { status: 'uploading', loaded: 0 } } })
  expect(view.getAllByRole('button', { name: /^file\.retry/ })).toEqual([button('file.retry [1] 原图.dwg')])
  expect(view.getAllByText('file.uploading')).toHaveLength(2)
  expect(view.container.querySelectorAll('[data-state="ongoing"]')).toHaveLength(2)
  view.update({ uploads })
  fireEvent.click(button('file.retry [2] 原图.dwg'))
  view.update({ uploads: { ...uploads, b: ready } })
  fireEvent.click(button('file.remove [1] 原图.dwg'))
  expect(view.onRemoveAttachment.mock.calls).toEqual([['a']])
  expect(view.onRetryFile.mock.calls).toEqual([['b'], ['b']])
  view.update({ attachments: [second, pdf, dxf], uploads: { ...uploads, b: ready } })
  expect(view.queryByRole('button', { name: /^file\.retry/ })).toBeNull()
  expect(view.getByText('原图.dwg')).toBeTruthy()
  expect(view.getByText('图签.pdf')).toBeTruthy()
  expect(view.getByText('file.uploading')).toBeTruthy()
  expect(second.file.name).toBe('原图.dwg')
})

it('explains a Host refusal and keeps removal independent of another file retry', () => {
  const view = composer([draft('bad', '零件.dxf'), draft('retry', '端视.dwg')], {
    bad: { ...failed, reason: 'INVALID_ATTACHMENT_REF' }, retry: failed,
  })
  expect(view.getByRole('status').textContent).toBe('file.readd')
  expect(view.queryByRole('button', { name: 'file.retry 零件.dxf' })).toBeNull()
  fireEvent.click(view.getByRole('button', { name: 'file.remove 零件.dxf' }))
  expect(view.onRemoveAttachment.mock.calls).toEqual([['bad']])
  expect(view.onRetryFile).not.toHaveBeenCalled()
  fireEvent.click(view.getByRole('button', { name: 'file.retry 端视.dwg' }))
  expect(view.onRetryFile.mock.calls).toEqual([['retry']])
})

it('uses only the current session draft when another session has the same file name', () => {
  const view = composer([draft('old', '法兰.dwg')], { old: failed, current: failed })
  const retry = vi.fn()
  const remove = vi.fn()
  view.update({ attachments: [draft('current', '法兰.dwg')], onRetryFile: retry, onRemoveAttachment: remove })
  fireEvent.click(view.getByRole('button', { name: 'file.retry 法兰.dwg' }))
  fireEvent.click(view.getByRole('button', { name: 'file.remove 法兰.dwg' }))
  expect(retry.mock.calls).toEqual([['current']])
  expect(remove.mock.calls).toEqual([['current']])
  expect(view.onRetryFile).not.toHaveBeenCalled()
  expect(view.onRemoveAttachment).not.toHaveBeenCalled()
})
