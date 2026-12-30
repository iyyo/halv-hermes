import { useLayoutEffect, useState, type RefObject } from 'react'
import { DOCUMENT_ZOOM } from '@deepseek-ai/dsh-client-ui-primitives/src/client/document-zoom.ts'

/** 窄窗初始视野、主动定位和手动设置的倍率。 */
export type BalloonZoom = 'compact' | 'selection' | number
export const maximumBalloonZoom = 12

/**
 * 按实际纸面可视区换算气泡直径。28 像素的圆可显示约 12 像素的三位编号。
 * @param request 当前缩放方式，手动倍率优先。
 * @param viewport 可随工序清单展开或收起的滚动区域。
 * @param frame 预览和导出共用的模型图框。
 * @param radius 当前气泡的模型空间半径。
 * @param dense 是否为压缩了气泡半径的逐孔图。
 * @returns 与项目缩放控件步长对齐的显示倍率。
 */
export function useBalloonZoom(request: BalloonZoom, viewport: RefObject<HTMLDivElement | null>,
  frame: { width: number; height: number }, radius: number, dense: boolean) {
  const [detail, setDetail] = useState(0)
  const measure = request === 'selection' || (request === 'compact' && dense)
  useLayoutEffect(() => {
    const element = viewport.current
    if (!measure || !element) return
    const update = () => {
      const scale = Math.min(element.clientWidth / frame.width, element.clientHeight / frame.height)
      if (scale <= 0) return
      const desired = 28 / (2 * radius * scale)
      const { step } = DOCUMENT_ZOOM
      setDetail(Math.min(maximumBalloonZoom, Math.ceil(desired / step) * step))
    }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [measure, viewport, frame, radius])
  if (typeof request === 'number') return request
  const minimum = request === 'compact' ? 2 : 3
  return measure ? Math.max(minimum, detail) : minimum
}
