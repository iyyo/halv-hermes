/** 将同一图版的检验特性投影为工序气泡草稿。 */
import {
  balloonPlan, type BalloonCandidate, type BalloonLine, type BalloonMode, type BalloonPlan, type BalloonPoint, type BalloonSource,
} from './cad-balloon-contract.ts'
import type { InspectionItem, InspectionPosition, InspectionSheet } from './cad-inspection-contract.ts'
import { independentThreadStatement } from './cad-thread-statement.ts'

type Candidates = { candidates: BalloonCandidate[]; retired: BalloonLine[]; issues: string[] }
type Views = { item: InspectionItem; views: Set<string>; points: Map<string, InspectionPosition> }
const encoder = new TextEncoder()

function requirement(item: InspectionItem, perHole = false) {
  // 同一角位逐孔复验时只忽略孔数，保留加工面、基准端、锥度和规格。
  const diameter = /^(?:g\d+-)?(?:hole|taper-other)-dimension$/u.test(item.dimensionId)
  const statement = perHole && diameter && (/盲孔|锥销孔/u.test(item.statement) || item.featureId.endsWith('-holes'))
    ? item.statement.replace(/^(G\d+\s+)?\d+×/u, '$1') : item.statement
  // 注法包含加工面、旋向等仅凭标称值无法区分的要求。
  return JSON.stringify([
    item.featureId, statement, item.unit, item.nominal, item.designation,
    item.lowerLimit, item.upperLimit, item.toleranceSource,
  ])
}

function centerOf(point: InspectionPosition) {
  if (!point.center) return null
  // 同一分度位置改孔数后，三角函数末位可能不同。按两坐标的共同量级保留 14 位有效数字。
  const [x, y] = point.center
  const digits = Math.max(0, 13 - Math.floor(Math.log10(Math.max(1, Math.abs(x), Math.abs(y)))))
  return [Number(x.toFixed(digits)), Number(y.toFixed(digits))]
}

function geometry(point: InspectionPosition) {
  return JSON.stringify([point.holeId ?? point.instanceId, centerOf(point), point.angleDegrees])
}

// 定位孔移动时，基准代号与受控孔坐标可能都不变。按全图检验项核对引用的基准。
function datumGeometry({ scene, sheet }: BalloonSource) {
  const dimensions = scene.positionDatumDimensions
  if (!dimensions?.length) return []
  return sheet.characteristics.filter(row => dimensions.includes(row.dimensionId))
    .map(row => JSON.stringify([row.dimensionId, row.nominal, row.positions.map(geometry).sort()])).sort()
}

// FNV-1a 仅用于同步比较设计内容。图版、视图、标注位置、显示序号和 DWG 句柄均可随重绘改变。
function signature(item: InspectionItem, positions: InspectionPosition[], perHole: boolean, datums: string[] = []) {
  const design = JSON.stringify([requirement(item, perHole), positions.map(geometry).sort(), ...datums])
  let hash = 0xcbf29ce484222325n
  for (const byte of encoder.encode(design)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n)
  }
  return 'v1-' + hash.toString(16).padStart(16, '0')
}

/** 只对直接父版的旧式尺寸注法核对等价性。旧图、旧报告的签名保持原值。 */
export function legacyThreadSignatures(current: InspectionSheet, parent: InspectionSheet) {
  if (parent.part !== 'stem' || current.part !== 'stem' || current.drawingId !== parent.drawingId) return
  const items = new Map(current.characteristics.map(item => [item.id, item]))
  const matches: Record<string, string> = {}
  for (const old of parent.characteristics) {
    const statement = independentThreadStatement(old)
    if (statement === old.statement) continue
    const next = items.get(old.id)
    if (!next || next.designation !== null || old.dimensionId !== next.dimensionId || old.name !== next.name) continue
    const normalized = { ...old, statement, designation: null }
    if (signature(normalized, old.positions, false) === signature(next, next.positions, false)) {
      matches[next.id] = signature(old, old.positions, false)
    }
  }
  if (Object.keys(matches).length) return matches
}

