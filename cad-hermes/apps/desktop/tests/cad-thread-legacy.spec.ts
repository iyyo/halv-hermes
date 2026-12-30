import { expect, it } from 'vitest'
import { balloonCandidates, legacyThreadSignatures } from '../src/cad-balloon-candidates.ts'
import { balloonPlan, balloonSource } from '../src/cad-balloon-contract.ts'
import { balloonScene } from '../src/cad-balloon-scene.ts'
import { validatedInspectionDrawing } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { stemInspection, stemManifest, stemRecipe } from '../src/cad-stem-manifest.ts'

const drawingId = 'd5870e47-5af4-46c7-b35d-b07390e47844'
const revision = 'df6ed927-7aaf-4362-9bf3-1594d956403d'

function files(legacy: boolean) {
  const versionId = legacy ? drawingId : revision
  const parentId = legacy ? undefined : drawingId
  const recipe = stemRecipe.parse({
    units: 'mm', datums: { design: 'left' },
    segments: [
      { length: 50, diameter: 30 },
      { length: 40, diameter: 24, thread: {
        kind: 'internal', diameter: 8, pitch: 1.25, hand: 'right', grade: legacy ? '6H' : '5H',
        length: legacy ? 12 : 14, drillDiameter: 6.8, drillDepth: 16, tipDepth: 1.8,
      } },
    ],
  })
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(recipe, drawingId)))
  const data = stemInspection(recipe, drawingId, undefined, legacy)
  const inspection: unknown = JSON.parse(JSON.stringify({ ...data, versionId, parentId: parentId ?? null }))
  const stem = { recipe, drawingId, ...(parentId && { parentId }) }
  const sheet = { versionId, stem, inspection, drawing: { ...drawing, drawing_id: drawingId } }
  return { drawing, sheet, bytes: Buffer.alloc(0), readback: undefined }
}

it('带基准的历史螺纹清单沿用原气泡签名，改版只复验有效深和规格', () => {
  const old = validatedInspectionDrawing(files(true))
  const next = validatedInspectionDrawing(files(false))
  const source = { ...old, scene: balloonScene(old.drawing, old.sheet) }
  const rows = balloonCandidates(source, 'group').candidates.map(({ key, number, signature }) =>
    ({ key, number, signature, center: null, locked: false, retired: false }))
  const previous = balloonPlan.parse({ jobId: drawingId, operation: '精加工', mode: 'group', revision: 1, rows })
  expect(balloonCandidates(source, 'group', previous).candidates.every(row => row.change === 'same')).toBe(true)
  const current = balloonSource.parse({
    sheet: next.sheet, parentId: drawingId, scene: balloonScene(next.drawing, next.sheet),
    legacyThreadSignatures: legacyThreadSignatures(next.sheet, old.sheet),
  })
  const result = balloonCandidates(current, 'group', previous)
  expect(result.issues).toEqual([])
  expect(result.candidates.map(row => row.number)).toEqual(rows.map(row => row.number))
  expect(result.candidates.filter(row => row.change === 'recheck').map(row => row.item.name)).toEqual(['有效螺纹深度', '螺距'])
  const drill = result.candidates.find(row => row.item.name === '底孔直径')
  if (!drill) throw new Error('缺少底孔尺寸')
  const line = previous.rows.find(row => row.key === drill.key)
  if (!line) throw new Error('缺少原气泡')
  line.signature = 'tampered'
  expect(balloonCandidates(current, 'group', previous).candidates.find(row => row.key === drill.key)?.change).toBe('recheck')
})

it('新旧格式不能混用以绕过基准图版的整份清单校验', () => {
  const input = files(true)
  const data = input.sheet.inspection as { characteristics: { name: string; designation: string | null }[] }
  const drill = data.characteristics.find(row => row.name === '底孔直径')
  if (!drill) throw new Error('缺少底孔尺寸')
  drill.designation = null
  expect(() => validatedInspectionDrawing(input)).toThrow('基准')
})
