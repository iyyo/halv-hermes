import { isDeepStrictEqual } from 'node:util'
import { matchesStemDrawing } from './cad-drawing-replay.ts'
import type { readFeatureSheet } from './cad-feature-sheet.ts'
import { parseLocalDrawing } from './cad-local-drawing.ts'
import { squareConflicts } from './cad-square-evidence.ts'
import { checkShaftFits } from './cad-stem-fit-evidence.ts'
import { stemInspection, stemManifest } from './cad-stem-manifest.ts'

/**
 * @param files Current revision and verified native measurements.
 * @param legacyGrades Whether the archived drawing repeats thread grades on the individual dimensions.
 * @throws When the stem's shaft fits, chamfers or datum evidence disagree with the saved design.
 */
export function checkStemInspection(files: Awaited<ReturnType<typeof readFeatureSheet>>, legacyGrades: boolean) {
  const { sheet } = files
  const hasDatums = sheet.stem?.recipe.datums || sheet.drawing.entities.some(row => row.id?.startsWith('stem-datum-'))
  const chamfers = sheet.stem?.recipe.segments.filter(row => row.chamfer).length ?? 0
  const hasChamfer = (id = '') => /^stem-detail-\d+-chamfer-/u.test(id)
  if (chamfers !== (files.readback?.dimensions.filter(row => hasChamfer(row.dimensionId)).length ?? 0) ||
      (!chamfers && sheet.drawing.entities.some(row => hasChamfer(row.id)))) {
    throw new Error('倒角尺寸回读、轮廓与当前轴段不匹配。')
  }
  if (hasDatums && !sheet.stem?.recipe.datums) throw new Error('当前阀杆图版存在已移除的基准。')
  if (!sheet.stem) return
  const { recipe, drawingId, squareRule: rule, parentId = null } = sheet.stem
  const design = stemInspection(recipe, drawingId, rule, legacyGrades)
  const conflicts = squareConflicts(files, design)
  if (conflicts.length) throw new Error(conflicts.map(item => item.title + '。' + item.detail).join('。'))
  if (!hasDatums && !chamfers) {
    checkShaftFits(sheet.inspection, design)
  } else {
    const expected = { ...design, versionId: sheet.versionId, parentId }
    const drawing = parseLocalDrawing(JSON.stringify(stemManifest(recipe, drawingId, rule)))
    if (!isDeepStrictEqual(sheet.inspection, JSON.parse(JSON.stringify(expected))) ||
        !matchesStemDrawing(parseLocalDrawing(JSON.stringify(files.drawing)), drawing)) {
      throw new Error(chamfers ? '阀杆倒角、轮廓或检验清单与当前图版不匹配。' : '阀杆基准、轮廓或检验清单与当前图版不匹配。')
    }
  }
}
