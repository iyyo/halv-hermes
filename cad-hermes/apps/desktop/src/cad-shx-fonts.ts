import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import { promisify } from 'node:util'

/** Resolve missing fonts from registered local AutoCAD installations. */
export async function restoreMissingWindowsShx(home: string, missing: unknown): Promise<boolean> {
  if (process.platform !== 'win32' || !Array.isArray(missing) || !process.env.SystemRoot) return false
  const names = missing.filter((name): name is string => typeof name === 'string' && /^[a-z0-9_-]+(?:\.shx)?$/i.test(name))
  if (!names.length) return false
  let locations: string[]
  try {
    const { stdout } = await promisify(execFile)(win32.join(process.env.SystemRoot, 'System32', 'reg.exe'),
      ['query', 'HKLM\\SOFTWARE\\Autodesk\\AutoCAD', '/s', '/v', 'AcadLocation', '/reg:64'],
      { windowsHide: true, timeout: 5000, maxBuffer: 128 * 1024 })
    locations = Array.from(stdout.matchAll(/^\s*AcadLocation\s+REG_SZ\s+([A-Za-z]:\\[^\r\n]+)/gm), row => row[1]!.trim())
  } catch {
    return false
  }
  const destination = join(home, '.local', 'share', 'cadpeek', 'shx')
  await mkdir(destination, { recursive: true }).catch(() => undefined)
  let restored = false
  for (const name of new Set(names)) {
    const filename = name.toLowerCase().endsWith('.shx') ? name : name + '.shx'
    for (const location of locations) {
      if (await copyFile(join(location, 'Fonts', filename), join(destination, filename), constants.COPYFILE_EXCL)
        .then(() => true, error => error.code === 'EEXIST')) {
        restored = true
        break
      }
    }
  }
  return restored
}
