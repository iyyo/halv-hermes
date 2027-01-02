import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import extractZip from 'extract-zip'
import { downloadPrimaryRuntimeAsset } from '../../../scripts/primary-runtime/prepare.ts'

const release = 'https://github.com/LibreDWG/libredwg/releases/download/0.15/'
const binary = { name: 'libredwg-0.15-win64.zip', sha256: 'd1470a554df855d6adc6423e6e6dc564ff1ac64506d552c34816ce6b454e23da' }
const source = { name: 'libredwg-0.15.tar.xz', sha256: 'fa24ad4798fcb68ac3432bc6658f037a58d094bde764fa2ca32d86a25266b48d' }

export const cadOperationsDwgDigests = [binary.sha256, source.sha256]

export async function prepareCadOperationsDwg(runtime: string, cache: string): Promise<void> {
  const root = join(runtime, 'cad-operations-dwg')
  const [archive, correspondingSource] = await Promise.all([
    downloadPrimaryRuntimeAsset(new URL(binary.name, release).href, binary.sha256, cache),
    downloadPrimaryRuntimeAsset(new URL(source.name, release).href, source.sha256, cache),
  ])
  const stage = await mkdtemp(join(runtime, 'libredwg-stage-'))
  try {
    await extractZip(archive, { dir: stage })
    await mkdir(root, { recursive: true })
    for (const name of ['dwg2dxf.exe', 'dxf2dwg.exe', 'dwgread.exe', 'libredwg-0.dll', 'libiconv-2.dll', 'libpcre2-16-0.dll', 'libpcre2-8-0.dll', 'README.txt']) {
      await copyFile(join(stage, name), join(root, name))
    }
    await copyFile(correspondingSource, join(root, source.name))
  } finally {
    const resolved = await realpath(stage)
    if (dirname(resolved) === await realpath(runtime)) await rm(resolved, { recursive: true, force: true })
  }
}

export function smokeCadOperationsDwg(runtime: string, python: string): void {
  const root = join(runtime, 'cad-operations-dwg')
  const { SystemRoot, WINDIR, TEMP, TMP, USERPROFILE, LOCALAPPDATA, APPDATA } = process.env
  const env = { SystemRoot, WINDIR, TEMP, TMP, USERPROFILE, LOCALAPPDATA, APPDATA,
    LIBREDWG_BIN_DIR: root, CAD_DISABLE_USER_TOOLS: '1' }
  for (const tool of ['dwg2dxf', 'dxf2dwg', 'dwgread']) {
    const version = execFileSync(join(root, `${tool}.exe`), ['--version'], { encoding: 'utf8', timeout: 15_000, env })
    if (!version.includes(`${tool} 0.15`)) throw new Error(`CAD Operations: unexpected ${tool} version`)
  }
  const status = JSON.parse(execFileSync(python, ['-I', '-B', '-X', 'utf8', '-m', 'cad_skill_core', 'setup-dwg', '--check-only', '--json'],
    { encoding: 'utf8', env, timeout: 45_000 }))
  if (status.active_driver !== 'libredwg' || !status.import_ready || !status.export_ready) {
    throw new Error('CAD Operations: packaged DWG read and write are unavailable')
  }
  const work = mkdtempSync(join(tmpdir(), 'cad-dwg-smoke-'))
  try {
    const input = join(work, 'source.dxf')
    const dwg = join(work, 'drawing.dwg')
    const reopened = join(work, 'readback.dxf')
    const run = (...args: string[]) => execFileSync(python, ['-I', '-B', '-X', 'utf8', ...args],
      { encoding: 'utf8', env: { ...env, USERPROFILE: work, APPDATA: work, LOCALAPPDATA: work }, cwd: work, timeout: 45_000 })
    run('-c', [
      'import ezdxf, sys',
      'doc = ezdxf.new("R2013")',
      'doc.modelspace().add_line((1, 2), (13, 17))',
      'doc.modelspace().add_circle((7, 9), 3)',
      'doc.saveas(sys.argv[1])',
    ].join('\n'), input)
    const written = JSON.parse(run('-m', 'cad_skill_core', 'convert', input, '--output-dir', work, '--output-stem', 'drawing', '--timeout', '15', '--json'))
    const read = JSON.parse(run('-m', 'cad_skill_core', 'convert', dwg, '--output-dir', work, '--output-stem', 'readback', '--timeout', '15', '--json'))
    if (written.status !== 'succeeded' || written.roundtrip_verified !== true || read.status !== 'succeeded') {
      throw new Error('CAD Operations: packaged DWG conversion failed')
    }
    run('-c', [
      'import ezdxf, sys',
      'space = ezdxf.readfile(sys.argv[1]).modelspace()',
      'line, = space.query("LINE")',
      'circle, = space.query("CIRCLE")',
      'assert line.dxf.start.isclose((1, 2, 0)) and line.dxf.end.isclose((13, 17, 0))',
      'assert circle.dxf.center.isclose((7, 9, 0)) and circle.dxf.radius == 3',
    ].join('\n'), reopened)
  } finally {
    const resolved = realpathSync(work)
    if (dirname(resolved) === realpathSync(tmpdir())) rmSync(resolved, { recursive: true, force: true })
  }
}
