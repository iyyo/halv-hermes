// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { flangeInstanceId } from '../src/cad-flange.ts'
import {
  clearFlangeDraft, readFlangeDraft, saveFlangeDraft, type FlangeDraft, type FlangeDraftScope,
} from '../src/client/cad-flange-drafts.ts'

const scope: FlangeDraftScope = {
  ownerId: 'tenant-a/user-a', sessionId: 'demo',
  jobId: '6de31263-2a85-4d41-affc-2618259e944d', featureId: flangeInstanceId(1, 4),
}
const second = { ...scope, jobId: 'c8252fc0-8145-4977-966e-f4f599ccfc0e', featureId: flangeInstanceId(2, 8) }
const region = { viewId: 'end-view' as const, page: 1 as const, x: 0.25, y: 0, width: 0.75, height: 0.5 }
const draft: FlangeDraft = {
  requestId: '993b9d3b-922d-4e2c-a19b-88b0c25f992f', issue: true,
  description: ' 第二孔偏移\n请核对原图 ', expected: 'Ø18 mm', category: '孔位', region,
}
const edited = { ...draft, requestId: '4aa0c886-8ae0-4bed-915c-25ec1b98751f', description: '新的问题' }
const ticket = 'd018f1c5-3b3d-4beb-8a20-c536f25f51ff'

afterEach(() => {
  vi.restoreAllMocks()
  window.localStorage.clear()
})

function onlyKey() {
  expect(window.localStorage.length).toBe(1)
  const key = window.localStorage.key(0)
  if (!key) throw new Error('Missing saved draft')
  return key
}

it('restores manual saves after a fresh module load without persisting display ordinals', async () => {
  const target = { ...scope, version: 1, hole: 2 }
  expect(readFlangeDraft(scope)).toBeUndefined()
  expect(saveFlangeDraft(target, draft, 'manual')).toBe(true)
  const key = onlyKey()
  expect(JSON.parse(window.localStorage.getItem(key) ?? 'null')).toEqual({ version: 1, scope, mode: 'manual', draft })
  vi.resetModules()
  const reloaded = await import('../src/client/cad-flange-drafts.ts')
  expect(reloaded.readFlangeDraft(scope)).toEqual(draft)
  expect(reloaded.clearFlangeDraft(scope)).toBe(true)
  expect(readFlangeDraft(scope)).toBeUndefined()
})

it('restores an offline submission with its original request id and issue flag, without raw errors or sending', () => {
  const pending = { ...draft, sending: false, error: 'private transport detail' }
  expect(saveFlangeDraft(scope, pending, 'pending')).toBe(true)
  const stored = window.localStorage.getItem(onlyKey())
  expect(stored).not.toMatch(/sending|ticket|private transport detail|error/u)
  const restored = readFlangeDraft(scope)
  expect(restored).toMatchObject(draft)
  expect(restored?.error).toBeTypeOf('string')
  expect(restored?.error).toBeTruthy()
  expect(saveFlangeDraft(scope, { ...draft, sending: true }, 'pending')).toBe(false)
  expect(window.localStorage.getItem(onlyKey())).toBe(stored)
  expect(saveFlangeDraft(scope, { ...draft, ticket }, 'manual')).toBe(true)
  expect(window.localStorage.length).toBe(0)
})

it('isolates accounts, sessions, drawing versions and physical holes despite reused ids and separators', () => {
  expect(second.featureId).toBe(scope.featureId)
  const targets = [
    scope, second, { ...scope, sessionId: 'other' }, { ...scope, featureId: flangeInstanceId(0, 4) },
    { ...scope, featureId: 'g2-' + scope.featureId }, { ...scope, featureId: 'g999999-' + scope.featureId },
    { ...scope, ownerId: 'tenant-a/user-b' }, { ...scope, ownerId: 'tenant-b/user-a' },
    { ...scope, ownerId: 'tenant-a', sessionId: 'user-a/demo' },
  ]
  for (const [index, target] of targets.entries()) {
    expect(readFlangeDraft(target)).toBeUndefined()
    expect(saveFlangeDraft(target, { ...draft, description: String(index) }, 'manual')).toBe(true)
  }
  expect(clearFlangeDraft(scope, draft.requestId)).toBe(true)
  for (const [index, target] of targets.entries()) {
    expect(readFlangeDraft(target)?.description).toBe(index === 0 ? undefined : String(index))
  }
})

it('protects an edited draft and a different version when an old ticket arrives', () => {
  saveFlangeDraft(scope, draft, 'pending')
  saveFlangeDraft(second, draft, 'manual')
  saveFlangeDraft(scope, edited, 'manual')
  expect(clearFlangeDraft(scope, draft.requestId)).toBe(false)
  expect(saveFlangeDraft(scope, { ...draft, ticket }, 'pending')).toBe(false)
  expect(readFlangeDraft(scope)).toEqual(edited)
  expect(clearFlangeDraft(scope, edited.requestId)).toBe(true)
  expect(clearFlangeDraft(scope, edited.requestId)).toBe(true)
  expect(readFlangeDraft(scope)).toBeUndefined()
  expect(readFlangeDraft(second)).toEqual(draft)
})

