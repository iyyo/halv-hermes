import { z } from 'zod'
import type { CadRestoreFeatureAssociation, CadRestoreRecognition } from './cad-restore-recognition.ts'

const sourceId = z.string().min(1).max(128)

export const cadRestorePartCategory = z.enum([
  'valve-body', 'stem', 'ball', 'seat', 'bonnet', 'bolt', 'nut', 'gasket', 'actuator', 'unknown',
])

export const cadRestorePartView = z.enum(['front', 'end', 'top', 'side', 'section', 'detail', 'assembly', 'unknown'])
export const cadRestorePartSectionState = z.enum(['sectioned', 'unsectioned', 'not-applicable', 'unknown'])
export const cadRestorePartMaterialState = z.enum(['material', 'void', 'unknown'])
export const cadRestorePartReviewState = z.enum(['needs_review', 'accepted'])

export const cadRestorePartSchema = z.strictObject({
  id: sourceId,
  name: z.string().min(1).max(64),
  category: cadRestorePartCategory,
  view: cadRestorePartView,
  sectionState: cadRestorePartSectionState,
  materialState: cadRestorePartMaterialState,
  sourceEntityIds: z.array(sourceId),
  sourceDimensionIds: z.array(sourceId),
  confidence: z.number().min(0).max(1),
  needsConfirmation: z.boolean(),
  evidenceText: z.string().min(1).max(2000),
})

export const cadRestorePartsSchema = z.array(cadRestorePartSchema)

export type CadRestorePartCategory = z.infer<typeof cadRestorePartCategory>
export type CadRestorePartView = z.infer<typeof cadRestorePartView>
export type CadRestorePartSectionState = z.infer<typeof cadRestorePartSectionState>
export type CadRestorePartMaterialState = z.infer<typeof cadRestorePartMaterialState>
export type CadRestorePartReviewState = z.infer<typeof cadRestorePartReviewState>
export type CadRestorePart = z.infer<typeof cadRestorePartSchema>

type Entity = CadRestoreRecognition['entities'][number]
type Dimension = CadRestoreRecognition['dimensions'][number]
type SemanticCategory = Exclude<CadRestorePartCategory, 'unknown'>
type CategoryHint = SemanticCategory | 'conflict'

type PartGroup = {
  key: string
  category: CadRestorePartCategory
  entities: Entity[]
  dimensions: Dimension[]
}

const categoryNames: Record<CadRestorePartCategory, string> = {
  'valve-body': '阀体', stem: '阀杆', ball: '球体', seat: '阀座', bonnet: '阀盖',
  bolt: '螺栓', nut: '螺母', gasket: '垫片', actuator: '执行机构', unknown: '未知部件',
}

const semanticTokens: Readonly<Record<SemanticCategory, readonly string[]>> = {
  'valve-body': ['阀体', '阀本体', 'valvebody', 'valve body'],
  stem: ['阀杆', '阀轴', 'valvestem', 'valve stem', 'stem'],
  ball: ['球体', '球芯', '阀球', 'ball', 'ball core', 'ballcore'],
  seat: ['阀座', '座圈', 'valveseat', 'valve seat', 'seat'],
  bonnet: ['阀盖', 'valvebonnet', 'valve bonnet', 'bonnet', 'valvecover', 'valve cover'],
  bolt: ['螺栓', 'bolt'],
  nut: ['螺母', 'nut'],
  gasket: ['垫片', '密封垫', 'gasket'],
  actuator: ['执行机构', '执行器', 'actuator', '气动装置', '电动装置', 'gearbox'],
}

const nonSectionableCategories = new Set<SemanticCategory>(['stem', 'bolt', 'nut', 'gasket'])

function normalize(value: string): string {
  return value.toLocaleLowerCase().replace(/[\s_.:/\\-]+/gu, '')
}

function matchedCategories(value: string | undefined): SemanticCategory[] {
  if (!value) return []
  const normalized = normalize(value)
  return (Object.entries(semanticTokens) as [SemanticCategory, readonly string[]][])
    .filter(([, tokens]) => tokens.some(token => normalized.includes(normalize(token))))
    .map(([category]) => category)
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)]
}

function associationCategory(association: CadRestoreFeatureAssociation | undefined): SemanticCategory | undefined {
  return association?.category === 'shaft' ? 'stem' : undefined
}

