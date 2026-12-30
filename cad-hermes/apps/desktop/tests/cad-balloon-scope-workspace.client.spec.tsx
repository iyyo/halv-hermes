// @vitest-environment jsdom
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { cadDrawing, current, open, operation, submission, target } from './cad-balloon-workspace.fixture.tsx'
import { button, click } from './cad-flange-workspace.fixture.ts'
import './cad-flange-group-controls.fixture.ts'

async function chooseBore() {
  fireEvent.click(await screen.findByRole('button', { name: /检验范围/u }))
  fireEvent.click(await screen.findByRole('checkbox', { name: /外径/u }))
  click('应用')
  await waitFor(() => { expect(screen.queryByRole('button', { name: '气泡 01' })).toBeNull() })
  await screen.findByText('未保存')
}

it('缩小工序时保留原号和锁定，阻止未保存切换，保存后可恢复全图', async () => {
  await open()
  click('气泡 02')
  click('锁定位置')
  await chooseBore()
  expect(button('气泡 02').getAttribute('data-locked')).toBe('true')
  operation('磨削（第2次装夹）')
  expect(cadDrawing).toHaveBeenCalledTimes(2)
  click('继续编辑')
  expect(screen.getByLabelText('工序')).toHaveProperty('value', '精车')
  const itemIds = [target.jobId + '/bore']
  const rows = [{ ...current.rows[1], locked: true }, { ...current.rows[0], retired: true }]
  const saved = { ...target, revision: 3, rows, itemIds }
  cadDrawing.mockRejectedValueOnce(new Error('回执丢失')).mockResolvedValueOnce(saved)
  click('保存草稿')
  await screen.findByText('回执丢失')
  const request = submission(cadDrawing.mock.lastCall?.[0])
  expect(request).toMatchObject({ itemIds, rows, revision: 2 })
  click('重试保存')
  await screen.findByText('精车 · 修订 3')
  expect(submission(cadDrawing.mock.lastCall?.[0])).toEqual(request)
  cadDrawing.mockResolvedValueOnce({ current: saved, parent: null })
  click('重新读取')
  await waitFor(() => { expect(button('重新读取')).toHaveProperty('disabled', false) })
  fireEvent.click(await screen.findByRole('button', { name: /检验范围.*1\/2/u }))
  click('全选')
  click('应用')
  await screen.findByRole('button', { name: '气泡 01' })
  expect(button('气泡 02').getAttribute('data-locked')).toBe('true')
  cadDrawing.mockResolvedValueOnce({ ...target, revision: 4, rows: [current.rows[0], rows[0]] })
  click('保存草稿')
  await screen.findByText('精车 · 修订 4')
  expect(submission(cadDrawing.mock.lastCall?.[0]).itemIds).toBeUndefined()
})

it('首次载入不同装夹时从 01 编号，保存回执遗漏范围要求重新核对', async () => {
  await open()
  const other = { ...target, operation: '铣削（第2次装夹）' }
  cadDrawing.mockResolvedValueOnce({ current: { ...other, revision: 0, rows: [] }, parent: null })
  operation(other.operation)
  await screen.findByText(other.operation + ' · 新草稿')
  fireEvent.click(screen.getByRole('button', { name: /检验范围/u }))
  fireEvent.click(await screen.findByRole('checkbox', { name: /外径/u }))
  click('应用')
  await screen.findByText('未保存')
  expect(screen.queryByRole('button', { name: '气泡 02' })).toBeNull()
  cadDrawing.mockImplementationOnce(async (input) => {
    const saved = submission(input)
    return { ...other, rows: saved.rows, revision: 1 }
  })
  click('保存草稿')
  await screen.findByText(/保存回执与本次气泡布局不符/u)
  const saved = submission(cadDrawing.mock.lastCall?.[0])
  expect(saved).toMatchObject({ ...other, revision: 0, itemIds: [target.jobId + '/bore'] })
  expect(saved.rows).toEqual([expect.objectContaining({ key: current.rows[1]?.key, number: 1, retired: false })])
  expect(button('重新读取草稿')).toBeDefined()
})
