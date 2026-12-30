/** 与 CAD 出图器共用格序，按模型空间坐标绘制形位框。 */
import type { BalloonBox, BalloonPoint, BalloonScene } from './cad-balloon-contract.ts'
import type { DrawingEntity } from './cad-drawing-entity.ts'

type Frame = Extract<DrawingEntity, { type: 'feature_control_frame' }>
type Label = BalloonScene['texts'][number]

/**
 * @param links 本版位置度要求关联的图元。
 * @param entities 已验证基准三角落点的图元。
 * @param featureId 受控孔组，缺少检验项时只绘图。
 * @returns 参与位置度复验的基准尺寸，独立于标注摆放和当前工序的勾选范围。
 */
export function positionDatumDimensions(links: string[], entities: DrawingEntity[], featureId?: string) {
  if (!featureId) return []
  const controlled = featureId.replace(/holes$/u, 'hole-dimension')
  const ids = links.filter(id => id !== controlled && /^(?:bore|outer|(?:g\d+-)?hole)-dimension$/u.test(id))
  // 盲孔本身也会引用加工面文字，只有基准三角落在实际剖面边上时才关联净厚。
  if (entities.some(item => item.type === 'datum_feature' && item.edgeIndex !== undefined && links.includes(item.id))) {
    ids.push('thickness-dimension')
  }
  return ids
}

function symbolPath(symbol: Frame['cells'][0]['symbol'], x: number, y: number, size: number) {
  if (symbol === 'flatness') {
    const half = size * 0.18
    return `M${x - 2 * half} ${y - half} L${x + half} ${y - half} L${x + 2 * half} ${y + half} L${x - half} ${y + half} Z`
  }
  if (symbol !== 'position') throw new Error('气泡图仅支持无基准平面度和带基准位置度公差框。')
  const radius = size * 0.25
  const arm = size * 0.38
  const arc = `A${radius} ${radius} 0 0 1`
  return [
    `M${x + radius} ${y} ${arc} ${x - radius} ${y} ${arc} ${x + radius} ${y} Z`,
    `M${x - arm} ${y} L${x + arm} ${y} M${x} ${y - arm} L${x} ${y + arm}`,
  ].join(' ')
}

function cellLabel(text: string, width: number, height: number, at: BalloonPoint, bounds: BalloonBox): Label {
  return { text, height: Math.min(height * 0.52, width * 0.8 / text.length), at, angle: 0, bounds }
}

/**
 * @param frame 左下角定位的平面度或位置度框。
 * @param anchor DWG 第二格文字中心，缺省时按格宽计算。
 * @returns 公差文字以全框为裁切边界，符号和基准格独立阻挡穿格引线。
 */
export function frameAnnotation(frame: Frame, anchor?: BalloonPoint) {
  const { insert: [left, bottom], height, cells } = frame
  const [symbol, value, ...references] = cells
  if (symbol.symbol === 'flatness' && references.length) throw new Error('请使用无基准平面度公差框。')
  const divider = left + symbol.width
  const right = left + cells.reduce((sum, cell) => sum + cell.width, 0)
  const top = bottom + height
  const y = bottom + height / 2
  const bounds = { left, bottom, right, top }
  const commands = [
    `M${left} ${bottom} L${right} ${bottom} L${right} ${top} L${left} ${top} Z`,
    `M${divider} ${bottom} L${divider} ${top}`,
  ]
  const obstacles = [{ ...bounds, right: divider }]
  const label = cellLabel(value.value, value.width, height, anchor ?? [divider + value.width / 2, y], bounds)
  const datums: Label[] = []
  let x = divider + value.width
  for (const { datum, width } of references) {
    if (!/^[A-Z]{1,2}$/u.test(datum)) throw new Error('请核对位置度基准代号。')
    commands.push(`M${x} ${bottom} L${x} ${top}`)
    const cell = { left: x, bottom, right: x + width, top }
    datums.push(cellLabel(datum, width, height, [x + width / 2, y], cell))
    obstacles.push(cell)
    x += width
  }
  commands.push(symbolPath(symbol.symbol, left + symbol.width / 2, y, Math.min(symbol.width, height)))
  return { d: commands.join(' '), label, datums, obstacles, lineAnchor: undefined }
}
