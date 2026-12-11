/** Trusted drawing planner client for the server-provisioned flange review tool. */
import { createHash } from 'node:crypto'
import type { DesktopManagementAccess } from './authentication.ts'

export const flangeReviewToolId = 1

/** Send only reviewed dimension fields, with a stable invocation ID for explicit retries. */
export async function reviewManagedFlange(access: DesktopManagementAccess, jobId: string,
  dimensions: { outerDiameter: number; boreDiameter: number; holeDiameter: number; pitchDiameter: number; holeCount: number },
  signal: AbortSignal): Promise<void> {
  const { outerDiameter, boreDiameter, holeDiameter, pitchDiameter, holeCount } = dimensions
  const args = { outerDiameter, boreDiameter, holeDiameter, pitchDiameter, holeCount }
  const hash = createHash('sha256').update(JSON.stringify([jobId, flangeReviewToolId, args])).digest('hex')
  const invocationId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`
  signal.throwIfAborted()
  let response: Response
  try {
    response = await fetch(new URL(`/cad/desktop/drawing-jobs/${encodeURIComponent(jobId)}/tools/${flangeReviewToolId}/invoke`, access.origin), {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      headers: { 'content-type': 'application/json', 'x-cad-desktop-key': access.key, 'x-cad-desktop-device': access.device },
      body: JSON.stringify({ invocationId, arguments: args }),
    })
  } catch (error) {
    throw new Error('cad_tool_result_unknown', { cause: error })
  }
  if (response.status === 409 || response.status >= 500) throw new Error('cad_tool_result_unknown')
  if (!response.ok) throw new Error(`cad_tool_rejected_${response.status}`)
  let result: { code?: number; data?: { approved?: boolean } }
  try { result = await response.json() } catch (error) { throw new Error('cad_tool_result_unknown', { cause: error }) }
  if (result?.code !== 200 || typeof result.data?.approved !== 'boolean') throw new Error('cad_tool_result_unknown')
  if (!result.data.approved) throw new Error('cad_tool_review_rejected')
}
