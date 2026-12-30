import type {
  BalloonBox, BalloonCandidate, BalloonLine, BalloonMark, BalloonPoint, BalloonScene,
} from './cad-balloon-contract.ts'
import {
  boxDistanceSquared, conflict, contains, covers, hitsCircle, insideFrame,
  obstacleIssue, review, route, type Route,
} from './cad-balloon-collision.ts'
import { directions, exterior, gaps, surroundings } from './cad-balloon-search.ts'

/**
 * @param scene 按图幅取值的原始图面。
 * @param candidates 当前工序的活动气泡。同孔的孔径、沉孔和深度分别占位。
 * @returns 预览、拖动复核和 SVG 共用的模型空间半径。
 */
export function balloonRadius(scene: BalloonScene, candidates: BalloonCandidate[]) {
  if (!scene.flange) return scene.radius
  let count = 0
  for (const candidate of candidates) {
    if (candidate.holeId) count++
  }
  // 常规排布沿用原图字号，覆盖八孔各三项的既有草稿。
  if (count <= 24) return scene.radius
  // 密集图的逐孔气泡总面积以端视圆的 16% 为目标，最多按 48 孔各三项缩放。
  const ratio = 0.4 / Math.sqrt(Math.min(count, 144))
  return Math.min(scene.radius, scene.flange.radius * ratio)
}

function lineAnchor(scene: BalloonScene, candidate: BalloonCandidate) {
  if (candidate.holeId) return
  const id = candidate.item.dimensionId
  const text = scene.anchors[id]
  const line = scene.lineAnchors?.[id]
  if (!line || !text || text[0] !== candidate.anchor?.[0] || text[1] !== candidate.anchor[1]) return
  if (Math.hypot(line[0] - text[0], line[1] - text[1]) <= scene.radius) return line
}

// 先向图外侧展开，同一孔上的几条引线优先分开，再补试相邻角度。
const rings = [2.5, 3.5, 5, 1.6, 7, 8, 10, 12, 15]
const dimensionRings = [3.5, 2.5, 5, 7, 8, 10, 12, 15, 1.6]
const sharedRings = [4, 5, 3.5, 7, 2.5, 8, 10, 12, 15, 1.6]

function crowded({ start, center }: Route, siblings: Route[], radius: number) {
  const dx = center[0] - start[0]
  const dy = center[1] - start[1]
  for (const other of siblings) {
    if (covers(center, other.center, 4 * radius)) return true
    // 同孔优先分开至少 75°，避免长短两条引线挤在同一侧。
    const u = other.center[0] - start[0]
    const v = other.center[1] - start[1]
    if (dx * u + dy * v > Math.cos(75 * Math.PI / 180) * Math.hypot(dx, dy) * Math.hypot(u, v)) return true
  }
  return false
}

// 只对已满足硬约束的候选排序。引线可以穿过模型，手动锁定时不检查模型。
function preference(path: Route, outlines: BalloonBox[], siblings: Route[], radius: number) {
  let clearance = Infinity
  for (const box of outlines) {
    clearance = Math.min(clearance, boxDistanceSquared(path.center, box))
    if (clearance <= radius ** 2) return 0
  }
  if (crowded(path, siblings, radius)) return 1
  if (clearance <= (radius * 1.45) ** 2) return 2
  return 3
}

