import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { read, type RecordData } from './cad-precision-record.ts'

export async function listPrecisionReviews(directory: string, scope: string) {
  const files = await readdir(join(directory, scope)).catch((error: unknown) => {
    if (typeof error === 'object' && error && 'code' in error && error.code === 'ENOENT') return []
    throw new Error('读取尺寸确认列表失败。')
  })
  const entries: RecordData[] = []
  for (const file of files) {
    if (!/^[a-f0-9]{64}\.json$/u.test(file)) continue
    const data = await read(join(directory, scope, file), scope, file.slice(0, -5))
    if (data && !data.retired) entries.push(data)
  }
  return entries.sort((a, b) => b.openedAt - a.openedAt).map(data => data.review)
}
