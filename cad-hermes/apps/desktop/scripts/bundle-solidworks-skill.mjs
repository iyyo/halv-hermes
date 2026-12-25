import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import extractZip from 'extract-zip'

// Official MIT-licensed skill release, including its scripts, references and license.
// https://github.com/wzyn20051216/solidworks-automation-skill/releases/tag/v2.2.0
const archive = fileURLToPath(new URL('../resources/SolidWorks-Automation-Skill-2.2.0.zip', import.meta.url))
const archiveSha256 = 'd9be3b3bcf10eefc2ed3e40ba1e5bb39468be6aa93849f718fc558d964821905'

/** @param {string} resourcesDirectory - Packaged Electron resources directory. */
export async function bundleSolidWorksSkill(resourcesDirectory) {
  const hash = createHash('sha256').update(await readFile(archive)).digest('hex')
  if (hash !== archiveSha256) throw new Error('desktop package: SolidWorks skill archive SHA-256 mismatch')
  await extractZip(archive, { dir: join(resourcesDirectory, 'halv', 'skills') })
}
