import { afterEach, beforeEach } from 'vitest'

// jsdom 缺少 Animate UI 菜单高亮使用的 Web Animations API。
const needsAnimate = !('animate' in Element.prototype)

beforeEach(() => {
  if (needsAnimate) Object.defineProperty(Element.prototype, 'animate', { configurable: true, value() {
    const animation = {
      onfinish: null as (() => void) | null, playState: 'finished', finished: Promise.resolve(),
      cancel() { animation.onfinish = null },
      finish() { animation.onfinish?.() },
    }
    queueMicrotask(() => { animation.finish() })
    return animation
  } })
})
afterEach(() => {
  if (needsAnimate) Reflect.deleteProperty(Element.prototype, 'animate')
})
