/** Release only child processes created by this bridge launch. */
import type { ChildProcess } from 'node:child_process'

/**
 * Retain child handles until exit so a replacement cannot overlap the old writer.
 * @param helper - This launch's pipe helper.
 * @returns Editor registration, idempotent close and confirmed process exit.
 */
export function ownCadProcesses(helper: ChildProcess) {
  let closed = false
  let editor: ChildProcess | undefined
  let closing: Promise<void> | undefined
  const exits = new Map<ChildProcess, Promise<void>>()
  function track(child: ChildProcess) {
    exits.set(child, new Promise(resolve => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve()
      child.once('exit', () => resolve())
      child.once('error', () => { if (!child.pid) resolve() })
    }))
  }
  function kill(child: ChildProcess | undefined) {
    if (child && child.exitCode === null && child.signalCode === null) child.kill()
  }
  track(helper)
  helper.once('exit', () => { kill(editor) })
  return {
    editor(child: ChildProcess) {
      editor = child
      track(child)
      if (closed || helper.exitCode !== null || helper.signalCode !== null) kill(child)
    },
    close(): Promise<void> {
      if (closing) return closing
      closed = true
      kill(editor)
      kill(helper)
      closing = Promise.all(exits.values()).then(() => {})
      return closing
    },
  }
}
