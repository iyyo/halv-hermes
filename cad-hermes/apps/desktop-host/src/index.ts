/** Launch the Desktop profile through the Web application and report its URL to Electron. */

import { delimiter, isAbsolute, join } from 'node:path'
import { parseArgs } from 'node:util'
import { randomUUID } from 'node:crypto'
import type { PluginOperationRunId } from '@deepseek-ai/dsh-plugin-manager/diagnostic'
import { formatFatalDiagnostic } from './fatal-diagnostic.ts'
import { loadLayeredEnv, loadProfileDirectory, reportSkippedBundles } from '@deepseek-ai/dsh-app-boot'
import { runProfile } from '@deepseek-ai/dsh/profile-boot'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { localDragResource } from './file-drag.ts'
import { cadDraftToolName, drawingSkillEnabled, registerCadDraftTool } from './cad-draft-tool.ts'
import { installDrawingRoute } from './cad-draft-routing.ts'
import { maiyulaoCadToolName, registerMaiyulaoCadTool } from './maiyulao-cad-tool.ts'
import { parametricModelingToolName, registerParametricModelingTool } from './parametric-modeling-tool.ts'
import { cadOperationsToolName, registerCadOperationsTool } from './cad-operations-tool.ts'
import { registerLocalDrawingFiles, watchDrawingPreviews } from './cad-local-files.ts'
import { installCadHistory } from './cad-history.ts'
import { registerAttachmentImport } from './import-attachment.ts'
import { cadVectorRestoreToolName, registerCadVectorRestore } from './cad-vector-restore.ts'
import { cadRestoreDraftToolName, registerCadRestoreDraftTool } from './cad-restore-draft-tool.ts'
import * as sharedTexture from './shared-texture.ts'

import { installDesktopUpdateTaskControl } from './update-tasks.ts'
import { installDesktopQuitInspection } from './quit-inspection.ts'
import { installOperationDiagnostics } from './operation-diagnostics.ts'
import { DesktopAuthenticationEnd, receiveDesktopSecret } from './authentication.ts'
import * as DesktopAuthentication from '@deepseek-ai/dsh-host-authentication-desktop'
import EnvironmentRegistry from '@deepseek-ai/dsh-environment'
import * as ToolEnvironment from '@deepseek-ai/dsh-tool-environment'
import { registerCadRemoteEnvironments } from './remote-environment.ts'
import { installSkillUsage } from './skill-usage.ts'
import { registerCadSkillRouter } from './cad-skill-router.ts'
import { requestCadSkillRouteSync } from './cad-skill-route-sync.ts'
import { installChatArchive } from './chat-archive.ts'
import { installAttachmentArchive } from './attachment-archive.ts'

