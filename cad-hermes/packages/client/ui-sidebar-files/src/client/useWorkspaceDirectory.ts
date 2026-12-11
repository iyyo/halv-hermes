/** Select the directory browsed by the Session's workspace tree. */
import { selectSessionDirectory } from '@deepseek-ai/dsh-api-session-controller/client/directories'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-working-directory/types'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'

type DirectoryHooks = Pick<PropsRuntime<'sidebar.right.pane.tab'>, 'useProjection' | 'useSessions'>

/**
 * Read the execution directory for an isolated Session, or the local Session directory.
 * @param hooks - Session projection and list hooks.
 * @param sessionId - the Session whose workspace is displayed.
 * @returns the workspace directory, when known.
 */
export function useWorkspaceDirectory({ useProjection, useSessions }: DirectoryHooks, sessionId: SessionId): string | undefined {
  const environment = useProjection('workingDirectoryEnvironment')
  const directory = useSessions(sessions => selectSessionDirectory(sessions, sessionId))
  return environment?.cwd ?? directory
}
