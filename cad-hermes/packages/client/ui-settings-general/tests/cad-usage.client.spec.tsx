// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cssIdentifier } from '../../../../scripts/test-css-identifier.ts'
import { CadUsageSection } from '../src/client/CadUsageSection.tsx'
import { SettingsOptions } from '../src/client/SettingsOptions.tsx'
import type { SettingsRootComponentProps } from '../src/client/shell-contract.ts'

beforeEach(() => {
  // React Aria reads viewport metadata via CSS.escape, which jsdom lacks.
  if (!globalThis.CSS?.escape) vi.stubGlobal('CSS', { ...globalThis.CSS, escape: cssIdentifier })
  vi.stubGlobal('matchMedia', vi.fn((media: string) => ({ media, matches: false,
    addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() })))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('shows personal usage and refreshes points and history after check-in', async () => {
  const initial = {
    checkin: { date: '2026-12-24', checkedIn: false, streak: 6, balance: 30 },
    chatTurns: 12,
    skillInvocations: 4,
    drawingArchives: 2,
    pointsHistory: [],
  }
  const checkin = vi.fn().mockResolvedValue({
    ...initial,
    checkin: { ...initial.checkin, checkedIn: true, streak: 7, balance: 40 },
    pointsHistory: [{ id: 7, description: '每日签到 · 连续第 7 天', delta: 10, balanceAfter: 40, createdAt: '2026-12-24' }],
  })
  vi.stubGlobal('halvCadAccount', { read: vi.fn().mockResolvedValue(initial), checkin })
  render(<CadUsageSection />)
  const button = await screen.findByRole('button', { name: '每日签到' })
  fireEvent.click(button)
  expect((await screen.findByText('今日已签到')).getAttribute('data-tone')).toBe('success')
  expect(screen.queryByRole('button', { name: '每日签到' })).toBeNull()
  expect(checkin).toHaveBeenCalledOnce()
  expect(screen.getByText('40', { selector: 'dd' })).toBeDefined()
  expect(screen.getByText('12', { selector: 'dd' })).toBeDefined()
  fireEvent.click(screen.getByRole('tab', { name: '积分明细' }))
  expect(await screen.findByText('每日签到 · 连续第 7 天')).toBeDefined()
  expect(screen.getByText('余额 40')).toBeDefined()
})

it('loads only the selected activity detail when a row is expanded', async () => {
  const history = vi.fn(async (request: { view: string }) => {
    if (request.view === 'events') return { counts: { chat: 1, skill: 0, drawing: 0 }, nextCursor: null,
      items: [{ kind: 'chat', id: '20', label: '校准球阀尺寸', occurredAt: '2026-12-24T11:10:23' }] }
    if (request.view === 'month') return { days: [{ date: '2026-12-23', chat: 1, skill: 0, drawing: 0, checkedIn: true }] }
    return { question: '校准球阀尺寸', answer: '已生成校准报告', model: 'CAD', durationMs: 1200 }
  })
  vi.stubGlobal('halvCadAccount', {
    read: vi.fn().mockResolvedValue({ checkin: { date: '2026-12-24', checkedIn: false, streak: 0, balance: 5 },
      chatTurns: 1, skillInvocations: 0, drawingArchives: 0, pointsHistory: [] }), history,
  })
  render(<CadUsageSection />)
  const row = await screen.findByRole('button', { name: /校准球阀尺寸/ })
  expect(history).toHaveBeenCalledExactlyOnceWith({ view: 'events', date: '2026-12-24', kind: 'all' })
  fireEvent.click(row)
  expect(await screen.findByText('已生成校准报告')).toBeDefined()
  expect(history).toHaveBeenLastCalledWith({ view: 'detail', kind: 'chat', id: '20' })
  fireEvent.click(screen.getByRole('button', { name: /2026-12-24/ }))
  const marker = await screen.findByText('有用量', { selector: 'span' })
  const dateButton = marker.closest('[role="button"]')
  expect(dateButton).not.toBeNull()
  fireEvent.click(dateButton!)
  expect(await screen.findByRole('button', { name: /2026-12-23/ })).toBeDefined()
  expect(history).toHaveBeenLastCalledWith({ view: 'events', date: '2026-12-23', kind: 'all' })
})

it('shows a retry when account usage is unavailable and reads the real balance on retry', async () => {
  const read = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce({
    checkin: { date: '2026-12-24', checkedIn: false, streak: 0, balance: 17 },
    chatTurns: 3,
    skillInvocations: 2,
    drawingArchives: 1,
    pointsHistory: [],
  })
  vi.stubGlobal('halvCadAccount', { read, checkin: vi.fn() })
  render(<CadUsageSection />)
  expect(await screen.findByRole('alert')).toBeDefined()
  expect(screen.queryByText('可用积分')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  expect(await screen.findByText('17', { selector: 'dd' })).toBeDefined()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('retains visited CAD views and their records until the dialog closes, reloading on refresh', async () => {
  const read = vi.fn().mockResolvedValue({
    checkin: { date: '2026-12-24', checkedIn: true, streak: 1, balance: 5 },
    chatTurns: 1, skillInvocations: 0, drawingArchives: 0, pointsHistory: [],
  })
  const history = vi.fn(async ({ view }: { view: string }) => {
    if (view === 'points') return { items: [], nextCursor: null }
    if (view === 'detail') return { answer: '已生成校准报告' }
    return { counts: { chat: 1, skill: 0, drawing: 0 }, nextCursor: null,
      items: [{ kind: 'chat', id: '20', label: '校准球阀尺寸', occurredAt: '2026-12-24T11:10:23' }] }
  })
  vi.stubGlobal('halvCadAccount', { read, history })
  const rows = ['cad-account', 'models', 'general'].map((id, order) => ({ id, order, label: id }))
  const renderSection = ((_name: string, { id }: { id: string }) =>
    id === 'cad-account' ? <CadUsageSection /> : <h2>{id}</h2>) as SettingsRootComponentProps['renderFactorySlot']
  const options = (active: string) => <SettingsOptions cad rows={rows} active={active} onClose={vi.fn()} renderFactorySlot={renderSection} />
  const view = render(options('cad-account'))
  fireEvent.click(await screen.findByRole('button', { name: /校准球阀尺寸/ }))
  const answer = await screen.findByText('已生成校准报告')
  expect(screen.queryByText('models')).toBeNull()
  expect(history).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByRole('tab', { name: '积分明细' }))
  await screen.findByText('暂无积分记录。')
  view.rerender(options('models'))
  const models = screen.getByText('models')
  expect(screen.queryByRole('tab')).toBeNull()
  view.rerender(options('general'))
  view.rerender(options('cad-account'))
  expect(screen.queryByText('general')).toBeNull()
  expect(screen.getByRole('tab', { selected: true }).textContent).toBe('积分明细')
  fireEvent.click(screen.getByRole('tab', { name: '用量' }))
  expect(screen.getByRole('tabpanel').contains(answer)).toBe(true)
  expect(read).toHaveBeenCalledOnce()
  expect(history).toHaveBeenCalledTimes(3)
  view.rerender(options('models'))
  expect(screen.getByRole('heading')).toBe(models)
  view.rerender(options('cad-account'))
  fireEvent.click(screen.getByRole('button', { name: '刷新' }))
  await waitFor(() => expect(history).toHaveBeenCalledTimes(6))
  view.unmount()
  render(options('cad-account'))
  await screen.findByRole('button', { name: /校准球阀尺寸/ })
  expect(read).toHaveBeenCalledTimes(3)
  expect(screen.queryByText('已生成校准报告')).toBeNull()
  expect(screen.queryByText('models')).toBeNull()
})

it('keeps the selected day totals visible while loading a different activity filter', async () => {
  const counts = { chat: 1, skill: 2, drawing: 0 }
  const history = vi.fn().mockResolvedValueOnce({
    counts, nextCursor: null,
    items: [{ kind: 'chat', id: '20', label: '校准球阀尺寸', occurredAt: '2026-12-24T11:10:23' }],
  }).mockImplementationOnce(() => new Promise(() => {}))
  vi.stubGlobal('halvCadAccount', {
    read: vi.fn().mockResolvedValue({ checkin: { date: '2026-12-24', checkedIn: false, streak: 0, balance: 5 },
      chatTurns: 1, skillInvocations: 2, drawingArchives: 0, pointsHistory: [] }), history,
  })
  render(<CadUsageSection />)
  fireEvent.click(await screen.findByRole('button', { name: '技能 2' }))
  expect(history).toHaveBeenLastCalledWith({ view: 'events', date: '2026-12-24', kind: 'skill' })
  expect(screen.getByRole('button', { name: '全部 3' })).toBeDefined()
  expect(screen.getByRole('button', { name: '技能 2' }).getAttribute('aria-pressed')).toBe('true')
  expect(screen.queryByText('校准球阀尺寸')).toBeNull()
})
