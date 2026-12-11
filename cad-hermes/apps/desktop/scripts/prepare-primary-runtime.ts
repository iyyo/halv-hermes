/** Desktop resource locations and signing-aware verification for the shared runtime builder. */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { downloadPrimaryRuntimeAsset, preparePrimaryRuntime as preparePayload, smokePrimaryRuntime as smokePayload, unpackPrimaryRuntimeWheel } from '../../../scripts/primary-runtime/prepare.ts'
import { parsePrimaryRuntime, workspaceDependencyPaths } from '../../../packages/skill/tool-workspace-dependencies/src/index.ts'
import { resolveDesktopBuildTarget, resolveDesktopTargetBuildPaths } from './desktop-build-paths.mjs'
import { scrubWindowsSigningEnvironment } from './windows-sign.mjs'

const cadWheels = [
  ['https://github.com/Haruhi764/OmniCAD-Skill/releases/download/v1.3.0/omnicad_skill-1.3.0-py3-none-any.whl', '4cd79520a341a1ed70aa17cfb916e79532fc464118370d8ec86076cf4e04ac5a'],
  ['https://files.pythonhosted.org/packages/15/70/20c5e40264bf395a0f605dc97c4971339d711867aee383f49f9d9da10e27/ezdxf-1.4.5-cp312-cp312-win_amd64.whl', 'ff7e9fe0e7367e6f07c99b894d03e362c5e3b94dea0760f1f1ecb5bfd8cccb5d'],
  ['https://files.pythonhosted.org/packages/43/ef/3575cacafe63d7d78b639e815bb3637cd0a66c6365efc5aed636a92cdb12/fonttools-4.69.1-py3-none-any.whl', '20e9dfac71694d9eeae48bb53c877bdf43b914794d69a769940728a1929cc835'],
  ['https://files.pythonhosted.org/packages/38/bb/d215ee7c73b61497b28a5503f9f53523f294fcc936762b7caf90e0c1c2b5/pyparsing-3.3.3-py3-none-any.whl', 'ece8c00a69cf01b45d0b1dedabb469c90d8caf996d4fda40f147627a122849a4'],
] as const

/**
 * Prepare Desktop resources for its selected packaging target.
 * @param options - Signed Windows packaging defers execution until its supervised signing stage.
 * @returns Resolves after preparation and, unless deferred, native-target execution checks.
 */
export async function preparePrimaryRuntime(options: { deferSmoke?: boolean } = {}): Promise<void> {
  const paths = resolveDesktopTargetBuildPaths()
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
  const target = resolveDesktopBuildTarget()
  const root = join(paths.runtime, 'primary-runtime')
  await preparePayload({ target, output: paths.runtime, cache: paths.downloads, version })
  if (target === 'win-x64') {
    const manifest = parsePrimaryRuntime(JSON.parse(readFileSync(join(root, 'runtime.json'), 'utf8')))
    const { pythonPackages } = workspaceDependencyPaths(root, manifest)
    for (const [url, digest] of cadWheels) {
      await unpackPrimaryRuntimeWheel(await downloadPrimaryRuntimeAsset(url, digest, paths.downloads), pythonPackages)
    }
    const payloadDigest = createHash('sha256').update(JSON.stringify([manifest.payloadDigest, cadWheels])).digest('hex')
    writeFileSync(join(root, 'runtime.json'), `${JSON.stringify({
      ...manifest,
      payloadDigest,
      pythonPackages: { ...manifest.pythonPackages, 'omnicad-skill': '1.3.0', ezdxf: '1.4.5', fonttools: '4.69.1', pyparsing: '3.3.3' },
    }, undefined, 2)}\n`)
  }
  if (!options.deferSmoke) smokePrimaryRuntime(root)
}

/**
 * Verify Desktop's complete payload after preparation or platform signing.
 * @param root - Final payload directory, including any platform signatures.
 */
export function smokePrimaryRuntime(root: string): void {
  const manifest = parsePrimaryRuntime(JSON.parse(readFileSync(join(root, 'runtime.json'), 'utf8')))
  if (manifest.platform !== process.platform || manifest.arch !== process.arch) return
  if (Object.keys(manifest.pythonPackages).length === 0) throw new Error('primary runtime: missing Python distribution versions; prepare the payload before running its smoke checks.')
  const entries = workspaceDependencyPaths(root, manifest)
  if (entries.node === undefined || entries.pnpm === undefined) throw new Error('primary runtime: the Desktop payload must declare node and pnpm components.')
  smokePayload(root, scrubWindowsSigningEnvironment(process.env))
  if (manifest.platform === 'win32') {
    execFileSync(entries.python, ['-I', '-B', '-m', 'omnicad', '--help'], { stdio: 'ignore', timeout: 30_000 })
  }
}

if (import.meta.main) await preparePrimaryRuntime()
