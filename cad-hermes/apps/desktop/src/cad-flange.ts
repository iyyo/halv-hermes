/** Millimeter flange recipe shown to the operator before generating operations. */
export interface FlangeRecipe {
  readonly units: 'mm'
  readonly outerDiameter: number
  readonly boreDiameter: number
  readonly holeCount: number
  readonly holeDiameter: number
  readonly pitchDiameter: number
  readonly startAngleDegrees: number
  readonly direction: 'clockwise' | 'counterclockwise'
}

/** Return the dimensions still required for confirmation. */
export function missingFlangeDimensions(recipe: Partial<FlangeRecipe>): readonly (keyof FlangeRecipe)[] {
  const fields = ['units', 'outerDiameter', 'boreDiameter', 'holeCount', 'holeDiameter', 'pitchDiameter', 'startAngleDegrees', 'direction'] as const
  return fields.filter(field => recipe[field] === undefined)
}

type Point = readonly [number, number]

/** Geometry shared by CAD operations and the receipt-driven preview. */
export type FlangeOperation =
  | Readonly<{ type: 'circle'; id: string; center: Point; radius: number }>
  | Readonly<{ type: 'dimension'; id: string; start: Point; end: Point; offset: number; axis: 'x' | 'y' }>

/** Ordered operations before binding to a CAD document. */
export interface FlangeBatch {
  readonly id: 'outline' | 'holes' | 'dimensions'
  readonly operations: readonly FlangeOperation[]
}

/** Validate an operator-confirmed recipe and generate its three ordered batches.
 * @param recipe Operator-confirmed dimensions and hole orientation.
 * @param maxHoles Maximum entity count allowed in the hole batch by the caller.
 * @returns Outline, hole and dimension operations in drawing order.
 */
export function flangeBatches(recipe: Partial<FlangeRecipe>, maxHoles: number): readonly FlangeBatch[] {
  const { outerDiameter, boreDiameter, holeCount, holeDiameter, pitchDiameter, startAngleDegrees, direction } = recipe
  if (outerDiameter === undefined || boreDiameter === undefined || holeCount === undefined || holeDiameter === undefined ||
      pitchDiameter === undefined || startAngleDegrees === undefined || direction === undefined) throw new Error('missing_dimensions')
  const sizes = [outerDiameter, boreDiameter, holeDiameter, pitchDiameter]
  if (recipe.units !== 'mm' || sizes.some(size => !Number.isFinite(size) || size <= 0)) {
    throw new Error('invalid_dimensions')
  }
  if (!Number.isSafeInteger(maxHoles) || !Number.isSafeInteger(holeCount) || holeCount < 1 || holeCount > maxHoles) {
    throw new Error('invalid_hole_count')
  }
  if (!Number.isFinite(startAngleDegrees) || (direction !== 'clockwise' && direction !== 'counterclockwise')) {
    throw new Error('invalid_hole_orientation')
  }
  const outer = outerDiameter / 2
  const bore = boreDiameter / 2
  const hole = holeDiameter / 2
  const pitch = pitchDiameter / 2
  if (!(bore > 0 && hole > 0 && pitch - hole > bore && pitch + hole < outer)) throw new Error('hole_outside_flange')
  if (holeCount > 1 && pitch * Math.sin(Math.PI / holeCount) <= hole) throw new Error('overlapping_holes')
  const offset = outer * 1.17
  if (!Number.isFinite(offset)) throw new Error('invalid_dimensions')
  const step = (direction === 'clockwise' ? -1 : 1) * 2 * Math.PI / holeCount
  const start = (startAngleDegrees % 360) * Math.PI / 180
  const holes = Array.from({ length: holeCount }, (_, i): Extract<FlangeOperation, { type: 'circle' }> => {
    const angle = start + i * step
    return { type: 'circle', id: `hole-${i + 1}`, center: [pitch * Math.cos(angle), pitch * Math.sin(angle)], radius: hole }
  })
  const [x, y] = [pitch * Math.cos(start), pitch * Math.sin(start)]
  return [
    { id: 'outline', operations: [
      { type: 'circle', id: 'outer', center: [0, 0], radius: outer },
      { type: 'circle', id: 'bore', center: [0, 0], radius: bore },
    ] },
    { id: 'holes', operations: holes },
    { id: 'dimensions', operations: [
      { type: 'dimension', id: 'outer-dimension', start: [-outer, 0], end: [outer, 0], offset, axis: 'x' },
      { type: 'dimension', id: 'bore-dimension', start: [0, -bore], end: [0, bore], offset: bore / 2, axis: 'y' },
      { type: 'dimension', id: 'pitch-dimension', start: [-pitch, 0], end: [pitch, 0], offset: -offset, axis: 'x' },
      { type: 'dimension', id: 'hole-dimension', start: [x - hole, y], end: [x + hole, y], offset: y + hole * 2, axis: 'x' },
    ] },
  ]
}