async function main(): Promise<void> {
  const cadDraftToken = process.env.HALV_CAD_DRAFT_TOKEN
  delete process.env.HALV_CAD_DRAFT_TOKEN
  const runId = randomUUID() as PluginOperationRunId
  const authentication = receiveDesktopSecret(process)
  if (process.connected) process.send?.({ type: 'starting', runId }, (error) => {
    if (error !== null) authentication.dispose()
  })
  const send = (message: object): Promise<void> => new Promise((resolve, reject) => {
    if (!process.connected || process.send === undefined) { resolve(); return }
    process.send(message, (error) => { if (error === null) resolve(); else reject(error) })
  })
  let secret: string
  let management: Awaited<typeof authentication.management>
  try {
    secret = await authentication.secret
    management = await authentication.management
    authentication.signal.throwIfAborted()
  } catch (error) {
    if (!(error instanceof DesktopAuthenticationEnd)) throw error
    if (error.kind === 'shutdown') await send({ type: 'shutdown-complete' })
    if (process.connected) process.disconnect()
    return
  }
  delete process.env.HALV_DESKTOP_ISOLATED
  if (management) installSkillUsage(management, authentication.signal)
  const cadOperationsRoot = process.platform === 'win32' ? process.env.HALV_DESKTOP_CAD_OPERATIONS_ROOT : undefined
  process.env.HALV_DESKTOP_MANAGED_HOST_TOOLS = [management !== undefined || cadDraftToken ? cadDraftToolName : '',
    ...(cadOperationsRoot ? [cadOperationsToolName] : []),
    ...(management !== undefined ? [maiyulaoCadToolName, parametricModelingToolName, 'halv_read_cad_pdf', cadVectorRestoreToolName, cadRestoreDraftToolName] : [])].filter(Boolean).join(',')
  if (management !== undefined) {
    process.env.HALV_DESKTOP_ISOLATED = '1'
    process.env.DSH_MCP_DISABLE_STDIO = '1'
  }
  const runtimeDir = process.argv[2] as string
  const projectDir = process.argv[3] as string
  const { values, positionals: [pnpm, nodeBin] } = parseArgs({
    args: process.argv.slice(5),
    allowPositionals: true,
    options: { 'frame-receiver-path': { type: 'string' } },
  })
  const receiverPath = values['frame-receiver-path']
  if (receiverPath !== undefined && !isAbsolute(receiverPath)) throw new Error('--frame-receiver-path must be absolute')
  // Set before the launch-environment snapshot and profile evaluation; empty means the payload sits beside the runtime directory.
  process.env.DSH_PRIMARY_RUNTIME = process.argv[4] || join(runtimeDir, '..', 'runtime', 'primary-runtime')
  const installAnchor = join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
  const profile = loadProfileDirectory('dsh', projectDir, installAnchor)
  reportSkippedBundles('dsh', profile)
  const application = runProfile({
    environment: loadLayeredEnv('dsh'),
    profile: 'desktop',
    resolvedProfile: { profile, installAnchor },
    patchFiles: [process.env.HALV_DESKTOP_SKILL_PATCH,
      management === undefined ? process.env.HALV_DESKTOP_ENVIRONMENT_PATCH : undefined,
      process.env.HALV_DESKTOP_MODEL_PATCH]
      .filter((file): file is string => Boolean(file)),
    args: ['--no-open', '--host', '127.0.0.1', '--port', '0'],
    ...(pnpm === undefined ? {} : {
      packageManager: {
        command: process.execPath,
        args: ['--expose-internals', pnpm],
        env: {
          ELECTRON_RUN_AS_NODE: '1',
          DSH_DESKTOP_NODE_EXECUTABLE: process.execPath,
          PATH: `${nodeBin ?? ''}${delimiter}${process.env.PATH ?? ''}`,
        },
      },
    }),
  })
  let stopping: Promise<void> | undefined
  const dragReads = new Map<number, AbortController>()
  const dragTasks = new Set<Promise<void>>()
  const control: {
    updateTasks?: ReturnType<typeof installDesktopUpdateTaskControl>
    quitInspection?: ReturnType<typeof installDesktopQuitInspection>
  } = {}
  const stop = (): Promise<void> => stopping ??= (async () => {
    for (const abort of dragReads.values()) abort.abort()
    await Promise.allSettled(dragTasks)
    // Startup failure is reported by main; shutdown only owns a tree that booted.
    const running = await application.catch(() => undefined)
    await running?.shutdown.shutdown(0)
    await send({ type: 'shutdown-complete' })
    if (process.connected) process.disconnect()
    // A handle a disposed plugin left open would otherwise keep the Host alive past the shell's graceful
    // deadline; a startup failure keeps its own diagnostic exit.
    if (running !== undefined) process.exit()
  })()
  process.on('message', (message: unknown) => {
    if (typeof message !== 'object' || message === null || !('type' in message)) return
    if (message.type === 'shutdown') { void stop(); return }
    if (message.type === 'file-drag-cancel') {
      if ('requestId' in message && typeof message.requestId === 'number') dragReads.get(message.requestId)?.abort()
      return
    }
    if (message.type === 'file-drag-resource') {
      if (!('requestId' in message) || typeof message.requestId !== 'number' || !Number.isSafeInteger(message.requestId)
        || !('address' in message) || typeof message.address !== 'string') return
      const { requestId, address } = message
      const abort = new AbortController()
      dragReads.set(requestId, abort)
      const task = (async () => {
        try {
          if (stopping !== undefined) throw new Error('Host stopping')
          const { ctx } = await application
          const resource = await localDragResource(ctx, address, abort.signal)
          await send({ type: 'file-drag-resource', requestId, resource })
        } catch (error) {
          if (!abort.signal.aborted) console.error(error)
          await send({ type: 'file-drag-resource', requestId, resource: null, error: 'File drag resource unavailable' })
        } finally { dragReads.delete(requestId) }
      })().catch((error: unknown) => { console.error(error) })
      dragTasks.add(task)
      void task.finally(() => { dragTasks.delete(task) })
      return
    }
    if (message.type === 'quit-inspection') {
      if (!('requestId' in message) || !Number.isSafeInteger(message.requestId)) return
      const requestId = message.requestId
      void (async () => {
        try {
          if (stopping !== undefined || control.quitInspection === undefined) throw new Error('desktop quit: Host is unavailable')
          const inspection = await control.quitInspection()
          await send({ type: 'quit-inspection', requestId, ...inspection })
        } catch (error) {
          // The shell treats an unknown state as interruptible work and asks before quitting.
          await send({ type: 'quit-inspection', requestId, activeTasks: true, scheduledTasks: false,
            error: error instanceof Error ? error.message : String(error) })
        }
      })().catch((error: unknown) => { console.error(error) })
      return
    }
    if (message.type !== 'update-tasks' || !('requestId' in message) || !Number.isSafeInteger(message.requestId)
      || !('action' in message) || !['inspect', 'lock', 'unlock'].includes(String(message.action))) return
    void (async () => {
      try {
        if (stopping !== undefined || control.updateTasks === undefined) throw new Error('desktop update: Host is unavailable')
        const active = await control.updateTasks(message.action as 'inspect' | 'lock' | 'unlock')
        await send({ type: 'update-tasks', requestId: message.requestId, active })
      } catch (error) {
        await send({ type: 'update-tasks', requestId: message.requestId, active: true,
          error: error instanceof Error ? error.message : String(error) })
      }
    })().catch((error: unknown) => { console.error(error) })
  })
  const onAuthenticationEnd = (): void => { void stop() }
  authentication.signal.addEventListener('abort', onAuthenticationEnd, { once: true })
  if (authentication.signal.aborted) onAuthenticationEnd()
  process.once('disconnect', () => { void stop() })
  const { ctx } = await application
  const canPublish = (): boolean => stopping === undefined && process.connected && !authentication.signal.aborted
  if (!canPublish()) return
  const drawingsRoot = process.env.HALV_DESKTOP_DRAWINGS_ROOT
  if (drawingsRoot) {
    ctx.desktopFiles.restrictToReveal(['.dwg', '.dxf'])
    await registerLocalDrawingFiles(ctx, drawingsRoot)
    ctx.effect(() => watchDrawingPreviews(ctx, drawingsRoot), 'desktop-host: register locally generated PDF previews')
    ctx.effect(() => installCadHistory(ctx), 'desktop-host: conversation attachment history')
  }
  if (management !== undefined || cadDraftToken) registerCadDraftTool(ctx, management === undefined ? cadDraftToken : undefined)
  if (management !== undefined) registerMaiyulaoCadTool(ctx)
  if (management !== undefined) registerParametricModelingTool(ctx)
  if (cadOperationsRoot) registerCadOperationsTool(ctx, cadOperationsRoot, process.env.DSH_PRIMARY_RUNTIME)
  registerAttachmentImport(ctx)
  if (management !== undefined) {
    installDrawingRoute(ctx)
    registerCadVectorRestore(ctx)
    registerCadRestoreDraftTool(ctx)
    registerCadSkillRouter(ctx, {
      management, signal: authentication.signal, skillsRoot: process.env.HALV_DESKTOP_SKILL_ROUTE_SKILLS,
      hostTools: new Set(process.env.HALV_DESKTOP_MANAGED_HOST_TOOLS?.split(',').filter(Boolean)),
      sync: () => requestCadSkillRouteSync(authentication.signal),
    })
    const drawingTools = new Set(['halv_read_cad_pdf', cadVectorRestoreToolName, cadRestoreDraftToolName])
    ctx.on('tools/pre-execute', async (exec, next) => {
      if (drawingTools.has(exec.name) && !await drawingSkillEnabled(exec.name)) {
        return { kind: 'deny' as const, reason: '请在技能页启用工程制图与识读。' }
      }
      return next()
    })
  }
  if (management !== undefined) {
    installChatArchive(ctx, management, authentication.signal)
    installAttachmentArchive(ctx, management, authentication.signal)
    await ctx.plugin(EnvironmentRegistry).await()
    await ctx.plugin(ToolEnvironment, { style: 'switch', allowHostSwitch: false }).await()
    registerCadRemoteEnvironments(ctx, management)
  }
  ctx.effect(() => () => {
    authentication.signal.removeEventListener('abort', onAuthenticationEnd)
    authentication.dispose()
  }, 'desktop-host: authentication channel')
  installOperationDiagnostics(ctx, record => send({ type: 'plugin-operation', record }), 32, runId)
  control.updateTasks = installDesktopUpdateTaskControl(ctx)
  control.quitInspection = installDesktopQuitInspection(ctx)
  if (receiverPath !== undefined) ctx.provide('desktopFrameReceiver', { path: receiverPath })
  await ctx.plugin(sharedTexture)
  await ctx.plugin(DesktopAuthentication, { readSecret: () => secret }).await()
  if (!canPublish()) return
  const admission = ctx.connection.authentication.authenticate({
    headers: { cookie: `dsh-desktop-session=${secret}` },
  })
  if ('rejection' in admission) throw new Error('Desktop authentication provider did not accept its startup credential')
  const url = `${ctx.webServer.protocol}//127.0.0.1:${String(ctx.webServer.port)}/`
  const injections = ctx.webServer.collectIndexInjections(admission.peer)
  if (!canPublish()) return
  process.send?.({ type: 'ready', url, injections }, (error) => { if (error !== null) console.error(error) })
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    // The shell receives the complete inspected error here, not through stderr:
    // stderr bytes and this IPC message race, and the shell reports the first
    // failure it sees.
    const diagnostic = formatFatalDiagnostic(error)
    if (process.connected) process.send?.({ type: 'fatal', message, diagnostic }, (error) => { if (error !== null) console.error(error) })
    console.error(error)
    process.exitCode = 1
    if (process.connected) process.disconnect()
  })
}
