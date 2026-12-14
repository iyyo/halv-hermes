/** Explicit Host-owned artifacts retain their local filesystem identity in remote Sessions. */
import { isAbsolute, normalize, dirname } from 'node:path'
import type { WorkspaceFileScope } from './index.ts'

export class HostFiles {
  private readonly paths = new Set<string>()

  /** Register only files verified by a trusted Host producer, never renderer input. */
  register(path: string): void {
    if (!isAbsolute(path)) throw new Error('Host artifact path must be absolute')
    this.paths.add(normalize(path))
  }

  /** Preserve remote resolution for every path outside the explicit artifact set. */
  scope(scope: WorkspaceFileScope, path: string): WorkspaceFileScope {
    if (!isAbsolute(path) || !this.paths.has(normalize(path))) return scope
    return { sessionId: scope.sessionId, workspaceRoot: dirname(path) }
  }
}