function locate(mark: BalloonMark, start: BalloonPoint, scene: BalloonScene,
  obstacles: BalloonBox[], placed: Route[], shared: boolean, hole: boolean, line?: BalloonPoint) {
  const { box, radius } = scene
  const [x, y] = start
  const { maxLeader, spacing, nearby, neighbors, outlines } = surroundings(start, scene, obstacles, placed)
  const siblings = neighbors.filter(path => path.start[0] === x && path.start[1] === y)
  const singleRings = line ? dimensionRings : rings
  const distances = shared || siblings.length ? sharedRings : singleRings
  // 密集图逐行限制试排开销，已锁定或已保存的位置仍逐对复核。
  let attempts = Math.max(1, Math.floor(32768 / (1 + nearby.length + neighbors.length)))
  let comparisons = Math.max(1, Math.floor(65536 / (1 + outlines.length + siblings.length)))
  let best: Route | null = null
  let bestScore = -1
  if (hole && scene.flange) {
    let exteriorAttempts = Math.min(attempts, comparisons)
    const anchors = nearby.filter(zone => zone.left === zone.right && zone.bottom === zone.top && !contains(zone, start))
    for (const center of exterior(start, scene.flange, radius)) {
      if (!insideFrame(center, scene) || Math.hypot(center[0] - x, center[1] - y) > maxLeader) continue
      if (exteriorAttempts-- <= 0) break
      const path = route(mark, start, center, radius)
      if (obstacleIssue(path, nearby, radius)) continue
      if (neighbors.some(other => conflict(path, other, radius) || covers(center, other.center, spacing))) continue
      if (outlines.some(zone => boxDistanceSquared(center, zone) <= radius ** 2)) continue
      if (anchors.some(zone => hitsCircle(path, [zone.left, zone.bottom], radius))) continue
      if (!crowded(path, siblings, radius)) return path
      best ??= path
    }
    if (best) return best
  }
  // 外圈被尺寸挡住时先试向心方向，避开相邻孔留给沉孔直径和深度的空间。
  const firstAngle = hole && scene.flange
    ? Math.atan2(scene.flange.center[1] - y, scene.flange.center[0] - x)
    : Math.atan2(2 * y - box.bottom - box.top, 2 * x - box.left - box.right)
  const vectors = directions(firstAngle, hole)
  for (const distance of distances) {
    for (const [dx, dy] of vectors) {
      if (attempts-- <= 0) return best
      const center: BalloonPoint = [x + dx * distance * radius, y + dy * distance * radius]
      if (!insideFrame(center, scene)) continue
      const path = route(mark, start, center, radius, line)
      if (line && path.start === line && covers(center, line, radius)) continue
      if (obstacleIssue(path, nearby, radius)) continue
      if (neighbors.some(other => conflict(path, other, radius))) continue
      const spaced = !hole || neighbors.every(other => !covers(center, other.center, spacing))
      const quality = preference(path, outlines, siblings, radius)
      const score = quality + (spaced && quality > 0 ? 1 : 0)
      if (score > bestScore) {
        // 保留第一处合规短引线。后续尺寸可能只有一条出口，被较长的优选引线截断。
        if (!hole && best && best.start === path.start) path.compact = best.compact ?? best
        best = path
        bestScore = score
      }
      if (score === 4 || --comparisons <= 0) return best
    }
  }
  return best
}

function onOutline(center: BalloonPoint, scene: BalloonScene) {
  return scene.outlines?.some(zone => boxDistanceSquared(center, zone) <= scene.radius ** 2)
}

type SearchBudget = { moves: number; checks: number }
type Alternatives = { blocked: Map<Route, Route>; fallback: Map<Route, Route> }

function findGap(mark: BalloonMark, start: BalloonPoint, scene: BalloonScene, obstacles: BalloonBox[],
  placed: Route[], best: Route | null, budget: SearchBudget, alternatives?: Alternatives) {
  const { flange, radius } = scene
  if (!flange || budget.checks <= 0 || (best && !onOutline(best.center, scene))) return best
  const angle = Math.atan2(flange.center[1] - start[1], flange.center[0] - start[0])
  const { nearby, neighbors, outlines } = surroundings(start, scene, obstacles, placed)
  for (const center of gaps(start, angle, radius)) {
    if (budget.checks <= 0 || (best && budget.checks <= 2_000_000)) break
    if (!insideFrame(center, scene)) continue
    const path = route(mark, start, center, radius)
    budget.checks -= 1 + nearby.length
    if (obstacleIssue(path, nearby, radius)) continue
    budget.checks -= neighbors.length
    const other = neighbors.find(row => conflict(path, row, radius))
    if (other) {
      if (!alternatives || !other.autoHole || !budget.moves || alternatives.blocked.has(other)) continue
      budget.checks -= neighbors.length
      if (neighbors.some(row => row !== other && conflict(path, row, radius))) continue
    }
    budget.checks -= outlines.length
    const covered = outlines.some(zone => boxDistanceSquared(center, zone) <= radius ** 2)
    if (!other) {
      if (!covered) return path
      best ??= path
    } else if (alternatives) {
      if (!covered) alternatives.blocked.set(other, path)
      else if (!best && !alternatives.fallback.has(other)) alternatives.fallback.set(other, path)
    }
  }
  return best
}