function dimensionAnchor(source: BalloonSource, item: InspectionItem) {
  const { anchors } = source.scene
  if (item.readback) return item.readback.anchor
  return Object.hasOwn(anchors, item.dimensionId) ? anchors[item.dimensionId] ?? null : null
}

function uniqueItems(characteristics: InspectionItem[], issues: string[], source?: BalloonSource) {
  const items = new Map<string, Views>()
  for (const item of characteristics) {
    if (item.reference) continue
    let entry = items.get(item.id)
    if (!entry) {
      entry = { item, views: new Set(), points: new Map() }
      items.set(item.id, entry)
    } else if (requirement(entry.item) !== requirement(item)) {
      issues.push(item.name + '的跨视图要求不一致，请人工确认特性 ' + item.id)
      continue
    } else if (!entry.item.readback && (item.readback || (source && !dimensionAnchor(source, entry.item)))) {
      entry.item = item
    }
    for (const view of item.views) entry.views.add(view)
    for (const point of item.positions) {
      const known = entry.points.get(point.id)
      if (!known) entry.points.set(point.id, point)
      else if (geometry(known) !== geometry(point)) {
        issues.push(item.name + '的测点几何不一致，请人工确认测点 ' + point.id)
      }
    }
  }
  return Array.from(items.values(), ({ item, views, points }) => ({
    ...item, views: [...views], positions: [...points.values()],
  }))
}

/**
 * @param sheet 当前图版的检验清单。
 * @returns 按图纸顺序合并视图的非参考特性，每项保留按测点 ID 去重的全部位置。
 */
export function balloonScopeItems(sheet: InspectionSheet): InspectionItem[] {
  return uniqueItems(sheet.characteristics, [])
}

function scopeCharacteristics(sheet: InspectionSheet, itemIds: readonly string[] | undefined, issues: string[]) {
  if (itemIds === undefined) return sheet.characteristics
  const scope = balloonPlan.shape.itemIds.unwrap().safeParse(itemIds)
  if (!scope.success) {
    issues.push('工序检验范围须选 1～2048 个特性，特性 ID 去除首尾空格后须为 1～512 个字符且不能重复。')
    return
  }
  const selected = new Set(scope.data)
  const items = sheet.characteristics.filter(item => selected.has(item.id))
  const available = new Set(items.filter(item => !item.reference).map(item => item.id))
  for (const id of selected) {
    if (available.has(id)) continue
    const reason = items.some(item => item.id === id) ? '参考项' : '未知特性'
    issues.push('工序检验范围包含' + reason + ' ' + id + '，请重新选择。')
    return
  }
  return items
}

function orderedItems(items: InspectionItem[], initialOrder?: readonly string[]) {
  if (initialOrder === undefined) return items
  const order = balloonPlan.shape.itemIds.unwrap().safeParse(initialOrder)
  if (!order.success || order.data.length !== items.length) return
  const byId = new Map(items.map(item => [item.id, item]))
  const ordered: InspectionItem[] = []
  for (const id of order.data) {
    const item = byId.get(id)
    if (!item) return
    ordered.push(item)
  }
  return ordered
}

function groupsOf(item: InspectionItem, split: boolean) {
  const groups = new Map<string | null, InspectionPosition[]>()
  if (!split || !item.positions.length) return groups.set(null, item.positions)
  for (const point of item.positions) {
    const hole = point.holeId ?? null
    const group = groups.get(hole)
    if (group) group.push(point)
    else groups.set(hole, [point])
  }
  return groups
}

function holeAnchor(positions: InspectionPosition[]): BalloonPoint | null {
  const first = positions[0]
  if (!first?.center) return null
  if (positions.length === 1) return first.center
  const center = JSON.stringify(centerOf(first))
  return positions.every(point => JSON.stringify(centerOf(point)) === center) ? first.center : null
}

function history(source: BalloonSource, mode: BalloonMode, previous: BalloonPlan | undefined, issues: string[]) {
  if (!previous?.rows.length) return []
  if (previous.mode !== mode || (previous.jobId !== source.sheet.versionId && previous.jobId !== source.parentId)) {
    issues.push('气泡草稿的图版或标泡模式不匹配，请核对当前版和直接父版。')
    return []
  }
  const { rows } = previous
  if (new Set(rows.map(row => row.key)).size !== rows.length ||
      new Set(rows.map(row => row.number)).size !== rows.length) {
    issues.push('气泡草稿存在重复关联或重号，请人工确认原编号。')
    return []
  }
  return rows
}