it('supports a manually saved box or expected value but requires a description for retry', () => {
  const partial = { ...draft, issue: false, description: '', expected: '' }
  expect(saveFlangeDraft(scope, partial, 'manual')).toBe(true)
  expect(readFlangeDraft(scope)).toEqual(partial)
  expect(saveFlangeDraft(scope, partial, 'pending')).toBe(false)
  const expectedOnly = { ...partial, region: undefined, expected: '0.05 mm' }
  expect(saveFlangeDraft(scope, expectedOnly, 'manual')).toBe(true)
  expect(readFlangeDraft(scope)).toEqual(expectedOnly)
  expect(saveFlangeDraft(scope, { ...expectedOnly, expected: '   ' }, 'manual')).toBe(false)
})

it('rejects missing owner, malformed keys and noncanonical hole ids without sharing a default key', () => {
  for (const invalid of [
    { ownerId: undefined }, { ownerId: ' ' }, { sessionId: '' }, { sessionId: 'x'.repeat(257) },
    { jobId: 'v1' }, { featureId: 'hole-2-of-8' }, { featureId: 'hole-4-of-4' }, { featureId: 'hole-0-of-0' },
    ...['g1', 'g0', 'g02', 'g1000000', 'G2', 'g2-g3'].map(group => ({ featureId: group + '-hole-0-of-1' })),
    ...['2-of-6', '1-of-1995', '0-of-6', '01-of-6', '6-of-6', '1-of-0'].map(id => ({ featureId: 'g2-hole-' + id })),
  ]) {
    const target = { ...scope, ...invalid }
    expect(saveFlangeDraft(target, draft, 'manual')).toBe(false)
    expect(readFlangeDraft(target)).toBeUndefined()
    expect(clearFlangeDraft(target)).toBe(false)
  }
  expect(window.localStorage.length).toBe(0)
})

it('keeps invalid form data and history out of storage', () => {
  const history = { ...draft, id: ticket, drawingId: scope.jobId, revision: 1 }
  expect(saveFlangeDraft(scope, history, 'manual')).toBe(false)
  for (const invalid of [
    { requestId: 'new' }, { category: '无效' }, { expected: 'x'.repeat(501) }, { description: 'x'.repeat(2001) },
    { region: { ...region, width: 0.76 } }, { region: { ...region, height: 0 } }, { sending: true },
  ]) {
    expect(saveFlangeDraft(scope, { ...draft, ...invalid }, 'manual')).toBe(false)
  }
  expect(window.localStorage.length).toBe(0)
})

it('validates the saved target, version and payload even if another document overwrites the key', () => {
  saveFlangeDraft(scope, draft, 'manual')
  const key = onlyKey()
  const record = { version: 1, scope, mode: 'manual', draft }
  for (const change of [
    { version: 2 }, { scope: second }, { scope: { ...scope, ownerId: 'other' } }, { mode: 'sending' },
    { draft: { ...draft, sending: true } }, { draft: { ...draft, ticket } }, { draft: { ...draft, issue: 'true' } },
    { draft: { ...draft, region: { ...region, page: 2 } } }, { draft: { ...draft, region: { ...region, x: -1 } } },
  ]) {
    window.localStorage.setItem(key, JSON.stringify({ ...record, ...change }))
    expect(readFlangeDraft(scope)).toBeUndefined()
  }
  window.localStorage.setItem(key, '{')
  expect(readFlangeDraft(scope)).toBeUndefined()
  expect(clearFlangeDraft(scope, draft.requestId)).toBe(false)
  expect(saveFlangeDraft(scope, draft, 'manual')).toBe(true)
  expect(readFlangeDraft(scope)).toEqual(draft)
})

it('leaves the live form usable when access to localStorage is denied', () => {
  vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new DOMException('blocked', 'SecurityError') })
  expect(saveFlangeDraft(scope, draft, 'manual')).toBe(false)
  expect(readFlangeDraft(scope)).toBeUndefined()
  expect(clearFlangeDraft(scope)).toBe(false)
  expect(draft.description).toContain('第二孔偏移')
})

it('reports quota and deletion failures without replacing the previous save', () => {
  saveFlangeDraft(scope, draft, 'manual')
  vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new DOMException('full', 'QuotaExceededError') })
  expect(saveFlangeDraft(scope, edited, 'pending')).toBe(false)
  vi.spyOn(Storage.prototype, 'getItem').mockImplementationOnce(() => { throw new Error('read failed') })
  expect(readFlangeDraft(scope)).toBeUndefined()
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(() => { throw new Error('remove failed') })
  expect(clearFlangeDraft(scope, draft.requestId)).toBe(false)
  expect(readFlangeDraft(scope)).toEqual(draft)
  expect(clearFlangeDraft(scope)).toBe(true)
})