// 窄缝无解时，允许与本轮自动排入的一颗逐孔气泡同时换位。两条引线都通过才移动。
function fitHole(mark: BalloonMark, start: BalloonPoint, scene: BalloonScene, obstacles: BalloonBox[],
  placed: Route[], initial: Route | null, budget: SearchBudget) {
  if (initial && !onOutline(initial.center, scene)) return initial
  const alternatives: Alternatives = { blocked: new Map(), fallback: new Map() }
  const best = findGap(mark, start, scene, obstacles, placed, initial, budget, alternatives)
  if (best && !onOutline(best.center, scene)) return best
  const { blocked, fallback } = alternatives
  // 图面不足时先保证每个孔都有可用气泡，再把余量用于轮廓避让。
  const options = best ? blocked : [...blocked, ...fallback]
  for (const [other, path] of options) {
    if (!budget.moves || (best && budget.moves <= 8)) break
    budget.moves--
    const index = placed.indexOf(other)
    const trial = placed.with(index, path)
    const proposal = locate(other.mark, other.start, scene, obstacles, trial, true, true)
    const moved = findGap(other.mark, other.start, scene, obstacles, trial, proposal, budget)
    if (!moved || (best && onOutline(moved.center, scene))) continue
    moved.autoHole = true
    placed[index] = moved
    other.mark.center = moved.center
    return path
  }
  return best
}

function activeMark(candidate: BalloonCandidate, previous: BalloonLine | undefined, reflow: boolean): BalloonMark {
  const { key, number, signature } = candidate
  const locked = Boolean(previous?.locked && previous.center)
  const keep = locked || !reflow
  const center: BalloonPoint | null = keep && previous?.center ? [...previous.center] : null
  return { key, number, signature, center, locked, retired: false, issue: null }
}

function reserve(index: Map<string | number, BalloonMark>, id: string | number, mark: BalloonMark, issue: string) {
  const duplicate = index.get(id)
  if (duplicate) {
    duplicate.issue ??= issue
    mark.issue ??= issue
  }
  index.set(id, mark)
}

/**
 * 在模型空间布局检验草稿。拖动后复核所有已有位置，显式重排时仅释放未锁定气泡。
 * @param source 图框、原图半径及尺寸和文字保护区。
 * @param candidates 当前工序的活动特性与引线锚点。
 * @param existing 按关联键匹配的旧版、已保存或刚拖动的行。
 * @param reflow 是否重排未锁定项。
 * @returns 按候选顺序返回活动气泡，逐行标出待调整原因。
 */
