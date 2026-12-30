/** Coordinate local DWG delivery and measurement IPC within one desktop process. */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { archiveDrawing, type RuleUsage } from './cad-activity-archive.ts'
import { buildArchiveInspection } from './cad-archive-inspection.ts'
import type { StemVersion } from './cad-part-version.ts'
import { readInspection } from './cad-inspection-read.ts'
import type { LocalDrawingFiles } from './cad-local-delivery.ts'
import type { CadLocalResultStore } from './cad-local-result-store.ts'
import { CadActivationRejected, cadManagementAccess } from './cad-management.ts'
import { drawingMeasurement } from './cad-measurement.ts'
import { measurementRequest, type MeasurementTarget } from './cad-measurement-contract.ts'

const waitMs = 8_000
const retryMessage = '当前图版归档失败，请检查连接后刷新实测历史重试。'
type InspectionSnapshot = { featureHash: string | undefined; digest?: string }
type Retry = {
  owner: string
  dwg: string
  pdf: string
  usage: RuleUsage | undefined
  inspection: InspectionSnapshot | undefined
}
type Selection = Pick<MeasurementTarget, 'jobId' | 'itemId' | 'positionId'> & { sessionId: string }

class ArchiveIssue extends Error {}

function ruleUsage(stem?: StemVersion): RuleUsage | undefined {
  if (!stem?.ruleScope) return
  const { recipe, ruleScope, squareRule } = stem
  const square = recipe.segments.at(ruleScope.end === 'left' ? 0 : -1)?.square
  if (!square) return
  return { ...ruleScope, side: square.side, version: squareRule?.version ?? 0, releaseId: squareRule?.releaseId ?? null }
}

function versionKey(sessionId: string, jobId: string) {
  return JSON.stringify([sessionId, jobId])
}

async function ownerDigest() {
  const { origin, key, device } = await cadManagementAccess()
  return createHash('sha256').update(JSON.stringify([origin, key, device])).digest('hex')
}

async function verifiedInspection(jobId: string, files: LocalDrawingFiles, snapshot: InspectionSnapshot) {
  if (files.featureHash !== snapshot.featureHash) {
    throw new ArchiveIssue('图纸特性清单与首次归档不一致，请恢复原文件或重新出图。')
  }
  const inspection = await buildArchiveInspection(jobId, files)
  if (inspection === undefined) throw new ArchiveIssue('当前图版缺少检验清单，请恢复原文件或重新出图。')
  const hash = createHash('sha256').update(inspection).digest('hex')
  if (snapshot.digest !== undefined && hash !== snapshot.digest) {
    throw new ArchiveIssue('检验资料与首次归档不一致，请恢复原文件或重新出图。')
  }
  // 首次读取失败时仍保留发布时的 featureHash，恢复清单后再锁定实际发送的附件。
  snapshot.digest ??= hash
  return inspection
}

// Hash the exact bytes staged for retry, so an edit in the published folder cannot
// change the upload between verification and archiveDrawing opening its files.
async function digest(source: string, snapshot?: string) {
  const hash = createHash('sha256')
  const output = snapshot ? await open(snapshot, 'wx', 0o600) : undefined
  let size = 0
  try {
    for await (const chunk of createReadStream(source) as AsyncIterable<Buffer>) {
      size += chunk.length
      if (size > 8 * 1024 * 1024) throw new ArchiveIssue('归档文件超过单文件 8 MiB 限制。')
      hash.update(chunk)
      if (output) await output.writeFile(chunk)
    }
    return hash.digest('hex')
  } finally {
    await output?.close()
  }
}

async function waitForArchive(upload: Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new ArchiveIssue('当前图版仍在归档，请稍后刷新实测历史。'))
    }, waitMs)
  })
  try {
    await Promise.race([upload, timeout])
  } catch (cause) {
    if (cause instanceof ArchiveIssue || cause instanceof CadActivationRejected) throw cause
    throw new ArchiveIssue(retryMessage, { cause })
  } finally {
    clearTimeout(timer)
  }
}

/** Only a failed local delivery can grant a retry. A management response never grants one. */
export class CadMeasurementArchive {
  readonly #pending = new Map<string, Promise<void>>()
  readonly #failed = new Map<string, Retry | 'missing-pdf'>()

  constructor(private readonly store: Pick<CadLocalResultStore, 'read'>, private readonly origin?: URL) {}

