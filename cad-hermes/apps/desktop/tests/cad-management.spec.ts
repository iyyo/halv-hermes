import { assert, expect, it, vi } from 'vitest'
import { rename, writeFile } from 'node:fs/promises'

const desktop = vi.hoisted(() => ({
  packaged: false,
  readFile: vi.fn(),
  decryptString: vi.fn(),
  encryptString: vi.fn(),
  execFile: vi.fn((_file: string, _args: string[], callback: (error: null, result: { stdout: string }) => void) => {
    callback(null, { stdout: 'MachineGuid REG_SZ 1234-abcd' })
  }),
}))

vi.mock('electron', () => ({
  app: { get isPackaged() { return desktop.packaged }, getPath: () => '/desktop-profile', getAppPath: () => '/desktop-app' },
  safeStorage: { decryptString: desktop.decryptString, encryptString: desktop.encryptString, isEncryptionAvailable: () => true },
}))
vi.mock('node:fs/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs/promises')>(), readFile: desktop.readFile, rename: vi.fn(), writeFile: vi.fn(),
}))
vi.mock('node:child_process', () => ({ execFile: desktop.execFile }))

it('uses a loopback override for the local installer and rejects other hosts', async () => {
  vi.resetModules()
  desktop.packaged = true
  vi.stubEnv('CAD_HERMES_KEY_FILE', undefined)
  vi.stubEnv('CAD_HERMES_ADMIN_URL', 'http://127.0.0.1:18085')
  desktop.readFile.mockResolvedValueOnce(Buffer.from(JSON.stringify({ cadHermesLocalInstaller: true })))
  desktop.readFile.mockRejectedValueOnce(Object.assign(new Error('Missing activation'), { code: 'ENOENT' }))
  const key = `cad_${'f'.repeat(43)}`
  desktop.encryptString.mockReturnValueOnce(Buffer.from('fixture'))
  const fetch = vi.fn().mockResolvedValue(Response.json({ code: 200, data: { authorized: true } }))
  vi.stubGlobal('fetch', fetch)
  try {
    const { authorizeCadDesktop } = await import('../src/cad-management.ts')
    expect(await authorizeCadDesktop(async activate => { await activate(key); return true })).toBe(true)
    expect(String(fetch.mock.calls[0]?.[0])).toBe('http://127.0.0.1:18085/cad/desktop/activate')
    vi.resetModules()
    vi.stubEnv('CAD_HERMES_ADMIN_URL', 'https://admin.example.com')
    desktop.readFile.mockResolvedValueOnce(Buffer.from(JSON.stringify({ cadHermesLocalInstaller: true })))
    const remote = await import('../src/cad-management.ts')
    await expect(remote.authorizeCadDesktop(vi.fn())).rejects.toThrow('loopback management origin')
    expect(fetch).toHaveBeenCalledOnce()
  } finally {
    desktop.packaged = false
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  }
})

it('persists the first authorized activation before opening the desktop', async () => {
  vi.stubGlobal('process', { ...process, platform: 'win32' })
  vi.stubEnv('CAD_HERMES_KEY_FILE', undefined)
  vi.stubEnv('CAD_HERMES_ADMIN_URL', 'http://127.0.0.1:8080')
  const key = `cad_${'b'.repeat(43)}`
  const encrypted = Buffer.from('encrypted activation fixture')
  desktop.readFile.mockRejectedValueOnce(Object.assign(new Error('Missing activation'), { code: 'ENOENT' }))
  desktop.encryptString.mockReturnValueOnce(encrypted)
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ code: 200, data: { authorized: true } }))
  vi.stubGlobal('fetch', fetch)
  try {
    const { authorizeCadDesktop } = await import('../src/cad-management.ts')
    expect(await authorizeCadDesktop(async activate => { await activate(key); return true })).toBe(true)
    expect(fetch.mock.calls[0]?.[0].pathname).toBe('/cad/desktop/activate')
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', headers: { 'x-cad-desktop-key': key } })
    expect(desktop.encryptString).toHaveBeenCalledWith(key)
    expect(writeFile).toHaveBeenCalledWith(expect.stringMatching(/cad-activation\.bin\.tmp$/), encrypted)
    expect(rename).toHaveBeenCalledWith(expect.stringMatching(/cad-activation\.bin\.tmp$/), expect.stringMatching(/cad-activation\.bin$/))
  } finally {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  }
})

