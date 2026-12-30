import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { attachmentDigest, drawingUpload } from './cad-draft-history.ts'

export type PairReview = {
  route: 'pair-review'
  pair?: { digest: string; pdfDigest: string }
  message: string
}

const compare = /^(?:请|麻烦)?(?:帮我|给我)?(?:只读|仅|只)?(?:核对|对比|比较|检查|比对|核查)(?:一下)?/u
const drawings = /^(?:这|所附|上传的?|附件中?的?)?(?:两|2)?(?:份|张|个)?(?:图纸|图|文件|附件|(?:DWG|DXF)(?:和|与|及|、|\+)PDF|PDF(?:和|与|及|、|\+)(?:DWG|DXF))/iu
const fields = /^(?:图号|版次|版本|尺寸|图签)(?:(?:、|，|,|及|和|与)(?:图号|版次|版本|尺寸|图签))*(?:是否一致|有无差异)?$/u

function isComparison(text: string) {
  const command = text.replace(/\s+/gu, '').replace(/[。！!？?]+$/u, '')
  if (!compare.test(command)) return false
  const subject = command.replace(compare, '')
  if (fields.test(subject)) return true
  if (!drawings.test(subject)) return false
  const rest = subject.replace(drawings, '')
  return !rest || fields.test(rest.replace(/^的/u, ''))
}

/** Only the claimed message may supply both original files. */
export function pairedReview(content: UserMessage['content']): PairReview | undefined {
  const attachments = content.filter(block => block.type !== 'text')
  if (attachments.length < 2) return
  const pdf = attachments.find(block => block.type === 'file' && 'attachment' in block && /\.pdf$/iu.test(block.attachment.name))
  if (!pdf || !('attachment' in pdf)) return
  const drawing = drawingUpload(attachments.filter(block => block !== pdf))
  if (!drawing) return
  const text = content.filter(block => block.type === 'text').map(block => block.text).join('，')
  if (!isComparison(text)) return
  const { digest } = drawing
  const pdfDigest = attachmentDigest(pdf.attachment.attachmentId)
  if (attachments.length !== 2 || !digest || !pdfDigest || digest === pdfDigest) {
    return { route: 'pair-review', message: '请重新上传一份 DWG 或 DXF 和一份不同的 PDF，仅作只读核对。' }
  }
  return { route: 'pair-review', pair: { digest, pdfDigest }, message: '仅作只读审阅，禁止出图或套用最近版本。' }
}
