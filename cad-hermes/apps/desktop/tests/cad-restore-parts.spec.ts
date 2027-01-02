import { expect, it } from 'vitest'
import { buildCadRestoreParts, cadRestorePartsSchema } from '../src/cad-restore-parts.ts'
import type { CadRestoreRecognition } from '../src/cad-restore-recognition.ts'

const attachmentId = `sha256:${'d'.repeat(64)}`
const region = { pageId: 'page-1', bounds: [0, 0, 400, 300] as [number, number, number, number] }

function recognition(entities: CadRestoreRecognition['entities'], dimensions: CadRestoreRecognition['dimensions'] = []): CadRestoreRecognition {
  return {
    schemaVersion: 1,
    sourceFiles: [{ attachmentId, sha256: 'd'.repeat(64), name: 'valve.pdf', bytes: 100, format: 'pdf' }],
    pages: [{ id: 'page-1', sourceAttachmentId: attachmentId, pageNumber: 1, kind: 'vector-pdf',
      coordinateSpace: 'pdf-points', width: 400, height: 300 }],
    units: 'mm', entities, dimensions,
  }
}

function line(id: string, association?: CadRestoreRecognition['entities'][number]['featureAssociation']) {
  return { id, pageId: 'page-1', geometry: { type: 'line' as const, start: [20, 20] as [number, number], end: [80, 20] as [number, number] },
    sourceRegion: region, confidence: .9, ...(association ? { featureAssociation: association } : {}) }
}

it('binds explicit body evidence and keeps its dimension on the same part', () => {
  const result = buildCadRestoreParts(recognition([
    { ...line('body-edge', { view: 'section', featureGroup: 'valve-body-profile', category: 'material', evidenceType: 'geometry' }) },
    { id: 'body-hatch', pageId: 'page-1', geometry: { type: 'hatch', points: [[20, 20], [80, 20], [80, 80]] },
      sourceRegion: region, confidence: .88, featureAssociation: { view: 'section', featureGroup: 'valve-body-profile', category: 'material', evidenceType: 'geometry' } },
    { id: 'body-label', pageId: 'page-1', geometry: { type: 'text', insert: [30, 100], value: '阀体', height: 5, rotation: 0 },
      sourceRegion: region, confidence: .95, featureAssociation: { view: 'section', annotationTarget: 'body-edge', evidenceType: 'printed-dimension' } },
  ], [{ id: 'body-diameter', pageId: 'page-1', kind: 'diameter', value: 80, unit: 'mm', source: 'printed-dimension',
    sourceRegion: region, confidence: .86, featureAssociation: { view: 'section', annotationTarget: 'body-edge', evidenceType: 'printed-dimension' } }]))
  const body = result.find(part => part.category === 'valve-body')
  expect(body).toMatchObject({ name: '阀体', view: 'section', sectionState: 'sectioned', materialState: 'material', needsConfirmation: false })
  expect(body?.sourceEntityIds).toEqual(['body-edge', 'body-hatch', 'body-label'])
  expect(body?.sourceDimensionIds).toEqual(['body-diameter'])
  expect(body?.evidenceText).toContain('阀体')
  expect(cadRestorePartsSchema.parse(result)).toEqual(result)
})

it('does not promote generic drawing groups or unresolved fasteners to named parts', () => {
  const result = buildCadRestoreParts(recognition([
    line('drawing-body', { view: 'section', featureGroup: 'drawing-body', category: 'material', evidenceType: 'geometry' }),
    line('fastener-set', { view: 'section', featureGroup: 'fastener-set', category: 'fastener', evidenceType: 'geometry' }),
  ]))

  expect(result.every(part => part.category === 'unknown' && part.needsConfirmation)).toBe(true)
})

it('applies the shaft rule to a stem and refuses to guess bolt versus nut', () => {
  const result = buildCadRestoreParts(recognition([
    line('stem', { view: 'section', featureGroup: 'valve-shaft', category: 'shaft', evidenceType: 'geometry' }),
    line('fastener', { view: 'section', featureGroup: 'fastener-set', category: 'fastener', evidenceType: 'geometry' }),
  ]))
  const stem = result.find(part => part.category === 'stem')
  expect(stem).toMatchObject({ name: '阀杆', view: 'section', sectionState: 'unsectioned', materialState: 'material', needsConfirmation: false })
  const unknown = result.find(part => part.sourceEntityIds.includes('fastener'))
  expect(unknown).toMatchObject({ category: 'unknown', name: '未知部件', needsConfirmation: true })
})

it('recognizes supported component labels while keeping unresolved states pending', () => {
  const names: [string, string][] = [
    ['ball', '球体'], ['seat', '阀座'], ['bonnet', '阀盖'], ['bolt', '螺栓'], ['nut', '螺母'],
    ['gasket', '垫片'], ['actuator', '执行机构'],
  ]
  const labels = names.map(([id, value]) => ({ id, pageId: 'page-1', geometry: { type: 'text' as const, insert: [20, 20] as [number, number], value, height: 5, rotation: 0 },
    sourceRegion: region, confidence: .8 }))
  const result = buildCadRestoreParts(recognition(labels))
  expect(result.map(part => part.category)).toEqual(['ball', 'seat', 'bonnet', 'bolt', 'nut', 'gasket', 'actuator'])
  expect(result.every(part => part.needsConfirmation && part.sectionState === 'unknown' && part.materialState === 'unknown')).toBe(true)
})

it('retains unclassified PDF traces and unattached dimensions as confirmed-pending unknown parts', () => {
  const result = buildCadRestoreParts(recognition([
    { ...line('pdf-trace'), layer: 'PDF_SECTION_TRACE' },
  ], [{ id: 'free-dimension', pageId: 'page-1', kind: 'linear', value: 25, unit: 'mm', source: 'printed-dimension',
    sourceRegion: region, confidence: .7 }]))
  expect(result).toHaveLength(2)
  expect(result[0]).toMatchObject({ category: 'unknown', sourceEntityIds: ['pdf-trace'], sourceDimensionIds: [], needsConfirmation: true })
  expect(result[1]).toMatchObject({ category: 'unknown', sourceEntityIds: [], sourceDimensionIds: ['free-dimension'], needsConfirmation: true })
})

it('keeps void evidence unhatched and pending semantic confirmation', () => {
  const result = buildCadRestoreParts(recognition([
    line('cavity', { view: 'section', featureGroup: 'valve-cavity', category: 'void', evidenceType: 'geometry' }),
  ]))
  expect(result).toHaveLength(1)
  expect(result[0]).toMatchObject({ category: 'unknown', sectionState: 'not-applicable', materialState: 'void', needsConfirmation: true })
})
