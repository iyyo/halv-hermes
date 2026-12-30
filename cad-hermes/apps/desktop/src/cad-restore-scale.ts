import type { CadRestoreRecognition } from './cad-restore-recognition.ts'

const englishNts = /\b(?:NTS|N\s*\.\s*T\s*\.\s*S|NOT\s+TO\s+SCALE)\b/iu
const chineseNts = /(?:不按|不依|未按|非)比例/u

export function detectedNtsPages(recognition: CadRestoreRecognition): Set<string> {
  const pages = new Set<string>()
  for (const { pageId, geometry } of recognition.entities) {
    if (geometry.type !== 'text') continue
    const text = geometry.value.normalize('NFKC')
    if (englishNts.test(text) || chineseNts.test(text.replace(/\s+/gu, ''))) {
      pages.add(pageId)
    }
  }
  return pages
}
