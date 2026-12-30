// @vitest-environment jsdom
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { createWaterfallRequest, PendingQuestion, type QuestionCardSnapshot, type QuestionComposerProps } from '../src/client/contract/slots.ts'
import { createQuestionDraftStore } from '../src/client/draft-store.ts'
import { zh } from '../src/client/locales.ts'
import { QuestionComposer } from '../src/client/QuestionComposer.tsx'

afterEach(cleanup)

const id = 'stem_feature'
const label = '确认总长 36 mm'
const confirmed = { answers: [{ id, selected: [label] }] }
const messages: Record<string, string> = { ...commonZh, ...zh }

function mount() {
  const session = 'stem-slot' as SessionId
  const matched = new PendingQuestion(session, [{
    id, question: '请确认键槽总长。', options: [{ label }],
  }])
  const request = createWaterfallRequest(undefined, undefined, (channel) => { matched.detachWaterfall(channel) })
  matched.attachWaterfall(request.channel)
  const answer = vi.spyOn(matched, 'answer')
  const store = createQuestionDraftStore().create(session)
  const useStore: QuestionComposerProps['useStore'] = selector => useSyncExternalStore(
    listener => store.subscribe(listener), () => selector(store.getSnapshot()),
  )
  const useQuestionCard = ((_key: string, selector?: (card: QuestionCardSnapshot | undefined) => unknown) => {
    const card = useSyncExternalStore(matched.subscribe, matched.getSnapshot)
    return selector ? selector(card) : card
  }) as QuestionComposerProps['useQuestionCard']
  // 单题只消费问答卡、会话草稿及语言席位。
  const props = {
    matched, useQuestionCard, useStore, actions: store.actions, t: (key: string) => messages[key] ?? key,
  } as QuestionComposerProps
  render(<QuestionComposer {...props} />)
  return {
    answer, result: request.result,
    option: screen.getByRole('radio', { name: label }),
    input: screen.getByRole('textbox'),
    submit: screen.getByRole('button', { name: '提交' }),
  }
}

it('唯一选项不预选，空选回车不提交，点击选中后回车交付原始键槽选项', async () => {
  const { option, submit, answer, result } = mount()
  expect(option.getAttribute('aria-checked')).toBe('false')
  expect(submit).toHaveProperty('disabled', true)
  fireEvent.keyDown(option, { key: 'Enter' })
  expect(screen.getByText(zh['error.incomplete'])).toBeTruthy()
  expect(option.getAttribute('aria-checked')).toBe('false')
  expect(answer).not.toHaveBeenCalled()
  fireEvent.click(option)
  expect(option.getAttribute('aria-checked')).toBe('true')
  expect(submit).toHaveProperty('disabled', false)
  expect(answer).not.toHaveBeenCalled()
  fireEvent.keyDown(option, { key: 'Enter' })
  await expect(result).resolves.toEqual(confirmed)
  expect(answer).toHaveBeenCalledTimes(1)
})

it('自填替换已选总长，输入法回车和换行不提交，普通回车只交付自填值', async () => {
  const { input, option, answer, result } = mount()
  fireEvent.click(option)
  fireEvent.change(input, { target: { value: '  键槽总长 40 mm  ' } })
  expect(option.getAttribute('aria-checked')).toBe('false')
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
  expect(answer).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'Enter' })
  await expect(result).resolves.toEqual({ answers: [{ id, selected: [], custom: '键槽总长 40 mm' }] })
})

it('点击提交失败保留选择，可重试，提交中重复点击只交付一次', async () => {
  const { option, input, submit, answer, result } = mount()
  answer.mockRejectedValueOnce(new Error('键槽确认发送失败'))
  fireEvent.click(option)
  fireEvent.click(submit)
  expect(await screen.findByText('键槽确认发送失败')).toBeTruthy()
  expect(option.getAttribute('aria-checked')).toBe('true')
  expect(submit).toHaveProperty('disabled', false)
  fireEvent.click(submit)
  expect(screen.getByRole('button', { name: '正在提交…' })).toHaveProperty('disabled', true)
  expect(input).toHaveProperty('disabled', true)
  expect(option).toHaveProperty('disabled', true)
  fireEvent.click(submit)
  await expect(result).resolves.toEqual(confirmed)
  expect(answer.mock.calls).toEqual([[confirmed], [confirmed]])
})
