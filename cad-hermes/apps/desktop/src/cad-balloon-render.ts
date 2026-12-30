/** 交互画布和检验草稿共用模型坐标、标注边缘和显示号。 */
import type { BalloonCandidate, BalloonMark, BalloonPoint, BalloonScene } from './cad-balloon-contract.ts'
import { balloonRadius } from './cad-balloon-layout.ts'
import { textExitFraction } from './cad-balloon-text.ts'

/**
 * @param layer 原图层名。
 * @param scale 画布用屏幕像素，独立矢量图按图幅换算为模型单位。
 * @returns 线宽、虚线节距及填充类型。
 */
export function balloonLayer(layer: string, scale = 1) {
  const thin = layer === 'CENTER' || layer === 'DIMENSIONS' || layer === 'HIDDEN'
  const pattern = layer === 'CENTER' ? [6, 3, 1, 3] : layer === 'HIDDEN' ? [4, 2] : undefined
  const dash = pattern?.map(length => length * scale).join(' ')
  return { thin, dash, hatch: layer === 'HATCH', strokeWidth: (thin ? 0.8 : 1.5) * scale }
}

/**
 * @param label 模型空间标注。
 * @returns 文字保持正向的 SVG 变换。
 */
export function annotationTransform({ at: [x, y], angle }: BalloonScene['texts'][number]) {
  return `translate(${x} ${-y}) rotate(${-angle})`
}

// 同一文字中心可能有多条注记，引线从圆心侧遇到的第一道文字边界截止。
function leaderTip(anchor: BalloonPoint, center: BalloonPoint, labels: BalloonScene['texts']): BalloonPoint {
  let fraction = 0
  for (const label of labels) fraction = Math.max(fraction, textExitFraction(label, center))
  if (fraction === 1) return center
  return [
    anchor[0] + (center[0] - anchor[0]) * fraction,
    anchor[1] + (center[1] - anchor[1]) * fraction,
  ]
}

/**
 * @param scene 原图模型空间与标注。
 * @param candidates 按关联键匹配的活动特性。
 * @returns SVG 图框、候选索引、引线及编号几何和本次排布的气泡半径。
 */
export function balloonRender(scene: BalloonScene, candidates: BalloonCandidate[]) {
  const { box } = scene
  const radius = balloonRadius(scene, candidates)
  const padding = 1.3 * radius
  const frame = {
    left: box.left - padding, top: -box.top - padding,
    width: box.right - box.left + 2 * padding, height: box.top - box.bottom + 2 * padding,
  }
  const byKey = new Map(candidates.map(row => [row.key, row]))
  const labels = new Map<string, BalloonScene['texts']>()
  for (const label of scene.texts) {
    if (!label.bounds) continue
    const key = label.at.join(',')
    const group = labels.get(key) ?? []
    group.push(label)
    labels.set(key, group)
  }
  function geometry(row: BalloonMark, center: BalloonPoint) {
    const candidate = byKey.get(row.key)
    const anchor = row.leader ?? candidate?.anchor
    const text = anchor && !row.leader && !candidate?.holeId && labels.get(anchor.join(','))
    const tip = anchor && text ? leaderTip(anchor, center, text) : anchor
    const label = String(row.number).padStart(2, '0')
    const fontSize = radius * Math.min(1.07, 2.65 / label.length)
    return { tip, dotRadius: text ? 0 : radius * 0.12, label, fontSize }
  }
  return { frame, byKey, geometry, radius }
}
