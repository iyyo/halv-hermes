import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, expect, it, vi } from 'vitest'
import { drawingReply } from '../src/cad-local-delivery.ts'
import { CadLocalResultStore } from '../src/cad-local-result-store.ts'
import { auditValveDrawing } from '../src/maiyulao-audit.ts'
import { runKernel } from '../src/maiyulao-kernel.ts'

vi.mock('../src/maiyulao-kernel.ts', () => ({ runKernel: vi.fn() }))

let root: string
let drawing: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'halv-audit-'))
  drawing = join(await mkdtemp(join(root, 'HALV-CAD-')), '法兰.dwg')
  await writeFile(drawing, 'AC1015'.padEnd(1200))
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  await rm(root, { recursive: true, force: true })
})

async function enable(tools = ['halv_maiyulao_cad']) {
  const folder = join(root, 'maiyulao-cad')
  await mkdir(folder)
  await writeFile(join(folder, 'skill.json'), JSON.stringify({
    skillId: 'maiyulao-cad', schemaVersion: 1, runtime: { kind: 'host-tool', tools },
  }))
}

it('skips audit when the skill is absent or the tool is disabled', async () => {
  expect(await auditValveDrawing(root, drawing)).toBeUndefined()
  await enable([])
  expect(await auditValveDrawing(root, drawing)).toBeUndefined()
  expect(runKernel).not.toHaveBeenCalled()
})

it('keeps anomalies and candidate balloons separate from file findings and restores the reply after restart', async () => {
  await enable()
  const pmi = { ok: true, degraded: false, layout: 'Model', balloon_count: 1, balloons: [{ raw_callout: '8×Ø18' }] }
  const issues = [{ handle: '12' }]
  vi.mocked(runKernel).mockResolvedValueOnce({
    ok: true, total_dims: 4, dim_anomalies_total: 1, dim_anomalies: issues, dim_anomalies_truncated: false,
    degraded: false, mcad: { pmi }, spec_audit: { error_count: 1, warning_count: 2, truncated: true, findings: [] },
  })
  const audit = await auditValveDrawing(root, drawing)
  expect(runKernel).toHaveBeenCalledWith(expect.any(String), {
    operation: 'audit', optionsJson: { domain: 'mcad', spec: true },
  }, ['法兰.dwg'], expect.any(AbortSignal))
  expect(audit?.record).toMatchObject({ status: 'completed', dim_anomalies: issues, mcad: { pmi } })
  const summary = 'DWG 文件规范检查发现 1 个错误、2 个警告，尺寸异常 1 项。部分结果待核。'
  expect(audit?.summary).toBe(summary)
  const jobId = randomUUID()
  const records = join(root, 'results')
  await new CadLocalResultStore(records, root).save('session', {
    jobId, dwgPath: drawing, summary: '待工程复核。' + summary, auditSummary: audit?.summary,
  })
  const saved = await new CadLocalResultStore(records, root).read('session', jobId)
  assert.isDefined(saved)
  expect(drawingReply(saved, jobId)).toContain(summary + '\nDWG: ' + drawing)
})

it('reports an incomplete audit on timeout or missing findings', async () => {
  await enable()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.mocked(runKernel).mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce({ ok: true })
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(await auditValveDrawing(root, drawing)).toMatchObject({
      summary: 'DWG 文件规范检查未完成，请单独审图。', record: { status: 'unavailable' },
    })
  }
})