function directEntityHint(entity: Entity): CategoryHint | undefined {
  const text = entity.geometry.type === 'text' ? entity.geometry.value : undefined
  const categories = unique([
    ...matchedCategories(text),
    ...matchedCategories(entity.featureAssociation?.featureGroup),
    ...matchedCategories(entity.layer),
    associationCategory(entity.featureAssociation),
  ].filter((category): category is SemanticCategory => category !== undefined))
  if (categories.length === 1) return categories[0]
  if (categories.length > 1) return 'conflict'
  return undefined
}

function addHint(hints: Map<string, CategoryHint>, id: string, category: SemanticCategory): void {
  const previous = hints.get(id)
  hints.set(id, previous === undefined || previous === category ? category : 'conflict')
}

function categoryForEntity(entity: Entity, direct: Map<string, CategoryHint>, target: Map<string, CategoryHint>) {
  const own = direct.get(entity.id)
  if (own === 'conflict') return undefined
  const propagated = target.get(entity.id)
  if (propagated === 'conflict' || own && propagated && own !== propagated) return undefined
  return own ?? propagated
}

function dimensionCategory(
  dimension: Dimension,
  entityCategories: ReadonlyMap<string, SemanticCategory | undefined>,
): SemanticCategory | undefined {
  const direct = unique([
    ...matchedCategories(dimension.featureAssociation?.featureGroup),
    associationCategory(dimension.featureAssociation),
  ].filter((category): category is SemanticCategory => category !== undefined))
  const related = dimension.featureAssociation?.annotationTarget
    ? entityCategories.get(dimension.featureAssociation.annotationTarget)
    : undefined
  const projection = dimension.featureAssociation?.projectionSource
    ? entityCategories.get(dimension.featureAssociation.projectionSource)
    : undefined
  const categories = unique([...direct, related, projection].filter((category): category is SemanticCategory => category !== undefined))
  return categories.length === 1 ? categories[0] : undefined
}

function itemView(association: CadRestoreFeatureAssociation | undefined): CadRestorePartView {
  return association?.view ?? 'unknown'
}

function consensus<T extends string>(values: readonly T[], unknownValue: T): T {
  const known = values.filter(value => value !== unknownValue)
  if (!known.length || new Set(known).size !== 1) return unknownValue
  return known[0] ?? unknownValue
}

function sectionState(group: PartGroup, view: CadRestorePartView): CadRestorePartSectionState {
  const nonSectionable = group.category !== 'unknown' && nonSectionableCategories.has(group.category)
  const states = group.entities.flatMap((entity): CadRestorePartSectionState[] => {
    if (entity.featureAssociation?.category === 'void') return ['not-applicable']
    if (entity.geometry.type === 'hatch' || entity.featureAssociation?.category === 'material' && entity.featureAssociation.view === 'section') {
      return ['sectioned']
    }
    if (nonSectionable && entity.featureAssociation?.view === 'section') return ['unsectioned']
    return []
  })
  if (new Set(states).size > 1) return 'unknown'
  return states[0] ?? (view === 'unknown' ? 'unknown' : view === 'section' ? 'unknown' : 'not-applicable')
}

function materialState(group: PartGroup): CadRestorePartMaterialState {
  const states = group.entities.flatMap((entity): CadRestorePartMaterialState[] => {
    if (entity.featureAssociation?.category === 'void') return ['void']
    const category = entity.featureAssociation?.category
    if (entity.geometry.type === 'hatch' || category === 'material' || category === 'shaft' || category === 'fastener' || category === 'adjacent-part') {
      return ['material']
    }
    return []
  })
  if (new Set(states).size > 1) return 'unknown'
  return states[0] ?? 'unknown'
}

function evidenceText(group: PartGroup): string {
  const evidence = [
    ...group.entities.map((entity) => {
      const values = [`实体 ${entity.id}`]
      if (entity.geometry.type === 'text') values.push(`文本“${entity.geometry.value}”`)
      if (entity.layer) values.push(`图层 ${entity.layer}`)
      if (entity.featureAssociation?.featureGroup) values.push(`分组 ${entity.featureAssociation.featureGroup}`)
      if (entity.featureAssociation?.category) values.push(`关联类别 ${entity.featureAssociation.category}`)
      if (entity.featureAssociation?.ambiguity) values.push(`歧义 ${entity.featureAssociation.ambiguity}`)
      return values.join('，')
    }),
    ...group.dimensions.map((dimension) => {
      const values = [`尺寸 ${dimension.id}`, `${dimension.kind}=${dimension.value}${dimension.unit}`]
      if (dimension.featureAssociation?.annotationTarget) values.push(`目标 ${dimension.featureAssociation.annotationTarget}`)
      if (dimension.featureAssociation?.featureGroup) values.push(`分组 ${dimension.featureAssociation.featureGroup}`)
      if (dimension.featureAssociation?.ambiguity) values.push(`歧义 ${dimension.featureAssociation.ambiguity}`)
      return values.join('，')
    }),
  ]
  const text = unique(evidence).join('；')
  return text.length <= 2000 ? text : `${text.slice(0, 1997)}...`
}

