/** Package terminal launch scripts that reuse the installed Electron runtime. */

import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveDesktopProductName } from './desktop-release-environment.mjs'

/**
 * Copy the platform launcher into the application's public command directory.
 * @param destination - Physical runtime/cli directory prepared for the application.
 * @param platform - Target Desktop operating system.
 * @param env - Same product selection used by electron-builder.
 */
export function prepareDesktopCli(destination: string, platform: 'darwin' | 'win32', env: NodeJS.ProcessEnv = process.env): void {
  const name = platform === 'win32' ? 'dsh.cmd' : 'dsh'
  const template = join(import.meta.dirname, '..', 'cli', name)
  mkdirSync(join(destination, 'bin'), { recursive: true })
  const product = resolveDesktopProductName(env)
  if (platform === 'win32' && product.startsWith('HALV')) {
    // Resolve localized executable names under UTF-8, then restore the terminal before running the CLI.
    const launcher = readFileSync(template, 'utf8').replace('DeepSeek Harness.exe', '%HALV_EXE%')
    const lines = [
      'for /f "tokens=2 delims=:" %%P in (\'chcp\') do set "HALV_CP=%%P"',
      'chcp 65001 >nul',
      'set "HALV_EXE=' + product + '.exe"',
      'chcp %HALV_CP% >nul',
    ]
    const script = launcher.replace('set "ELECTRON_RUN_AS_NODE=1"', [...lines, 'set "ELECTRON_RUN_AS_NODE=1"'].join('\r\n'))
    writeFileSync(join(destination, 'bin', 'halv.cmd'), script)
    return
  }
  const command = join(destination, 'bin', name)
  copyFileSync(template, command)
  if (platform === 'darwin') chmodSync(command, 0o755)
}