export function layoutBalloons(
  source: BalloonScene, candidates: BalloonCandidate[], existing: BalloonLine[], reflow: boolean,
): BalloonMark[] {
  const scene = { ...source, radius: balloonRadius(source, candidates) }
  const previous = new Map(existing.map(row => [row.key, row]))
  const marks: BalloonMark[] = []
  const placed: Route[] = []
  const pending: {
    mark: BalloonMark
    start: BalloonPoint
    pointId: string
    ring: number
    bearing: number
    line: BalloonPoint | undefined
  }[] = []
  const ringsByItem = new Map<string, number>()
  const obstacles = [...scene.obstacles]
  const points = new Map<string, number>()
  const identifiers = new Map<string | number, BalloonMark>()
  for (const candidate of candidates) {
    const mark = activeMark(candidate, previous.get(candidate.key), reflow)
    marks.push(mark)
    const { anchor } = candidate
    reserve(identifiers, mark.number, mark, '气泡重号')
    reserve(identifiers, mark.key, mark, '气泡关联重复')
    if (!anchor) mark.issue ??= '缺少引线锚点'
    else if (!contains(scene.box, anchor)) mark.issue ??= '引线锚点超出图框'
    else if (!candidate.positions.length) mark.issue ??= '缺少关联测点'
    if (candidates.length > 2048) {
      mark.issue ??= '气泡超过 2048 项，请核对检验范围'
      continue
    }
    // 尺寸线投影沿用原图容差，改标泡模式或重开旧草稿时保持原引线落点。
    const line = lineAnchor(source, candidate)
    if (mark.center) {
      const path = route(mark, anchor ?? mark.center, mark.center, scene.radius, line)
      if (anchor && path.start !== anchor) mark.leader = path.start
      review(path, scene, placed)
      placed.push(path)
    } else if (anchor && !mark.issue) {
      const pointId = anchor.join(',')
      let ring = 0
      let bearing = 0
      if (scene.flange && candidate.holeId) {
        const id = candidate.item.id
        ring = ringsByItem.get(id) ?? ringsByItem.size + 1
        ringsByItem.set(id, ring)
        const [x, y] = scene.flange.center
        bearing = Math.atan2(anchor[1] - y, anchor[0] - x)
      }
      pending.push({ mark, start: anchor, pointId, ring, bearing, line })
      // 预留尚未绘制的落点，避免先排的气泡盖住另一个孔的引线起点。
      const count = points.get(pointId) ?? 0
      points.set(pointId, count + 1)
      if (count) continue
      obstacles.push({ left: anchor[0], right: anchor[0], bottom: anchor[1], top: anchor[1] })
    }
  }
  // 先排分度圆等受界线限制的尺寸。逐孔项按特性分圈，从端视图左侧的标注密集区顺时针试排。
  // 孔号按原图起始角和方向保留，改版后旧号和新号仍可按几何相邻顺序排布。
  if (ringsByItem.size) pending.sort((a, b) => a.ring - b.ring || b.bearing - a.bearing)
  const exhausted = new Map<string, typeof pending[number]>()
  // 全图共用换位和碰撞试算上限，极密图仍须及时返回待调整清单。
  const budget = { moves: 32, checks: 8_000_000 }
  let retries = 8
  let rechecks = 8
  for (const entry of pending) {
    const { mark, start, pointId, ring, line } = entry
    if (mark.issue) continue
    // 同坐标的逐孔项、普通尺寸和带尺寸线投影的项有不同的出口。
    const hole = ring > 0
    const slot = hole ? 'hole/' + pointId : pointId + '/' + (line?.join(',') ?? '')
    mark.issue = exhausted.get(slot)?.mark.issue ?? null
    if (mark.issue) continue
    const shared = (points.get(pointId) ?? 0) > 1
    const initial = locate(mark, start, scene, obstacles, placed, shared, hole, line)
    let path = hole ? fitHole(mark, start, scene, obstacles, placed, initial, budget) : initial
    if (!path && !hole && scene.flange) {
      // 只有本轮自动排入的尺寸有备选位置。先复核后来加入的气泡，试排成功才同时采纳。
      for (const [index, other] of placed.entries()) {
        if (retries <= 0) break
        const compact = other.compact
        if (!compact) continue
        retries--
        if (placed.some(row => row !== other && conflict(row, compact, scene.radius))) continue
        const trial = placed.with(index, compact)
        path = locate(mark, start, scene, obstacles, trial, shared, hole, line)
        if (!path) continue
        placed[index] = compact
        other.mark.center = compact.center
        break
      }
    }
    if (path) {
      // 补排可能移动先前的气泡，原先没有出口的同孔项需要重新试排。
      if (path !== initial && exhausted.size) {
        for (const failed of exhausted.values()) {
          if (!rechecks) break
          if (failed.mark.issue !== '未能自动排开，请手动调整') continue
          rechecks--
          failed.mark.issue = null
          pending.push(failed)
        }
        exhausted.clear()
      }
      path.autoHole = hole
      if (path.start !== start) mark.leader = path.start
      mark.center = path.center
      placed.push(path)
    } else {
      mark.issue = '未能自动排开，请手动调整'
      for (const other of placed) {
        if (!covers(other.center, start, scene.radius)) continue
        other.mark.issue ??= '气泡遮挡其他引线锚点'
        mark.issue = '引线锚点被其他气泡遮挡'
      }
      exhausted.set(slot, entry)
    }
  }
  return marks
}