function groupKey(category: CadRestorePartCategory, kind: 'entity' | 'dimension', id: string,
  association: CadRestoreFeatureAssociation | undefined, relatedKey?: string): string {
  if (category !== 'unknown') return `category:${category}`
  if (relatedKey) return relatedKey
  if (association?.featureGroup) return `unknown-group:${association.featureGroup}`
  return `unknown-${kind}:${id}`
}

function groupId(key: string, used: Set<string>): string {
  const base = `part-${key.replace(/[^\p{L}\p{N}-]+/gu, '-').replace(/^-+|-+$/gu, '')}`.slice(0, 120)
  let id = base || 'part-unknown'
  let index = 2
  while (used.has(id)) id = `${base}-${index++}`.slice(0, 128)
  used.add(id)
  return id
}

function buildPart(group: PartGroup, id: string): CadRestorePart {
  const views = [...group.entities, ...group.dimensions].map(item => itemView(item.featureAssociation))
  const view = consensus(views, 'unknown')
  const section = sectionState(group, view)
  const material = materialState(group)
  const sourceItems = [...group.entities, ...group.dimensions]
  const confidence = Math.min(...sourceItems.map(item => item.confidence))
  const pendingSource = sourceItems.some(item => item.featureAssociation?.needsConfirmation === true)
  const needsConfirmation = group.category === 'unknown' || pendingSource || view === 'unknown' || section === 'unknown' || material === 'unknown'
  return {
    id,
    name: categoryNames[group.category],
    category: group.category,
    view,
    sectionState: section,
    materialState: material,
    sourceEntityIds: group.entities.map(entity => entity.id),
    sourceDimensionIds: group.dimensions.map(dimension => dimension.id),
    confidence,
    needsConfirmation,
    evidenceText: evidenceText(group),
  }
}

/**
 * Build conservative initial part bindings from recognized entities and dimensions.
 * @param recognition Parsed CAD recognition output.
 * @returns Deterministic part groups that retain every source entity and dimension.
 */
export function buildCadRestoreParts(recognition: CadRestoreRecognition): CadRestorePart[] {
  const direct = new Map<string, CategoryHint>()
  for (const entity of recognition.entities) {
    const hint = directEntityHint(entity)
    if (hint) direct.set(entity.id, hint)
  }
  const target = new Map<string, CategoryHint>()
  for (const entity of recognition.entities) {
    const hint = direct.get(entity.id)
    if (hint && hint !== 'conflict' && entity.featureAssociation?.annotationTarget) {
      addHint(target, entity.featureAssociation.annotationTarget, hint)
    }
  }

  const entityCategories = new Map<string, SemanticCategory | undefined>()
  for (const entity of recognition.entities) entityCategories.set(entity.id, categoryForEntity(entity, direct, target))

  const groups = new Map<string, PartGroup>()
  const entityKeys = new Map<string, string>()
  const ensureGroup = (key: string, category: CadRestorePartCategory): PartGroup => {
    const existing = groups.get(key)
    if (existing) return existing
    const created: PartGroup = { key, category, entities: [], dimensions: [] }
    groups.set(key, created)
    return created
  }
  for (const entity of recognition.entities) {
    const category = entityCategories.get(entity.id) ?? 'unknown'
    const key = groupKey(category, 'entity', entity.id, entity.featureAssociation)
    entityKeys.set(entity.id, key)
    ensureGroup(key, category).entities.push(entity)
  }
  for (const dimension of recognition.dimensions) {
    const category = dimensionCategory(dimension, entityCategories) ?? 'unknown'
    let relatedKey: string | undefined
    if (dimension.featureAssociation?.annotationTarget) {
      relatedKey = entityKeys.get(dimension.featureAssociation.annotationTarget)
    } else if (dimension.featureAssociation?.projectionSource) {
      relatedKey = entityKeys.get(dimension.featureAssociation.projectionSource)
    }
    const key = groupKey(category, 'dimension', dimension.id, dimension.featureAssociation, relatedKey)
    ensureGroup(key, category).dimensions.push(dimension)
  }

  const usedIds = new Set<string>()
  return [...groups.values()].map(group => buildPart(group, groupId(group.key, usedIds)))
}
