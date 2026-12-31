import { buildCadRestoreParts, type CadRestorePartReviewState } from '../cad-restore-parts.ts'
import type { RestoreDraft } from './cad-restore-review-types.ts'
import type { PartReviewPart } from './cad-restore-part-review.tsx'

const categoryLabels = {
  'valve-body': ['Valve body', '阀体'], stem: ['Stem', '阀杆'], ball: ['Ball', '球体'], seat: ['Seat', '阀座'],
  bonnet: ['Bonnet', '阀盖'], bolt: ['Bolt', '螺栓'], nut: ['Nut', '螺母'], gasket: ['Gasket', '垫片'],
  actuator: ['Actuator', '执行机构'], unknown: ['Unknown part', '未知部件'],
} as const
const viewLabels = {
  front: ['Front', '主视'], end: ['End', '端视'], top: ['Top', '俯视'], side: ['Side', '侧视'],
  section: ['Section', '剖视'], detail: ['Detail', '详图'], assembly: ['Assembly', '总装'], unknown: ['Unknown', '待确认'],
} as const
const sectionLabels = { sectioned: ['Sectioned', '允许剖切'], unsectioned: ['Unsectioned', '不剖切'],
  'not-applicable': ['N/A', '不适用'], unknown: ['Unknown', '待确认'] } as const
const materialLabels = { material: ['Material', '材料区'], void: ['Cavity', '空腔'], unknown: ['Unknown', '待确认'] } as const

function label<T extends Record<string, readonly [string, string]>>(values: T, key: keyof T, zh: boolean) {
  const item = values[key]
  return item[zh ? 1 : 0]
}

export function buildPartReviewRows(draft: RestoreDraft, edits: Readonly<Record<string, CadRestorePartReviewState>>, zh: boolean) {
  return buildCadRestoreParts(draft.recognition).map((part): PartReviewPart => {
    const saved = edits[part.id] ?? draft.partReviews[part.id] ?? (part.needsConfirmation ? 'needs_review' : 'accepted')
    return {
      id: part.id, name: zh ? part.name : categoryLabels[part.category][0],
      category: label(categoryLabels, part.category, zh), view: label(viewLabels, part.view, zh),
      sectionStatus: label(sectionLabels, part.sectionState, zh),
      materialOrCavityStatus: label(materialLabels, part.materialState, zh),
      sourceCount: part.sourceEntityIds.length + part.sourceDimensionIds.length,
      confidence: part.confidence, status: saved === 'accepted' ? 'accepted' : 'pending',
    }
  })
}

export function partReviewPayload(rows: readonly PartReviewPart[]) {
  return Object.fromEntries(rows.map(row => [row.id, row.status === 'accepted' ? 'accepted' : 'needs_review'] as const))
}
