import { expect, it } from 'vitest'
import { cadLocale, cadModelLabel } from '../src/cad-brand.ts'
import { resolveDesktopLocale, resolveDesktopStartupLocale } from '../src/locale.ts'

it.each(['zh-CN', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt'])('brands every shell message for %s', language => {
  const source = resolveDesktopLocale(language)
  const { messages } = cadLocale(resolveDesktopStartupLocale(null, [language]))
  expect(messages.aboutMenu).toContain('简栈 CAD')
  expect(messages.aboutProduct).toBe('简栈 CAD')
  expect(messages.cadManualUpdateDetail).toContain('简栈 CAD')
  expect(messages.cliCommandMenu).toContain('halv')
  expect(messages.cliCommandNewTerminal).toContain('halv --version')
  expect(Object.values(messages).join('\n')).not.toMatch(/deep\s*seek|harness|\bdsh\b/iu)
  expect(source.messages.aboutProduct).toBe('DeepSeek Harness')
  expect(cadLocale(source).messages).toBe(messages)
})

it('keeps managed model variants distinguishable', () => {
  expect(cadModelLabel('DeepSeek-V4.1-Flash')).toBe('HALV-V4.1-Flash')
  expect(cadModelLabel('Deep Seek V4.1 Pro')).toBe('HALV V4.1 Pro')
  expect(cadModelLabel('CAD Vision')).toBe('CAD Vision')
})
