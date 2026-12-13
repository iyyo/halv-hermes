/** Bounded, credential-free diagnostics for desktop management requests. */
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'

/** Record only explicitly selected request metadata, excluding bodies and credentials. */
export function logCadRequest(event: string, fields: {
  requestId?: string; path?: string; method?: string; durationMs?: number; status?: number; errorType?: string; pid?: number; entityCount?: number
}): void {
  try {
    const directory = app.getPath('logs')
    mkdirSync(directory, { recursive: true })
    const file = join(directory, 'cad-requests.jsonl')
    if (existsSync(file) && statSync(file).size >= 5 * 1024 * 1024) {
      const previous = file + '.1'
      if (existsSync(previous)) unlinkSync(previous)
      renameSync(file, previous)
    }
    appendFileSync(file, JSON.stringify({ time: new Date().toISOString(), event, ...fields }) + '\n', 'utf8')
  } catch {
    console.warn('HALV CAD request diagnostic file unavailable')
  }
}
