// @vitest-environment jsdom

import { brandString } from '@deepseek-ai/dsh-brand'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { makeTranslate, SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { expect, it, vi } from 'vitest'
import { ComposerBlockRegistry } from '../src/client/input/blocks.ts'
import { InputHub } from '../src/client/input/hub.ts'
import { zh } from '../src/client/locales.ts'
import { ConversationController } from '../src/client/service.ts'

const source = brandString<SessionId>('source')
const target = brandString<SessionId>('target')

async function bench() {
  const runtime = await SlotTestRuntime.create()
  const upload = vi.fn((_session: SessionId, ..._args: unknown[]) => Promise.reject(new Error('offline')))
  runtime.fileUpload.upload = upload
  runtime.fileUpload.uploadImage = upload
  for (const id of [source, target]) {
    await runtime.sessions.add({ id, session: {} })
    await runtime.sessions.retain(id).ready
  }
  const hub = new InputHub(runtime.ctx, makeTranslate(zh, {}))
  await runtime.ctx.plugin(ConversationController, {
    input: hub,
    blocks: new ComposerBlockRegistry(),
    maxConcurrentFileUploads: createSnapshotStore(2),
  }).await()
  const service = runtime.ctx.get('conversation') as ConversationController
  const from = hub.shellFor(runtime.sessions.binding(source)!)
  const to = hub.shellFor(runtime.sessions.binding(target)!)
  return { runtime, service, from, to, upload }
}

it('rejects foreign retries even for two live Sessions with same-name CAD drafts', async () => {
  const { runtime, service, from, to, upload } = await bench()
  try {
    const file = new File(['source'], 'drawing.dwg')
    const [first] = service.createDrafts(source, [file], true)
    const [second] = service.createDrafts(target, [new File(['target'], file.name)], true)
    if (!first || !second) throw new Error('missing drafts')
    from.addAttachments([first.id])
    to.addAttachments([second.id])
    await vi.waitFor(() => {
      expect(service.fileUploads.getSnapshot()[first.id]?.status).toBe('error')
      expect(service.fileUploads.getSnapshot()[second.id]?.status).toBe('error')
    })
    const failed = service.fileUploads.getSnapshot()
    service.retryFileUpload(target, first.id)
    service.retryFileUpload(source, second.id)
    expect(service.fileUploads.getSnapshot()).toBe(failed)
    expect(upload).toHaveBeenCalledTimes(2)
    service.retryFileUpload(source, first.id)
    service.retryFileUpload(source, first.id)
    expect(upload).toHaveBeenCalledTimes(3)
    expect(upload.mock.calls[2]?.[0]).toBe(source)
    expect(upload.mock.calls[2]?.[1]).toBe(file)
    expect(service.fileUploads.getSnapshot()[second.id]).toEqual(failed[second.id])
  } finally {
    await runtime.dispose()
  }
})

it.each(['drawing.dxf', 'photo.png'])('transfers retry ownership on Workspace switch for %s', async name => {
  const { runtime, service, from, to, upload } = await bench()
  try {
    const file = new File(['bytes'], name, { type: name.endsWith('.png') ? 'image/png' : 'application/dxf' })
    const [draft] = service.createDrafts(source, [file], true)
    if (!draft) throw new Error('missing draft')
    from.addAttachments([draft.id])
    const state = () => service.fileUploads.getSnapshot()[draft.id]?.status
    await vi.waitFor(() => { expect(state()).toBe('error') })
    expect(to.addAttachments([draft.id])).toBe(true)
    service.rebindDraftFiles(target, [draft.id], true)
    from.removeAttachment(draft.id)
    await vi.waitFor(() => { expect(state()).toBe('error') })
    service.retryFileUpload(source, draft.id)
    expect(state()).toBe('error')
    service.retryFileUpload(target, draft.id)
    expect(upload.mock.calls.map(([session]) => session)).toEqual([source, target, target])
    await vi.waitFor(() => { expect(state()).toBe('error') })
    to.removeAttachment(draft.id)
    service.releaseDraftAttachment(draft.id)
    service.retryFileUpload(target, draft.id)
    expect(state()).toBeUndefined()
    expect(upload).toHaveBeenCalledTimes(3)
  } finally {
    await runtime.dispose()
  }
})
