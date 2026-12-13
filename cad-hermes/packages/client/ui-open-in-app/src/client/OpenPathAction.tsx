/** File association adapter for the shared file/directory opening control. */
import { useCallback, useEffect } from 'react'
import type { ReactNode } from 'react'
import type { NativeFileApplication } from '@deepseek-ai/dsh-api-remotes/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/client'
import type { OpenInAppPathAction } from './open-path.ts'
import type { OpenInAppOutcome } from './outcome.ts'
import { useFileApplications } from './file-applications.ts'
import { OpenTargetButton, type OpenTargetOperation, type OpenTargetReporter } from './OpenTargetButton.tsx'
import type { NS } from './locales.ts'

/** Desktop availability and the gesture carrier injected into both path controls. */
export interface OpenPathInjected extends OpenTargetReporter {
  hooks: {
    openInAppDesktop: ObservableSnapshot<boolean | null>
  }
  loadDesktop: () => Promise<void>
  openPath: (path: string, action: OpenInAppPathAction, application?: string) => Promise<OpenInAppOutcome>
  applications: (path: string, signal: AbortSignal) => Promise<readonly NativeFileApplication[] | null>
  /** Session-owned CAD files open through the authenticated workspace reader. */
  cadApplications?: (path: string) => readonly NativeFileApplication[] | undefined
  openCad?: (path: string) => Promise<OpenInAppOutcome>
}

/** Full props of the document-header contribution. */
export type OpenPathActionProps =
  PropsRuntime<'sidebar.right.tab.document.actions'>
  & PropsLocale<typeof NS>
  & InjectFace<OpenPathInjected>

/** File inputs shared by the document header and its unpreviewable state. */
type FileOpenTargetProps = Pick<OpenPathActionProps, 'absolutePath' | 'useOpenInAppDesktop' | 'loadDesktop' | 'openPath' | 'applications' | 'report' | 't' | 'cadApplications' | 'openCad'> & {
  empty?: boolean
}

/**
 * Resolve file associations and adapt operations without embedding platform behavior in the control.
 * @param props - verified file path, desktop query, native operations, and display variant.
 * @returns the shared opening control, or null without a desktop.
 */
export function FileOpenTarget(props: FileOpenTargetProps): ReactNode {
  const desktop = props.useOpenInAppDesktop(value => value)
  const cadApps = props.cadApplications?.(props.absolutePath)
  const association = useFileApplications(props.absolutePath, props.applications, desktop === true && cadApps === undefined)
  useEffect(() => {
    if (desktop === null) void props.loadDesktop()
  }, [desktop, props.loadDesktop])
  const execute = useCallback((operation: OpenTargetOperation) => cadApps !== undefined && props.openCad !== undefined
    ? operation.kind === 'reveal' ? props.openPath(props.absolutePath, 'reveal') : props.openCad(props.absolutePath)
    : props.openPath(props.absolutePath,
    operation.kind === 'reveal' ? 'reveal' : 'open',
    operation.kind === 'application' ? operation.id : undefined), [cadApps, props])
  if (desktop !== true) return null
  const apps = cadApps ?? association.apps
  return (
    <OpenTargetButton
      key={props.absolutePath} kind="file" applications={apps} defaultId={apps.find(app => app.default)?.id}
      loading={cadApps === undefined ? association.loading : false} failed={cadApps === undefined && association.failed}
      prominent={props.empty === true} t={props.t}
      refresh={association.refresh} report={props.report}
      execute={execute}
    />
  )
}

/**
 * Render the file adapter in the document header.
 * @param props - document owner inputs and injected opening capabilities.
 * @returns the shared split button.
 */
export function OpenPathAction(props: OpenPathActionProps): ReactNode {
  return <FileOpenTarget {...props} />
}
