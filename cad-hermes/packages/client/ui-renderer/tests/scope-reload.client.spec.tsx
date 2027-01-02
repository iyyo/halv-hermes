// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished } from 'vitest'
import { SlotRegistry } from '../src/client/registry.ts'
import { createSlotRenderer } from '../src/client/scoped-slots.tsx'

afterEach(cleanup)

async function application() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry).await()
  ctx.slots.install(createSlotRenderer())
  return ctx
}

function installSession(ctx: Context) {
  const binding = { key: undefined, hooks: {}, keyedHooks: {}, props: {} }
  const current = { getSnapshot: () => binding, subscribe: () => () => {} }
  return ctx.plugin({
    inject: ['slots'],
    apply(scope: Context) {
      scope.slots.installScope('session', { current, bindingSource: () => current })
    },
  })
}

it('resumes the application after a session plugin reload across separate renders', async () => {
  const ctx = await application()
  ctx.slots.register({ name: 'root' }, () => <main>Workspace</main>)
  const first = installSession(ctx)
  await first.await()
  const view = render(<>{ctx.slots.renderSlot('root', {})}</>)
  expect(view.container.textContent).toBe('Workspace')
  await act(async () => { await first.dispose() })
  expect(view.container.childElementCount).toBe(0)
  await act(async () => { await installSession(ctx).await() })
  expect(view.container.textContent).toBe('Workspace')
})

it('resumes after the session returns before the layout during a services reload', async () => {
  const ctx = await application()
  const first = await installSession(ctx)
  const unregister = ctx.slots.register({ name: 'root' }, () => <main>Workspace</main>)
  const view = render(<>{ctx.slots.renderSlot('root', {})}</>)
  expect(view.container.textContent).toBe('Workspace')
  await act(async () => { await first.dispose() })
  await act(async () => { unregister() })
  await act(async () => { await installSession(ctx).await() })
  expect(view.container.childElementCount).toBe(0)
  await act(async () => {
    ctx.slots.register({ name: 'root' }, () => <main>Restored</main>)
  })
  expect(view.container.textContent).toBe('Restored')
})

it('reports a missing session owner on initial assembly', async () => {
  const ctx = await application()
  ctx.slots.register({ name: 'root' }, () => <main>Workspace</main>)
  expect(() => render(<>{ctx.slots.renderSlot('root', {})}</>))
    .toThrow("scope 'session-maybe' rendered without an installed adapter")
})
