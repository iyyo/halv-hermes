/** D03 主进程测试图版。法兰取教材图 4 的八孔与分度圆尺寸，阀杆提供参考总长。 */
import { createHash } from 'node:crypto'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { drawingBalloons } from '../src/cad-balloon.ts'
import { balloonSource } from '../src/cad-balloon-contract.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeVersion, type FlangeVersion } from '../src/cad-flange-manifest.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { CadLocalResultStore } from '../src/cad-local-result-store.ts'
import type { CadMeasurementArchive } from '../src/cad-measurement-archive.ts'
import { stemVersion, type StemVersion } from '../src/cad-part-version.ts'
import { stemInspection, stemManifest } from '../src/cad-stem-manifest.ts'

/** 工序读写共用的本机会话。 */
export const sessionId = 'inspection/balloon-scope'
/** 首版作业号同时作为法兰图号。 */
export const parentId = '9e598f61-8956-4733-803e-9518fe03b5a8'
/** 改孔径后的法兰图版。 */
export const jobId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const stemId = '1f846653-70b1-47cc-8e35-e155d187f620'

/**
 * @param root 测试专属临时目录。
 * @param archive 与保存和导出共用的归档入口。
 * @returns 经本地交付记录和 balloon-source 读取的图版。
 */
export async function scopeDrawings(root: string, archive: Pick<CadMeasurementArchive, 'ensureArchive'>) {
  const store = new CadLocalResultStore(join(root, 'records'), root)
  const stem = stemVersion.parse({ drawingId: stemId, recipe: {
    units: 'mm', segments: [{ diameter: 30, length: 50 }, { diameter: 40, length: 90 }],
  } })

  async function deliver(versionId: string, part: { flange: FlangeVersion } | { stem: StemVersion },
    drawing: ReturnType<typeof parseLocalDrawing>, inspection: unknown) {
    const sheet = JSON.stringify({ versionId, ...part, drawing, inspection, cadReadback: null })
    const folder = await mkdtemp(join(root, 'HALV-CAD-'))
    const dwgPath = join(folder, '零件.dwg')
    await writeFile(dwgPath, 'AC1015'.padEnd(1200))
    await writeFile(join(folder, '图纸特性.json'), sheet)
    const featureHash = createHash('sha256').update(sheet).digest('hex')
    await store.save(sessionId, { jobId: versionId, ...part, dwgPath, featureHash, summary: '工序检验' })
    const input = { action: 'balloon-source', sessionId, jobId: versionId }
    return balloonSource.parse(await drawingBalloons(input, store, archive))
  }

  function flangeSource(versionId: string, holeDiameter: number) {
    const flange = flangeVersion.parse({
      drawingId: parentId, parentId: versionId === jobId ? parentId : undefined,
      recipe: { units: 'mm', outerDiameter: 100, boreDiameter: 20, pitchDiameter: 86,
        holeDiameter, holeCount: 8, startAngleDegrees: 90, direction: 'counterclockwise' },
    })
    const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(flange)))
    return deliver(versionId, { flange }, drawing, flangeInspection(versionId, flange, drawing))
  }

  const original = await flangeSource(parentId, 7.8)
  const revised = await flangeSource(jobId, 8)
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(stem.recipe, stemId)))
  const shaft = await deliver(stemId, { stem }, drawing, stemInspection(stem.recipe, stemId))
  return { store, original, revised, shaft }
}
