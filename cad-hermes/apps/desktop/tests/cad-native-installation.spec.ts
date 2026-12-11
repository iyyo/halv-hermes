import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { resolveCadNativeInstallation } from '../src/cad-native-installation.ts'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'cad-native-installation-'))
  roots.push(root)
  const resourcesPath = join(root, 'resources')
  const userData = join(root, 'user-data')
  await mkdir(join(resourcesPath, 'halv', 'cad-bridge'), { recursive: true })
  await mkdir(userData)
  await writeFile(join(resourcesPath, 'halv', 'cad-bridge', 'CadBridge.dll'), 'signed fixture')
  return { resourcesPath, userData, executable: join(root, 'Desktop.exe') }
}

it('resolves the packaged bridge and creates a per-user root for first launch', async () => {
  const input = await fixture()
  await expect(resolveCadNativeInstallation({ platform: 'win32', packaged: true, ...input })).resolves.toMatchObject({
    pluginPath: join(input.resourcesPath, 'halv', 'cad-bridge', 'CadBridge.dll'),
    bridgeRoot: join(input.userData, 'cad-bridge'),
    publisherExecutable: input.executable,
    initializeRoot: true,
  })
  await expect(resolveCadNativeInstallation({ platform: 'win32', packaged: true, ...input })).resolves.toMatchObject({
    initializeRoot: false,
  })
})

it('keeps CAD unavailable with a visible error when the packaged bridge is missing', async () => {
  const input = await fixture()
  await rm(join(input.resourcesPath, 'halv', 'cad-bridge', 'CadBridge.dll'))
  await expect(resolveCadNativeInstallation({ platform: 'win32', packaged: true, ...input }))
    .rejects.toThrow('cad_bridge_release_resource_missing')
})

it('requires a packaged Windows installation', async () => {
  const input = await fixture()
  await expect(resolveCadNativeInstallation({ platform: 'win32', packaged: false, ...input }))
    .rejects.toThrow('cad_bridge_release_installation_required')
})
