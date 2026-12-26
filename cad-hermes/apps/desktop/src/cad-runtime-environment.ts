/** Discover the locally installed CAD runtime for launches from desktop shortcuts. */
import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

/** Fill missing CAD executable settings from the user's OmniCAD installation. */
export function configureCadRuntimeEnvironment(environment: NodeJS.ProcessEnv): void {
  const local = environment.LOCALAPPDATA
  if (!local || !isAbsolute(local)) return
  const root = join(local, 'OmniCAD')
  const executables = {
    HALV_CAD_PYTHON: join(root, '.venv', 'Scripts', 'python.exe'),
    HALV_CAD_DXF2DWG: join(root, 'libredwg', 'dxf2dwg.exe'),
    HALV_CAD_DWGREAD: join(root, 'libredwg', 'dwgread.exe'),
  }
  for (const [key, path] of Object.entries(executables)) {
    if (!environment[key] && existsSync(path)) environment[key] = path
  }
}
