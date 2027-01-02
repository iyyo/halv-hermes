import { basename, join } from 'node:path'
import { z } from 'zod'
import { precisionHash } from './cad-precision-evidence.ts'
import { connectionPdfMatches, connectionPdfPage } from './cad-precision-pair.ts'
import { connectionGeometryToRecognition } from './cad-connection-recognition.ts'
import { precisionImage } from './cad-precision-image.ts'
import { digest, originalPdf, read } from './cad-precision-record.ts'

const sessionId = z.string().min(1).max(256)

export const precisionRestoreRequest = z.strictObject({
  action: z.literal('precision-restore-draft'), sessionId, jobId: precisionHash, revision: z.int().positive(),
})

type Scope = (session: string) => string

export async function createConnectionRestore(directory: string, scopeOf: Scope, input: unknown) {
  const action = precisionRestoreRequest.parse(input)
  const scope = scopeOf(action.sessionId)
  const path = join(directory, scope, action.jobId + '.json')
  const data = await read(path, scope, action.jobId)
  if (!data || data.retired) throw new Error('当前会话没有这份读图记录。')
  if (data.review.revision !== action.revision) throw new Error('尺寸依据已有更新，请重新载入。')
  const geometry = data.review.connectionGeometry
  if (!geometry) throw new Error('当前图纸没有连接端识别依据。')
  if (!data.pdf || !data.pdfPath) throw new Error('连接端识别稿需要配套 PDF，请重新上传同版 PDF。')
  if (!connectionPdfMatches(data.review)) {
    throw new Error('连接端识别稿需要图号和版次一致的同版 PDF，请重新上传。')
  }
  const pageNumber = connectionPdfPage(data.review)
  const pageSize = data.pdfPageSizes?.find(item => item.page === pageNumber)
  if (!pageSize) throw new Error('原 PDF 页面尺寸不可用，请重新读图。')
  const pdf = await originalPdf(data)
  const image = geometry.pageAnchor
    ? await precisionImage(pdf, pageNumber, true)
    : await precisionImage(pdf, pageNumber)
  if (geometry.pageAnchor && !image.frame) {
    throw new Error('无法核实原 PDF 的裁切范围和旋转角，请重新读取图纸。')
  }
  const section = geometry.sectionView.bounds
  const right = Math.max(geometry.connectionEnd.bounds[2], section?.[2] ?? 0, 1)
  const bottom = Math.max(geometry.connectionEnd.bounds[3], section?.[3] ?? 0, 1)
  const fit = Math.min(1, (pageSize.width - 40) / right, (pageSize.height - 40) / bottom)
  const imageScale = Math.min(image.width / pageSize.width, image.height / pageSize.height)
  const sourceFile = {
    attachmentId: `sha256:${data.pdf}`,
    sha256: data.pdf,
    name: basename(data.pdfPath),
    bytes: pdf.length,
    format: 'pdf' as const,
  }
  const pageId = `connection-${action.jobId.slice(0, 16)}-${action.revision}`
  const page = {
    id: pageId,
    sourceAttachmentId: sourceFile.attachmentId,
    pageNumber,
    kind: 'raster-pdf' as const,
    coordinateSpace: 'image-pixels' as const,
    width: image.width,
    height: image.height,
  }
  const recognition = connectionGeometryToRecognition(geometry, {
    sourceFile, page, coordinateScale: fit * imageScale, pdfPageSize: image.frame ?? pageSize,
    sectionBindingDecisions: data.review.sectionBindingDecisions,
    sectionRegionDecisions: data.review.sectionRegionDecisions,
    projectionDecisions: data.review.projectionDecisions,
  })
  const bytes = Buffer.from(image.data, 'base64')
  if (scopeOf(action.sessionId) !== scope) throw new Error('账号已变化，请重新打开会话。')
  return {
    sessionId: action.sessionId,
    jobId: action.jobId,
    revision: action.revision,
    recognition,
    pageImage: {
      pageId,
      attachmentId: `sha256:${digest(bytes)}`,
      data: image.data,
      mediaType: image.mediaType,
      bytes: bytes.length,
      width: image.width,
      height: image.height,
    },
  }
}