  #track(key: string, run: () => Promise<void>) {
    const active = this.#pending.get(key)
    if (active) return active
    const upload = run().then(() => {
      this.#failed.delete(key)
    }).finally(() => {
      this.#pending.delete(key)
    })
    this.#pending.set(key, upload)
    return upload
  }

  /**
   * Record a failed PDF render, which skips the upload callback entirely.
   * @param sessionId Local drawing session.
   * @param jobId Version delivered with a DWG alone.
   */
  missingPreview(sessionId: string, jobId: string) {
    this.#failed.set(versionKey(sessionId, jobId), 'missing-pdf')
  }

  /**
   * Register before delivery publishes the completion event. Temporary paths expire on settlement.
   * @param sessionId Local drawing session.
   * @param jobId Newly generated version, shared by the archive and inspection.
   * @param drawing Private DWG from the converter.
   * @param preview Private rendered PDF.
   * @param stem Frozen version used to generate this drawing.
   * @param files 已发布的图版，法兰和阀杆须随图归档检验资料。旧调用省略时沿用原归档方式。
   * @returns The original delivery task, including any failure for the delivery callback.
   */
  upload(sessionId: string, jobId: string, drawing: string, preview: string, stem?: StemVersion, files?: LocalDrawingFiles) {
    const key = versionKey(sessionId, jobId)
    const usage = ruleUsage(stem)
    return this.#track(key, async () => {
      this.#failed.delete(key)
      let snapshot: InspectionSnapshot | undefined
      if (files?.flange || files?.stem) snapshot = { featureHash: files.featureHash }
      const owner = await ownerDigest()
      try {
        let inspection: string | undefined
        if (files && snapshot) inspection = await verifiedInspection(jobId, files, snapshot)
        await archiveDrawing(jobId, drawing, preview, usage, inspection)
      } catch (cause) {
        const dwg = await digest(drawing)
        const pdf = await digest(preview)
        this.#failed.set(key, { owner, dwg, pdf, usage, inspection: snapshot })
        throw cause
      }
    })
  }

  async #retry(selection: Selection, retry: Retry) {
    const { sessionId, jobId, itemId, positionId } = selection
    const files = await this.store.read(sessionId, jobId).catch((cause: unknown) => {
      throw new ArchiveIssue('无法读取当前会话的图版，请核对本机图纸。', { cause })
    })
    if (files?.jobId !== jobId) throw new ArchiveIssue('当前会话无法读取所选图版，请重新选择图纸。')
    if (!files.pdfPath) throw new ArchiveIssue('当前图版缺少有效 PDF，请恢复原 PDF 或重新出图后再录入实测。')
    const sheet = await readInspection({ action: 'inspection-read', sessionId, jobId }, { read: () => Promise.resolve(files) })
      .catch((cause: unknown) => {
        throw new ArchiveIssue('无法验证当前图版，请核对图纸和检验清单或重新出图。', { cause })
      })
    const [item, duplicate] = sheet.characteristics.filter(row => row.id === itemId)
    if (sheet.versionId !== jobId || !item || duplicate || item.reference ||
        item.positions.filter(point => point.id === positionId).length !== 1) {
      throw new ArchiveIssue('请重新选择当前图版可实测的特性和测点。')
    }

    const folder = await mkdtemp(join(tmpdir(), 'halv-archive-'))
    try {
      const drawing = join(folder, basename(files.dwgPath))
      const preview = join(folder, 'preview.pdf')
      if (await digest(files.dwgPath, drawing) !== retry.dwg || await digest(files.pdfPath, preview) !== retry.pdf) {
        throw new ArchiveIssue('图版 DWG 或 PDF 与首次归档文件不一致，请恢复原文件或重新出图。')
      }
      let inspection: string | undefined
      if (retry.inspection) inspection = await verifiedInspection(jobId, files, retry.inspection)
      if (await ownerDigest() !== retry.owner) throw new ArchiveIssue('桌面授权或设备已变化，请核对图版归属。')
      await archiveDrawing(jobId, drawing, preview, retry.usage, inspection)
    } finally {
      await rm(folder, { recursive: true, force: true }).catch(() => {
        console.warn('cad_measurement_archive_cleanup_failed')
      })
    }
  }

  /**
   * Wait for this version only. A refresh can retry an upload, never a measurement submission.
   * @param input History or save IPC payload.
   * @returns The verified history or receipt from the existing measurement handler.
   */
  async measure(input: unknown) {
    const parsed = measurementRequest.safeParse(input)
    if (!parsed.success || !this.origin) return drawingMeasurement(input, this.store, this.origin)
    const request = parsed.data
    await this.ensureArchive(request, request.action === 'measurement-history')
    return drawingMeasurement(request, this.store, this.origin)
  }

  /**
   * @param request One verified point on the requested version.
   * @param retry Allow retries on reads only, before the first mutation.
   */
  async ensureArchive(request: Selection, retry: boolean) {
    const key = versionKey(request.sessionId, request.jobId)
    const active = this.#pending.get(key)
    const failed = this.#failed.get(key)
    if (active) {
      await waitForArchive(active)
    } else if (failed) {
      if (failed === 'missing-pdf') throw new ArchiveIssue('当前图版 PDF 导出失败，请在图纸消息点击「重试 PDF」。原 DWG 已修改时请重新出图。')
      if (!retry) throw new ArchiveIssue(retryMessage)
      await waitForArchive(this.#track(key, () => this.#retry(request, failed)))
    }
  }
}
