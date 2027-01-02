import { sourceDraft, type SourcePage, type SourceUpload } from '../cad-source-balloon-contract.ts'
import { sourcePhotoName, type LocalCadApi } from './cad-attachments.ts'

export type Delivery = 'save' | 'svg' | 'xlsx'

/** Publish a revision only after its save receipt, including when the file picker is cancelled. */
export async function deliverSourcePage(api: LocalCadApi, source: SourceUpload, sessionId: string,
  sheet: SourcePage, dirty: boolean, action: Delivery, saved: (page: SourcePage) => void) {
  const identity = { sessionId, ...source, page: sheet.page }
  let revision = sheet.revision
  if (dirty || !revision) {
    const receipt = sourceDraft.parse(await api.cadDrawing({
      action: 'source-balloon-save', ...identity, marks: sheet.marks, revision,
      ...(sheet.lastNumber && { lastNumber: sheet.lastNumber }),
      ...(sheet.scan && { scan: sheet.scan }),
    }))
    if (receipt.revision !== revision + 1) throw new Error('草稿修订不符，请重新读取。')
    revision = receipt.revision
    saved({ ...sheet, ...receipt })
  }
  if (action === 'save') return '草稿已保存'
  const result = await api.cadDrawing({
    action: 'source-balloon-export', ...identity, revision, ...(action === 'xlsx' && { format: action }),
  })
  if (!result || typeof result !== 'object' || !('saved' in result) || typeof result.saved !== 'boolean') {
    throw new Error('导出失败，请重试。')
  }
  if (!result.saved) return '已取消导出，草稿已保存'
  return action === 'xlsx' ? '已导出 Excel 检验表草稿' : '已导出 SVG 气泡草稿'
}

const methods = { text: 'PDF 标注与尺寸表', stroke: 'PDF 矢量笔画', cad: 'CAD 模型空间', scan: '扫描页 · OCR' }
const zh = {
  photo: '图纸照片', deskew: '已纠偏', saved: '草稿已保存',
  previewOnly: '这张照片仅保留了预览。请添加原图，发送后再生成气泡图。', attach: '添加原图',
  entry: '也可添加 JPG、JPEG 或 PNG 图纸照片，发送后点「生成气泡图」。照片只读取标注值，请逐项核对。',
  review: '照片仅读取图上标注值，请逐项核对。请勿按像素推算实物尺寸。',
  unavailable: '本机文字识别不可用，请对照照片在尺寸清单中手动补标并核对标注值。',
  empty: '照片中未识别到明确尺寸，请在尺寸清单中手动补标并核对标注值。',
}
const en: typeof zh = {
  photo: 'Drawing photo', deskew: 'Deskewed by', saved: 'Draft saved',
  previewOnly: 'Only a preview of this photo is available. Attach and send the original to create balloons.', attach: 'Attach original',
  entry: 'You can also send a JPG, JPEG or PNG drawing photo and select “生成气泡图”. Verify each printed value.',
  review: 'Only printed values are read from photos. Verify each value. Do not infer physical dimensions from pixels.',
  unavailable: 'Text recognition is unavailable. Check the photo and add labels manually in the dimension list.',
  empty: 'No clear dimensions found in the photo. Add labels manually in the dimension list.',
}

/** @returns Photo instructions for the current desktop language. */
export function photoCopy() {
  const lang = document.documentElement.lang
  return !lang || lang.startsWith('zh') ? zh : en
}

export function sourceReviewHint(sheet: SourcePage | undefined) {
  if (sheet?.suggestions?.length && sheet.method !== 'scan') {
    return `尺寸清单中有 ${sheet.suggestions.length} 项可补入，请核对是否曾手动移除。`
  }
  if (sheet?.revision) return '草稿已保存'
  if (sheet?.method !== 'scan') return '核对图上读数后保存，仅供工程复核'
  if (!sheet.scan) return '本机文字识别不可用，可在尺寸清单中手动补标。'
  if (!sheet.marks.length) return '扫描页未识别到明确尺寸，可在尺寸清单中手动补标。'
  return '扫描件读数可能有误，请对照原图逐项核对。'
}

/**
 * @param sheet The opened page, with optional correction metadata.
 * @param name The pinned upload name. Scanned PDFs and photos share the same recognition method.
 * @returns The source label and review guidance for the current draft.
 */
export function sourceReview(sheet: SourcePage | undefined, name: string | undefined) {
  if (!sheet || !name || !sourcePhotoName.test(name)) {
    return { label: sheet ? methods[sheet.method] : '', hint: sourceReviewHint(sheet) }
  }
  const copy = photoCopy()
  const angle = sheet.photo?.deskew
  const labels = [copy.photo]
  if (sheet.scan) labels.push('OCR')
  if (angle) labels.push(`${copy.deskew} ${Math.abs(angle)}°`)
  let hint = copy.review
  if (!sheet.scan) hint = copy.unavailable
  else if (!sheet.marks.length) hint = copy.empty
  if (sheet.revision) hint = `${copy.saved} · ${hint}`
  return { label: labels.join(' · '), hint }
}

export function progressLabel(action: Delivery | undefined) {
  if (action === 'xlsx') return '正在导出 Excel 检验表'
  if (action === 'svg') return '正在导出 SVG 气泡图'
  if (action === 'save') return '正在保存气泡草稿'
  return '正在识别原图尺寸'
}
