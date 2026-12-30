/** 仅用冻结排布与本机图元生成独立的检验草稿。 */
import {
  balloonMark, balloonPoint, balloonScene, type BalloonCandidate, type BalloonMark, type BalloonScene, type BalloonSource,
} from './cad-balloon-contract.ts'
import { annotationTransform, balloonLayer, balloonRender } from './cad-balloon-render.ts'
import { CAD_PRODUCT } from './cad-brand.ts'
import type { ReportMeta } from './cad-report-contract.ts'

const invalidDrawing = '气泡图的图元或坐标无效，请核对原图。'
const mismatch = '检验草稿与图版、气泡编号或测点不符，请核对历史记录。'

function xml(value: string) {
  return value.replaceAll(/[\p{Cc}\p{Cs}\p{Bidi_Control}\uFFFE\uFFFF]/gu, '\ufffd')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;')
}

function model(scene: BalloonScene, scale: number) {
  const paths = scene.paths.map(({ d, layer }) => {
    // 仅接受场景生成器的移动、直线、圆弧与闭合命令，保留浮点数指数形式。
    if (!/^M[MLAZ0-9eE+., -]+$/u.test(d)) throw new Error(invalidDrawing)
    const { hatch, dash, strokeWidth } = balloonLayer(layer, scale)
    if (hatch) return `<path d="${d}" fill="black" fill-opacity="0.12" stroke="none"/>`
    const pattern = dash ? ` stroke-dasharray="${dash}"` : ''
    return `<path d="${d}" stroke-width="${strokeWidth}"${pattern}/>`
  })
  const labels = scene.texts.map(label =>
    `<text transform="${annotationTransform(label)}" font-size="${label.height}">${xml(label.text)}</text>`)
  return `<g transform="scale(1 -1)" fill="none" stroke="black">${paths.join('')}</g>${labels.join('')}`
}

function balloons(render: ReturnType<typeof balloonRender>, marks: BalloonMark[], meta: ReportMeta) {
  const { byKey, geometry, radius } = render
  const scale = radius / 16
  const numbers = new Set<number>()
  const points = new Set<string>()
  const groups: string[] = []
  for (const row of marks) {
    if (row.retired) continue
    const candidate = byKey.get(row.key)
    if (!candidate || candidate.number !== row.number || candidate.signature !== row.signature ||
        !candidate.positions.length || candidate.item.reference || !balloonPoint.safeParse(candidate.anchor).success ||
        !balloonMark.safeParse(row).success || !row.center || row.issue || numbers.has(row.number)) {
      throw new Error(mismatch)
    }
    numbers.add(row.number)
    for (const point of candidate.positions) {
      const id = JSON.stringify([candidate.item.id, point.id])
      if (points.has(id)) throw new Error(mismatch)
      points.add(id)
    }
    const { tip, dotRadius, label, fontSize } = geometry(row, row.center)
    if (!tip || !tip.every(Number.isFinite)) throw new Error(invalidDrawing)
    const [x, y] = row.center
    const dot = dotRadius > 0 ? `<circle cx="${tip[0]}" cy="${-tip[1]}" r="${dotRadius}"/>` : ''
    const outlineWidth = (row.locked ? 2 : 1.2) * scale
    groups.push(
      `<g data-number="${label}" data-item-id="${xml(candidate.item.id)}">`,
      `<line x1="${x}" y1="${-y}" x2="${tip[0]}" y2="${-tip[1]}" stroke="black" stroke-width="${1.1 * scale}"/>`,
      dot,
      `<circle cx="${x}" cy="${-y}" r="${radius}" fill="white" stroke="black" stroke-width="${outlineWidth}"/>`,
      `<text x="${x}" y="${-y}" font-size="${fontSize}">${label}</text></g>`,
    )
  }
  if (numbers.size !== byKey.size || points.size !== meta.pointCount) throw new Error(mismatch)
  return groups.join('')
}

function heading(source: BalloonSource, meta: ReportMeta, frame: ReturnType<typeof balloonRender>['frame']) {
  const part = source.sheet.part === 'flange' ? '法兰' : '阀杆'
  const mode = meta.mode === 'hole' ? '逐孔' : '按组'
  const title = `${CAD_PRODUCT}　${part}检验气泡图（草稿）　待复核`
  const fields = [`工序 ${meta.operation}`, `批次 ${meta.batch}`, `件号 ${meta.piece}`]
  const summary = fields.join('　')
  const lines = [
    ...(summary.length <= 44 ? [summary] : fields),
    `${mode}　修订 ${meta.revision}　已测 ${meta.measuredCount}/${meta.pointCount}　${meta.createdAt}`,
    `报告 ${meta.id}`,
    `图版 ${meta.jobId}`,
  ]
  // 标题区独立于图框，长工序、批次或件号单独占行，按最长可见字数缩小该行。
  const size = frame.width / 48
  const height = (lines.length + 2) * size * 1.5
  const top = frame.top - height
  const x = frame.left + size
  const text = lines.map((value, index) => {
    const fontSize = Math.min(size, (frame.width - 2 * size) / value.length)
    const y = top + (index + 2.5) * size * 1.5
    return `<text x="${x}" y="${y}" font-size="${fontSize}">${xml(value)}</text>`
  })
  const headingText = `<text x="${x}" y="${top + 1.5 * size}" font-size="${1.3 * size}">${title}</text>`
  return { title, top, height, markup: `<g text-anchor="start">${headingText}${text.join('')}</g>` }
}

/**
 * @param source 与报告同版的本地图纸和检验特性。
 * @param candidates 按历史编号方式还原的活动特性及测点。
 * @param marks 已按冻结圆心复核的气泡及引线落点。
 * @param meta 对应检验表的归档回执。
 * @returns 含工序、批次、件号和版次的无脚本 SVG 检验草稿。
 */
export function reportSvg(
  source: BalloonSource, candidates: BalloonCandidate[], marks: BalloonMark[], meta: ReportMeta,
): string {
  if (meta.jobId !== source.sheet.versionId || !candidates.length) throw new Error(mismatch)
  const { scene } = source
  if (!balloonScene.safeParse(scene).success) throw new Error(invalidDrawing)
  const render = balloonRender(scene, candidates)
  if (render.byKey.size !== candidates.length) throw new Error(mismatch)
  const { frame } = render
  const header = heading(source, meta, frame)
  const height = frame.height + header.height
  const viewBox = [frame.left, header.top, frame.width, height]
  if (!viewBox.every(Number.isFinite)) throw new Error(invalidDrawing)
  const scale = scene.radius / 16
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox.join(' ')}" font-family="sans-serif"`,
    ' text-anchor="middle" dominant-baseline="central">',
    `<title>${header.title}</title>`,
    `<rect x="${frame.left}" y="${header.top}" width="${frame.width}" height="${height}" fill="white"/>`,
    header.markup,
    model(scene, scale),
    balloons(render, marks, meta),
    '</svg>',
  ].join('')
}
