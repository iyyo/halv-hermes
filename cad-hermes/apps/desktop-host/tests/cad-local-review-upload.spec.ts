import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { requestLocalCad } from '../src/cad-local-request.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function request() {
  vi.useFakeTimers()
  const bus = new EventEmitter()
  const send = vi.fn((_message: { requestId: string; type: string }) => true)
  vi.stubGlobal('process', {
    ...process, connected: true, send, on: bus.on.bind(bus), once: bus.once.bind(bus), off: bus.off.bind(bus),
  })
  const abort = new AbortController()
  const digest = 'a'.repeat(64)
  const result = requestLocalCad(digest, abort.signal, 'test-session', 'review-upload')
  const requestId = send.mock.calls[0]?.[0].requestId
  expect(requestId).toBeTruthy()
  expect(send.mock.calls[0]?.[0]).toEqual({
    requestId, type: 'halv-cad-local', input: digest, operation: 'review-upload', sessionId: 'test-session',
  })
  function reply() {
    bus.emit('message', { type: 'halv-cad-local', requestId, value: 'review' })
  }
  function cleaned() {
    expect(bus.listenerCount('message')).toBe(0)
    expect(bus.listenerCount('disconnect')).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  }
  return { abort, result, send, reply, requestId, cleaned }
}

it.each(['取消', '超时'])('审阅%s仅向主进程发送一次同请求取消消息，并清理监听', async (reason) => {
  const { abort, result, send, reply, requestId, cleaned } = request()
  if (reason === '取消') abort.abort()
  else vi.advanceTimersByTime(120_000)
  await expect(result).rejects.toThrow(reason)
  reply()
  abort.abort()
  vi.runAllTimers()
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[1]?.[0]).toEqual({ type: 'halv-cad-review-cancel', requestId })
  cleaned()
})

it('正常返回后取消不会中断其他审阅', async () => {
  const { abort, result, send, reply, cleaned } = request()
  reply()
  await expect(result).resolves.toBe('review')
  abort.abort()
  vi.runAllTimers()
  expect(send).toHaveBeenCalledTimes(1)
  cleaned()
})