it('uses the newly activated credential to load models and forward the first streaming reply', async () => {
  vi.resetModules()
  vi.stubGlobal('process', { ...process, platform: 'win32' })
  vi.stubEnv('CAD_HERMES_KEY_FILE', undefined)
  vi.stubEnv('CAD_HERMES_ADMIN_URL', 'http://127.0.0.1:8080')
  const key = `cad_${'d'.repeat(43)}`
  const reply = 'data: {"choices":[{"delta":{"content":"first reply"}}]}\n\ndata: [DONE]\n\n'
  desktop.readFile.mockRejectedValueOnce(Object.assign(new Error('Missing activation'), { code: 'ENOENT' }))
  desktop.encryptString.mockReturnValueOnce(Buffer.from('fixture'))
  const localFetch = globalThis.fetch
  const managementFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ code: 200, data: { authorized: true } }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: [{ modelKey: 'managed', displayName: 'Managed model' }] }))
    .mockResolvedValueOnce(new Response(reply, { headers: { 'content-type': 'text/event-stream' } }))
  vi.stubGlobal('fetch', managementFetch)
  try {
    const { authorizeCadDesktop, cadManagementOrigin } = await import('../src/cad-management.ts')
    const { startCadModelProvider } = await import('../src/cad-model-provider.ts')
    expect(await authorizeCadDesktop(async activate => { await activate(key); return true })).toBe(true)
    const origin = cadManagementOrigin()
    if (!origin) throw new Error('Missing management origin')
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    vi.mocked(writeFile).mockImplementationOnce(fs.writeFile)
    const provider = await startCadModelProvider(origin)
    assert(provider !== undefined)
    try {
      const [adapter, selection] = JSON.parse(await fs.readFile(provider.environment.HALV_DESKTOP_MODEL_PATCH, 'utf8'))
      expect(selection.config.model).toBe('managed')
      const response = await localFetch(`${adapter.config.providers['halv-managed'].baseURL}/chat/completions`, {
        method: 'POST', headers: { authorization: `Bearer ${provider.environment.HALV_DESKTOP_MODEL_TOKEN}` },
        body: JSON.stringify({ model: 'managed', stream: true, messages: [{ role: 'user', content: 'hello' }] }),
      })
      expect(await response.text()).toBe(reply)
      expect(managementFetch.mock.calls.map(([url]) => String(url))).toEqual([
        `${origin.origin}/cad/desktop/activate`, `${origin.origin}/cad/desktop/models`, `${origin.origin}/cad/desktop/v1/chat/completions`,
      ])
      expect(managementFetch.mock.calls.every(([, options]) => new Headers(options?.headers).get('x-cad-desktop-key') === key)).toBe(true)
    } finally {
      await provider.dispose()
    }
  } finally {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  }
})

it('revalidates the saved activation before retrieving the model catalog', async () => {
  vi.stubGlobal('process', { ...process, platform: 'win32' })
  vi.stubEnv('CAD_HERMES_KEY_FILE', undefined)
  vi.stubEnv('CAD_HERMES_ADMIN_URL', 'http://127.0.0.1:8080')
  const key = `cad_${'a'.repeat(43)}`
  desktop.readFile.mockResolvedValue(Buffer.from('encrypted'))
  desktop.decryptString.mockReturnValue(key)
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ code: 200, data: { authorized: true } }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: [] }))
  vi.stubGlobal('fetch', fetch)
  try {
    const { authorizeCadDesktop, cadManagementOrigin, requestCadManagement } = await import('../src/cad-management.ts')
    const prompt = vi.fn()
    expect(await authorizeCadDesktop(prompt)).toBe(true)
    expect(prompt).not.toHaveBeenCalled()
    const origin = cadManagementOrigin()
    if (origin === undefined) throw new Error('Missing management origin')
    const response = await requestCadManagement(origin, '/cad/desktop/models')
    expect(await response.json()).toEqual({ code: 200, data: [] })
    expect(fetch.mock.calls.map(([url]) => url.pathname)).toEqual(['/cad/desktop/access', '/cad/desktop/models'])
    for (const [, options] of fetch.mock.calls) {
      expect(options).toMatchObject({ redirect: 'error', headers: {
        'x-cad-desktop-key': key, 'x-cad-desktop-device': expect.stringMatching(/^[a-f0-9]{64}$/),
      } })
    }
  } finally {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  }
})

