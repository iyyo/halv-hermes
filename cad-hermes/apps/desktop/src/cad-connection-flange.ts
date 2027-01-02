import { z } from 'zod'
import { flangeCandidate, type PrecisionReview } from './cad-precision-contract.ts'
import { flangeRecipe } from './cad-flange-manifest.ts'
import { sourceRecipe } from './cad-precision-groups.ts'
import { blockedPage, connectionPdfPage } from './cad-precision-pair.ts'

type Geometry = NonNullable<PrecisionReview['connectionGeometry']>
type Evidence = Pick<PrecisionReview, 'connectionGeometry' | 'titleEvidence' | 'tableEvidence' | 'tableAmbiguous'>
type Selection = Parameters<typeof sourceRecipe>[1][number] & { connection: z.infer<typeof connectionBore> }
const tolerance = 1e-6

export const connectionBore = z.strictObject({
  d2Role: z.enum(['bore', 'other']),
  boreDiameter: z.number().positive().max(1e6),
})

function sameHandles(actual: string[], expected: string[]) {
  const wanted = new Set(expected.map(value => value.toUpperCase()))
  return actual.length === expected.length && actual.every(handle => wanted.delete(handle.toUpperCase()))
}

/** Verify that every drawing measurement names the exact geometry to be copied. */
function verifiedDimensions(geometry: Geometry) {
  const { outer, bore, pitch, holes, holeCount, holeDiameter, entityHandles } = geometry.connectionEnd
  const handles = holes.map(hole => hole.handle)
  if ((pitch.source === 'geometry') !== Boolean(pitch.handle)) return false
  const entities = [outer.handle, bore.handle, ...handles]
  if (pitch.handle) entities.push(pitch.handle)
  if (!sameHandles(entityHandles, entities)) return false
  const expected = {
    D: { value: outer.diameter, handles: [outer.handle] },
    D1: { value: pitch.diameter, handles: pitch.handle ? [pitch.handle] : handles },
    D2: { value: bore.diameter, handles: [bore.handle] },
    holeCount: { value: holeCount, handles },
    holeDiameter: { value: holeDiameter, handles },
  }
  const { dimensions, tableChecks } = geometry
  const count = Object.keys(expected).length
  if (dimensions.length !== count || new Set(dimensions.map(item => item.name)).size !== count) return false
  for (const item of dimensions) {
    const source = expected[item.name]
    if (item.value !== source.value || !sameHandles(item.handles, source.handles)) return false
  }
  if (!tableChecks.length) return true
  return tableChecks.length === count && new Set(tableChecks.map(item => item.name)).size === count &&
    tableChecks.every(item => item.status === '一致' && item.geometryValue === expected[item.name].value &&
      item.absoluteError <= tolerance && Math.abs(item.tableValue - item.geometryValue) <= tolerance &&
      sameHandles(item.handles, expected[item.name].handles))
}

function connectionCandidate(geometry: Geometry) {
  const { outer, bore, pitch, center, holes, holeCount, holeDiameter } = geometry.connectionEnd
  if (holeCount !== holes.length || !verifiedDimensions(geometry)) return
  for (const hole of holes) {
    const angle = hole.angleDegrees * Math.PI / 180
    const x = center[0] + pitch.diameter / 2 * Math.cos(angle)
    const y = center[1] + pitch.diameter / 2 * Math.sin(angle)
    if (Math.abs(hole.radius * 2 - holeDiameter) > tolerance ||
      Math.hypot(hole.center[0] - x, hole.center[1] - y) > tolerance) return
  }
  // D2 bounds the inner circle. Its engineering role is chosen separately at confirmation.
  const candidate = flangeCandidate.safeParse({
    insertPath: [], outerHandle: outer.handle, outerDiameter: outer.diameter,
    boreHandle: bore.handle, boreDiameter: bore.diameter, pitchDiameter: pitch.diameter, holeDiameter,
    holes: holes.map(({ handle, angleDegrees }) => ({ handle, angleDegrees })),
  })
  if (!candidate.success) return
  const layout = flangeRecipe.safeParse({
    units: 'mm', outerDiameter: outer.diameter, boreDiameter: bore.diameter, pitchDiameter: pitch.diameter,
    holeCount, holeDiameter, startAngleDegrees: holes[0]?.angleDegrees, direction: 'clockwise',
  })
  return layout.success ? candidate.data : undefined
}

/** A standalone first drawing uses only CAD geometry. Any supplied table must agree. */
export function canDraftConnection(review: Evidence) {
  const { connectionGeometry: geometry, tableEvidence: table, titleEvidence: titles } = review
  if (!geometry || review.tableAmbiguous || blockedPage(titles, connectionPdfPage(review))) return false
  // Without a located view or table, no single sheet can rule out a conflicting attachment.
  if (!geometry.pageAnchor && !table && titles?.pdf.some(label => blockedPage(titles, label.page))) return false
  if (table) {
    if (blockedPage(titles, table.page) || !geometry.tableChecks.length) return false
    for (const { name, tableValue } of geometry.tableChecks) {
      const value = name === 'holeCount' ? table.holePattern.count
        : name === 'holeDiameter' ? table.holePattern.diameter : table.fields.find(item => item.name === name)?.value
      if (value !== tableValue) return false
    }
  }
  return !!connectionCandidate(geometry)
}

/** Generate the same through-hole layout for preview and main-process delivery. */
export function connectionRecipe(geometry: Geometry, selection: Selection) {
  const candidate = connectionCandidate(geometry)
  if (!candidate) throw new Error('连接端几何依据不完整，请重新读图。')
  const { d2Role, boreDiameter } = connectionBore.parse(selection.connection)
  if (d2Role === 'bore' ? boreDiameter !== candidate.boreDiameter : boreDiameter >= candidate.boreDiameter) {
    throw new Error('请核对 D2 含义和中心孔直径。')
  }
  return sourceRecipe({ ...candidate, boreDiameter }, [selection])
}
