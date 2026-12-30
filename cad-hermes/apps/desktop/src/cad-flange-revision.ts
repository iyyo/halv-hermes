import { z } from 'zod'
import { flangeHoleFields } from './cad-part-version.ts'
import { stemFeatureChanges, stemSize } from './cad-stem-features.ts'
import { stemDatums, stemFitDesignation } from './cad-stem-model.ts'
import type { CadLocalResultStore } from './cad-local-result-store.ts'
import type { LocalCadChannel } from './cad-local-drawing.ts'
import type { SkillRow } from './cad-skill-groups.ts'

const version = z.strictObject({
  sessionId: z.string().min(1).max(256),
  jobId: z.uuid(),
  requestId: z.uuid(),
})
const edit = version.extend({
  action: z.literal('flange-revise'),
  ...flangeHoleFields,
})
const segmentEdit = z.strictObject({
  index: z.int().nonnegative(),
  length: stemSize,
  diameter: stemSize,
  designation: stemFitDesignation.nullish(),
  ...stemFeatureChanges,
})
const stemRequest = version.extend({
  action: z.literal('stem-revise'),
  datums: stemDatums.nullish(),
})
const stemEdit = z.union([
  stemRequest.extend(segmentEdit.shape),
  stemRequest.extend({ edits: z.array(segmentEdit).min(1).max(500) }),
])

export function requireDrawingSkill(skills: SkillRow[]) {
  if (!skills.some(row => row.enabled && (row.skillId === 'omnicad-drafting' || row.aliases?.includes('omnicad-drafting')))) {
    throw new Error('请先启用工程制图与识读。')
  }
}

/**
 * Submit a flange revision in its original session.
 * @param request IPC request with the hole count and optional hole and section dimensions.
 * @param channel Main drawing channel that resolves the parent and verifies retries.
 * @param skills Available drawing skills.
 * @returns Completion of the new drawing or a replay of its existing delivery.
 */
export async function reviseFlange(request: unknown, channel: LocalCadChannel, skills: SkillRow[]) {
  requireDrawingSkill(skills)
  const { sessionId, jobId, requestId, action: _action, ...changes } = edit.parse(request)
  if (jobId.toLowerCase() === requestId.toLowerCase()) throw new Error('改图需要独立的版本编号。')
  const input = JSON.stringify({ flange: { parentId: jobId, ...changes } })
  await channel.draw(input, sessionId, requestId)
}

/** Merge all edits against one parent before the drawing channel validates the complete shaft. */
export async function reviseStem(request: unknown, channel: LocalCadChannel, skills: SkillRow[], store: Pick<CadLocalResultStore, 'read'>) {
  requireDrawingSkill(skills)
  const data = stemEdit.parse(request)
  const { sessionId, jobId, requestId, datums } = data
  if (jobId.toLowerCase() === requestId.toLowerCase()) throw new Error('改图需要独立的版本编号。')
  const edits: z.infer<typeof segmentEdit>[] = 'edits' in data ? data.edits : [data]
  const byIndex = new Map(edits.map(item => [item.index, item]))
  if (byIndex.size !== edits.length) throw new Error('轴段编号重复，请每段只提交一次修改。')
  const original = (await store.read(sessionId, jobId))?.stem?.recipe
  if (!original || edits.some(item => !original.segments[item.index])) {
    throw new Error('原阀杆或轴段不可用，请重新选择图纸。')
  }
  const segments = original.segments.map((item, index) => {
    const update = byIndex.get(index)
    if (!update) return item
    const { length, diameter, designation, thread, slot, square, centerHole, chamfer, roughness } = update
    return {
      ...item, length, diameter,
      ...(designation !== undefined && { designation }),
      ...(thread !== undefined && { thread }), ...(slot !== undefined && { slot }), ...(square !== undefined && { square }),
      ...(centerHole !== undefined && { centerHole }),
      ...(chamfer !== undefined && { chamfer }),
      ...(roughness !== undefined && { roughness }),
    }
  })
  await channel.draw(JSON.stringify({ stem: { parentId: jobId, units: original.units, segments, datums } }), sessionId, requestId)
}