function numberAllocator(rows: BalloonLine[]) {
  const reserved = new Set(rows.map(row => row.number))
  let last = Math.max(0, ...reserved)
  return () => {
    do {
      last = last === 999999 ? 1 : last + 1
    } while (reserved.has(last))
    reserved.add(last)
    return last
  }
}

function changeOf(line: BalloonLine | undefined, current: string, hasHistory: boolean, legacy?: string) {
  if (!line) return hasHistory ? 'new' : 'initial'
  return line.retired || (line.signature !== current && line.signature !== legacy) ? 'recheck' : 'same'
}

/**
 * 合并重复视图，按稳定特性及孔实例继承编号。恢复停用项时原号复验。
 * @param source 当前版检验清单、直接父版及模型空间锚点。
 * @param mode 按组或按法兰孔实例展开。
 * @param previous 调用方按同工序选出的当前版或直接父版草稿，省略时从 1 开始编号。
 * @param itemIds 按图纸顺序列出选中特性，包含其全部测点。省略时覆盖全图，与历史范围无关。
 * @param initialOrder 仅首次编号可指定全部活动特性的勾选顺序，省略时按图纸顺序。特性内部始终按图纸顺序展开。
 * @returns 有效候选、停用行及编号关联问题。缺锚点或缺测点由排布逐行提示，仍可保存草稿。
 */
export function balloonCandidates(
  source: BalloonSource, mode: BalloonMode, previous?: BalloonPlan, itemIds?: readonly string[],
  initialOrder?: readonly string[],
): Candidates {
  const issues: string[] = []
  const characteristics = scopeCharacteristics(source.sheet, itemIds, issues)
  if (!characteristics) return { candidates: [], retired: [], issues }
  if (initialOrder !== undefined && previous?.rows.length) {
    return { candidates: [], retired: [], issues: ['已有历史编号，无法指定首次编号顺序。'] }
  }
  const items = orderedItems(uniqueItems(characteristics, issues, source), initialOrder)
  if (!items) {
    issues.push('首次编号顺序须包含检验范围内的全部特性，每个特性恰好一次。')
    return { candidates: [], retired: [], issues }
  }
  const rows = history(source, mode, previous, issues)
  const unmatched = new Map(rows.map(row => [row.key, row]))
  const nextNumber = numberAllocator(rows)
  const candidates: BalloonCandidate[] = []
  const split = mode === 'hole' && source.sheet.part === 'flange'
  for (const item of items) {
    const groups = groupsOf(item, split)
    const datums = item.dimensionId === 'position-dimension' ? datumGeometry(source) : undefined
    if (groups.size > 1 && groups.has(null)) issues.push(item.name + '有测点缺少孔实例，请确认孔组关联。')
    for (const [holeId, positions] of groups) {
      const key = JSON.stringify([item.id, holeId])
      const prior = unmatched.get(key)
      unmatched.delete(key)
      const number = prior?.number ?? nextNumber()
      const current = signature(item, positions, holeId !== null, datums)
      const legacy = previous?.jobId === source.parentId ? source.legacyThreadSignatures?.[item.id] : undefined
      const change = changeOf(prior, current, rows.length > 0, legacy)
      const anchor = holeId === null ? dimensionAnchor(source, item) : holeAnchor(positions)
      if (key.length > 1024) issues.push('气泡 ' + String(number) + ' 的关联标识超过 1024 个字符。')
      candidates.push({ key, number, signature: current, item, positions, anchor, change, holeId: holeId ?? undefined })
    }
  }
  const retired = Array.from(unmatched.values(), row => ({ ...row, retired: true }))
  if (candidates.length + retired.length > 2048) issues.push('本工序气泡含停用项超过 2048 条，请核对检验范围。')
  candidates.sort((a, b) => a.number - b.number)
  retired.sort((a, b) => a.number - b.number)
  return { candidates, retired, issues }
}
