// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { SourceBalloonWorkspace } from '../src/client/cad-source-balloon-workspace.tsx'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const file = { name: '原件.pdf', id: 'sha256:' + 'b'.repeat(64) }

it('逐项定位非连续编号的冲突，重排后保留未解决项，全部修复才可导出', async () => {
  const marks = [
    { serial: 1, x: .15, y: .5, text: '160', original: '160', checked: false },
    { serial: 9, x: .5, y: .2, text: '200', original: '200', checked: false, center: { x: .5, y: 0 } },
    { serial: 15, x: .5, y: .8, text: '132', original: '132', checked: true, center: { x: .5, y: 1 } },
  ]
  cadDrawing.mockResolvedValueOnce({
    image: { width: 1400, height: 1000, data: 'iVBORw0KGgoAAA==' },
    method: 'text', page: 1, pages: 1, revision: 1, incomplete: false, marks,
  })
  render(<SourceBalloonWorkspace api={{ cadDrawing }} sessionId="conflicts" upload={file} choices={[]} />)
  click('生成气泡图')
  await screen.findByText('尺寸清单 · 3')
  expect(screen.getAllByText('位置冲突')).toHaveLength(2)
  click('定位气泡 09')
  expect(button('气泡 09 200').getAttribute('aria-pressed')).toBe('true')
  click('定位气泡 15')
  expect(button('气泡 15 132').getAttribute('aria-pressed')).toBe('true')
  click('定位气泡 09')
  click('恢复自动位置')
  expect(screen.getAllByText('位置冲突')).toHaveLength(1)
  expect(button('保存草稿').hasAttribute('disabled')).toBe(false)
  expect(button('导出检验表').hasAttribute('disabled')).toBe(true)
  expect(button('导出气泡图').hasAttribute('disabled')).toBe(true)
  click('定位气泡 15')
  click('恢复自动位置')
  expect(screen.queryByText('位置冲突')).toBeNull()
  expect(button('导出检验表').hasAttribute('disabled')).toBe(false)
  expect(button('导出气泡图').hasAttribute('disabled')).toBe(false)
})
