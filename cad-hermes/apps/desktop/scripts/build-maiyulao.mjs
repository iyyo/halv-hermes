/** Compile the vendored CAD business engine for the current desktop platform. */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../../native/maiyulao-cad/rust/cadpeek_rs')
const suffix = process.platform === 'win32' ? '.exe' : ''
const cargoBin = join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'bin')
const rustupCargo = join(cargoBin, 'cargo' + suffix)
const cargo = existsSync(rustupCargo) ? rustupCargo : 'cargo'
const target = join(root, 'target')
execFileSync(cargo, [
  'build', '--locked', '--profile', 'ci', '--target-dir', target,
  '--no-default-features', '--features', 'cli', '--bin', 'maiyulao-cad',
], { cwd: root, stdio: 'inherit', windowsHide: true })

const executable = join(target, 'ci', 'maiyulao-cad' + suffix)
execFileSync(executable, ['--version'], { stdio: 'inherit', windowsHide: true })
