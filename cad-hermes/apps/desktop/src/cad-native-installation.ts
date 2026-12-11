/** Resolve CAD bridge files installed with the signed desktop application. */
import { win32 } from 'node:path'
import { access, mkdir } from 'node:fs/promises'

export interface CadNativeInstallation {
  readonly pluginPath: string
  readonly bridgeRoot: string
  readonly publisherExecutable: string
  readonly initializeRoot: boolean
}

/** Resolve immutable bridge resources and a private per-user recovery directory. */
export async function resolveCadNativeInstallation(input: {
  readonly platform: NodeJS.Platform
  readonly packaged: boolean
  readonly resourcesPath: string
  readonly userData: string
  readonly executable: string
}): Promise<CadNativeInstallation> {
  if (input.platform !== 'win32') throw new Error('cad_windows_required')
  if (!input.packaged) throw new Error('cad_bridge_release_installation_required')
  if (![input.resourcesPath, input.userData, input.executable].every(win32.isAbsolute)) {
    throw new Error('cad_bridge_installation_paths_invalid')
  }
  const pluginPath = win32.join(input.resourcesPath, 'halv', 'cad-bridge', 'CadBridge.dll')
  try { await access(pluginPath) } catch { throw new Error('cad_bridge_release_resource_missing') }
  const bridgeRoot = win32.join(input.userData, 'cad-bridge')
  let initializeRoot = false
  try {
    await mkdir(bridgeRoot)
    initializeRoot = true
  } catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'EEXIST') {
      throw new Error('cad_bridge_private_root_unavailable', { cause: error })
    }
  }
  return {
    pluginPath,
    bridgeRoot,
    publisherExecutable: input.executable,
    initializeRoot,
  }
}
