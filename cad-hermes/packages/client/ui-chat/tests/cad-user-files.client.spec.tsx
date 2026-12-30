// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment/types'
import { UserContent } from '../src/client/chat/UserContent.tsx'

it('同名图纸在发送后保留附件序号和原始文件身份', () => {
  vi.stubGlobal('__HALV_CAD_DESKTOP__', true)
  const attachments = ['four', 'eight'].map(id => ({
    type: 'file' as const, file: { attachmentId: brandString<AttachmentId>(id), name: '法兰.dwg', bytes: 128 },
  }))
  const props = { content: { text: '', extraBlocks: [], attachments }, interactive: true, facts: {} }
  try {
    const view = render(<UserContent {...props as Parameters<typeof UserContent>[0]} />)
    const buttons = view.getAllByRole('button')
    expect(buttons.map(item => item.title)).toEqual(['[1] 法兰.dwg', '[2] 法兰.dwg'])
    expect(buttons.map(item => item.dataset.cadUpload)).toEqual(['four', 'eight'])
    expect(buttons.map(item => item.dataset.cadName)).toEqual(['法兰.dwg', '法兰.dwg'])
    expect(buttons.map(item => item.dataset.cadIndex)).toEqual(['0', '1'])
    view.unmount()
  } finally {
    vi.unstubAllGlobals()
  }
})
