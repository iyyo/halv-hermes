import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { logCadRequest } from '../src/cad-request-log.ts'

const location = vi.hoisted(() => ({ directory: '' }))
vi.mock('electron', () => ({ app: { getPath: () => location.directory } }))

it('persists correlation metadata and rotates the bounded log', () => {
  location.directory = mkdtempSync(join(tmpdir(), 'halv-diagnostics-'))
  const file = join(location.directory, 'cad-requests.jsonl')
  try {
    logCadRequest('request_start', { requestId: 'test-request-123456', method: 'GET', path: '/cad/desktop/access' })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
      event: 'request_start', requestId: 'test-request-123456', path: '/cad/desktop/access'
    })
    writeFileSync(file, Buffer.alloc(5 * 1024 * 1024, 'x'))
    logCadRequest('request_failed', { requestId: 'test-request-123456', errorType: 'TimeoutError' })
    expect(readFileSync(file + '.1').length).toBe(5 * 1024 * 1024)
    expect(JSON.parse(readFileSync(file, 'utf8')).errorType).toBe('TimeoutError')
  } finally {
    rmSync(location.directory, { recursive: true, force: true })
  }
})
