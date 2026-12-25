// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CadUsageSection } from '../src/client/CadUsageSection.tsx'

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
  fireEvent.click(await screen.findByRole('button', { name: '每日签到' }))
  expect((await screen.findByRole('button', { name: '今日已签到' })).hasAttribute('disabled')).toBe(true)
  expect(checkin).toHaveBeenCalledOnce()
  expect(screen.getByText('40')).toBeDefined()
  expect(screen.getByText('12')).toBeDefined()
  expect(screen.getByText('每日签到 · 连续第 7 天')).toBeDefined()
  expect(screen.getByText('+10 · 余额 40')).toBeDefined()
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
  expect(await screen.findByText('17')).toBeDefined()
  expect(screen.queryByRole('alert')).toBeNull()
})
