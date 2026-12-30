import { z } from 'zod'

const identifier = z.string().trim().min(1).max(128)
const layer = z.object({
  color: z.number().int().min(1).max(255).optional(),
  linetype: z.enum(['CONTINUOUS', 'CENTER', 'DASHED']).optional(),
  weight: z.number().int().min(0).max(211).optional(),
})
const requirement = z.object({
  id: identifier,
  statement: z.string().trim().min(1).max(4000),
  source: z.unknown().optional(),
  scope: z.string().trim().min(1).max(64),
  visual: z.boolean().optional(),
  entities: z.array(identifier).max(2000),
})

/** Legacy manifests can omit metadata. Explicit references must resolve within this drawing. */
export const drawingMetadata = {
  drawing_id: identifier.optional(),
  required_formats: z.array(z.enum(['dxf', 'dwg', 'pdf'])).optional(),
  layers: z.record(z.string().regex(/^[\p{L}\p{N}_ -]{1,64}$/u), layer).optional(),
  requirements: z.array(requirement).max(2000).optional(),
}

export function validateDrawingLinks(drawing: {
  entities: { id?: string | undefined }[]
  requirements?: z.infer<typeof requirement>[] | undefined
}) {
  const entities = new Set<string>()
  for (const { id } of drawing.entities) {
    if (id === undefined) continue
    if (!id.trim() || entities.has(id)) throw new Error('图元 ID 为空或重复：' + id)
    entities.add(id)
  }
  const requirements = new Set<string>()
  for (const item of drawing.requirements ?? []) {
    if (requirements.has(item.id)) throw new Error('需求 ID 重复：' + item.id)
    requirements.add(item.id)
    for (const id of item.entities) {
      if (!entities.has(id)) throw new Error('需求 ' + item.id + ' 引用了不存在的图元：' + id)
    }
  }
}