it('retries a transient device identification failure without reopening the activation window', async () => {
  vi.resetModules()
  vi.stubGlobal('process', { ...process, platform: 'win32' })
  vi.stubEnv('CAD_HERMES_KEY_FILE', undefined)
  vi.stubEnv('CAD_HERMES_ADMIN_URL', 'http://127.0.0.1:8080')
  const key = `cad_${'c'.repeat(43)}`
  desktop.readFile.mockRejectedValueOnce(Object.assign(new Error('Missing activation'), { code: 'ENOENT' }))
  desktop.execFile.mockImplementationOnce((_file, _args, callback) => callback(null, { stdout: '' }))
  desktop.encryptString.mockReturnValueOnce(Buffer.from('fixture'))
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ code: 200, data: { authorized: true } }))
  vi.stubGlobal('fetch', fetch)
  try {
    const { authorizeCadDesktop } = await import('../src/cad-management.ts')
    const prompt = vi.fn<Parameters<typeof authorizeCadDesktop>[0]>().mockImplementation(async activate => {
      await expect(activate(key)).rejects.toThrow('Windows machine identity is unavailable')
      expect(fetch).not.toHaveBeenCalled()
      await activate(key)
      return true
    })
    expect(await authorizeCadDesktop(prompt)).toBe(true)
    expect(prompt).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledOnce()
  } finally {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  }
})

it('opens activation when the saved code cannot be decrypted', async () => {
  vi.stubEnv('CAD_HERMES_KEY_FILE', undefined)
  vi.stubEnv('CAD_HERMES_ADMIN_URL', 'http://127.0.0.1:8080')
  desktop.readFile.mockResolvedValue(Buffer.from('unreadable'))
  desktop.decryptString.mockImplementationOnce(() => { throw new Error('Decryption failed') })
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  try {
    const { authorizeCadDesktop } = await import('../src/cad-management.ts')
    const prompt = vi.fn().mockResolvedValue(false)
    expect(await authorizeCadDesktop(prompt)).toBe(false)
    expect(prompt).toHaveBeenCalledWith(expect.any(Function), '无法读取此设备保存的激活码，请重新输入。')
    expect(fetch).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  }
})

it('retries the saved code when access verification times out', async () => {
  vi.stubGlobal('process', { ...process, platform: 'win32' })
  vi.stubEnv('CAD_HERMES_KEY_FILE', undefined)
  vi.stubEnv('CAD_HERMES_ADMIN_URL', 'http://127.0.0.1:8080')
  desktop.readFile.mockResolvedValue(Buffer.from('encrypted'))
  desktop.decryptString.mockReturnValue(`cad_${'a'.repeat(43)}`)
  const fetch = vi.fn().mockRejectedValueOnce(new DOMException('Verification timed out', 'TimeoutError'))
    .mockResolvedValueOnce(Response.json({ code: 200, data: { authorized: true } }))
  vi.stubGlobal('fetch', fetch)
  try {
    const { authorizeCadDesktop } = await import('../src/cad-management.ts')
    const prompt = vi.fn(async (_activate, _message, retry?: () => Promise<void>) => {
      await retry?.()
      return true
    })
    expect(await authorizeCadDesktop(prompt)).toBe(true)
    expect(prompt).toHaveBeenCalledWith(expect.any(Function), '无法连接 HALV CAD 管理服务。请检查连接后重试。', expect.any(Function))
    expect(fetch.mock.calls[0]?.[0].pathname).toBe('/cad/desktop/access')
    expect(fetch.mock.calls[1]?.[0].pathname).toBe('/cad/desktop/access')
  } finally {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  }
})
