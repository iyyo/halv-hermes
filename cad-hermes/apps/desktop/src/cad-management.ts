/** Desktop-main connection to the CAD Hermes management API. */
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { logCadRequest } from './cad-request-log.ts'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { z } from 'zod'
import { CAD_PRODUCT } from './cad-brand.ts'

const execFileAsync = promisify(execFile)
let deviceFingerprint: Promise<string> | undefined
let activeKey: string | undefined
let managementOrigin: URL | undefined
const activationPath = '/cad/desktop/activate'

/** Credentials held by the Electron main process for authenticated remote execution channels. */
export interface CadManagementAccess {
  readonly origin: string
  readonly key: string
  readonly device: string
}

/** The server rejected the current activation code or device. */
export class CadActivationRejected extends Error {}
class CadManagementUnavailable extends Error {}

/**
 * Resolve the locally provisioned management origin.
 * @returns A trusted HTTPS origin, a loopback development origin, or no managed configuration.
 */
export function cadManagementOrigin(): URL | undefined {
  return managementOrigin
}

/** Partition local drafts by the verified desktop activation without exposing its credentials. */
export function feedbackDraftOwner() {
  if (!activeKey || !managementOrigin) return undefined
  return createHash('sha256').update('halv.feedback.v1\0').update(managementOrigin.origin).update('\0').update(activeKey).digest('hex')
}

/** Return the active desktop credential for the private Host IPC handoff. */
export async function cadManagementAccess(): Promise<CadManagementAccess> {
  if (!activeKey || managementOrigin === undefined) throw new CadActivationRejected(`请先激活 ${CAD_PRODUCT}`)
  return { origin: managementOrigin.origin, key: activeKey, device: await readWindowsDeviceFingerprint() }
}

function resolveOrigin(value: unknown, packaged: boolean): URL {
  if (typeof value !== 'string' || !value) throw new Error(`未配置 ${CAD_PRODUCT} 管理服务地址`)
  const url = new URL(value)
  const local = !packaged && url.protocol === 'http:' && url.hostname === '127.0.0.1'
  if ((!local && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('CAD Hermes management requires an HTTPS origin or a loopback development origin')
  }
  return url
}

/**
 * Request desktop data without forwarding credentials to a redirected URL.
 * @param origin - The locally configured management origin.
 * @param path - The management API path selected by the desktop main process.
 * @param options - Chat request body and cancellation signal when forwarding inference.
 * @returns A successful catalog response or the inference response with its original status.
 */
export async function requestCadManagement(origin: URL, path: string, options?: CadWriteOptions): Promise<Response> {
  if (!activeKey) throw new CadActivationRejected('请先激活 CAD Hermes')
  return requestWithKey(origin, path, activeKey, options)
}

type CadWriteOptions = { body: string; signal: AbortSignal; method?: 'PUT' }

async function requestWithKey(origin: URL, path: string, key: string, options?: CadWriteOptions): Promise<Response> {
  if (!/^cad_[A-Za-z0-9_-]{43}$/.test(key)) throw new CadActivationRejected('激活码格式无效')
  const device = await readWindowsDeviceFingerprint()
  const requestId = randomUUID()
  const method = options?.method ?? (path === activationPath || options ? 'POST' : 'GET')
  const metadata = { requestId, method, path: new URL(path, origin).pathname }
  const start = performance.now()
  logCadRequest('request_start', metadata)
  let response: Response
  try {
    response = await fetch(new URL(path, origin), {
      method,
      headers: { 'x-request-id': requestId, 'x-cad-desktop-key': key, 'x-cad-desktop-device': device,
        ...(options ? { 'content-type': 'application/json' } : {}) },
      ...(options ? { body: options.body } : {}),
      redirect: 'error',
      signal: options?.signal ?? AbortSignal.timeout(10_000),
    })
  } catch (error) {
    logCadRequest('request_failed', { ...metadata, durationMs: Math.round(performance.now() - start),
      errorType: error instanceof Error ? error.name : 'unknown' })
    throw error
  }
  logCadRequest('response_headers', { ...metadata, status: response.status, durationMs: Math.round(performance.now() - start) })
  if (options) return response
  if (response.status === 401) throw new CadActivationRejected('激活码无效、已停用、已过期或已绑定其他设备')
  if (response.status >= 500 || response.status === 429) throw new CadManagementUnavailable()
  if (!response.ok) throw new Error(`CAD Hermes management request failed (HTTP ${response.status})`)
  return response
}

/** Gets a stable Windows installation identity for single-device license binding. */
async function readWindowsDeviceFingerprint(): Promise<string> {
  if (process.platform !== 'win32') throw new Error('CAD Hermes activation is available on Windows only')
  deviceFingerprint ??= execFileAsync('reg.exe', [
    'query', ['HKLM', 'SOFTWARE', 'Microsoft', 'Cryptography'].join('\\'), '/v', 'MachineGuid',
  ]).then(({ stdout }) => {
    const machineGuid = stdout.match(/MachineGuid\s+REG_SZ\s+([A-Fa-f0-9-]+)/)?.[1]
    if (!machineGuid) throw new Error('Windows machine identity is unavailable')
    return createHash('sha256').update('cad-hermes:' + machineGuid.toLowerCase()).digest('hex')
  }).catch((error: unknown) => {
    deviceFingerprint = undefined
    throw error
  })
  return deviceFingerprint
}

async function verifyKey(origin: URL, path: string, key: string): Promise<void> {
  const response = await requestWithKey(origin, path, key)
  const access = z.object({ code: z.literal(200), data: z.object({ authorized: z.literal(true) }) })
  if (!access.safeParse(await response.json()).success) {
    throw new Error('CAD Hermes management did not authorize this desktop')
  }
}

/** Verify the saved credential or ask for activation before opening the workspace. */
export async function authorizeCadDesktop(prompt: (activate: (key: string) => Promise<void>, message: string,
  retry?: () => Promise<void>) => Promise<boolean>): Promise<boolean> {
  const { app, safeStorage } = await import('electron')
  const manifest: unknown = app.isPackaged ? JSON.parse(await readFile(join(app.getAppPath(), 'package.json'), 'utf8')) : undefined
  const localInstaller = typeof manifest === 'object' && manifest !== null &&
    'cadHermesLocalInstaller' in manifest && manifest.cadHermesLocalInstaller === true
  const packagedOrigin = typeof manifest === 'object' && manifest !== null && 'cadHermesManagementOrigin' in manifest
    ? manifest.cadHermesManagementOrigin : undefined
  const configuredOrigin = app.isPackaged && !localInstaller
    ? packagedOrigin : process.env.CAD_HERMES_ADMIN_URL ?? 'http://127.0.0.1:8080'
  const origin = resolveOrigin(configuredOrigin, app.isPackaged && !localInstaller)
  if (localInstaller && origin.hostname !== '127.0.0.1') {
    throw new Error('The HALV CAD local installer requires a loopback management origin')
  }
  managementOrigin = origin
  const keyFile = app.isPackaged ? undefined : process.env.CAD_HERMES_KEY_FILE
  if (keyFile) {
    const key = (await readFile(keyFile, 'utf8')).trim()
    await verifyKey(origin, activationPath, key)
    activeKey = key
    return true
  }
  const file = join(app.getPath('userData'), 'cad-activation.bin')
  let message = ''
  let retry: (() => Promise<void>) | undefined
  try {
    const encrypted = await readFile(file)
    let key: string | undefined
    try {
      key = safeStorage.decryptString(encrypted)
    } catch (error) {
      if (!(error instanceof Error)) throw error
      message = '无法读取此设备保存的激活码，请重新输入。'
    }
    if (key !== undefined) {
      const savedKey = key
      retry = async () => {
        await verifyKey(origin, '/cad/desktop/access', savedKey)
        activeKey = savedKey
      }
      await retry()
      return true
    }
  } catch (error) {
    if (error instanceof CadActivationRejected) { message = error.message; retry = undefined }
    else if (error instanceof CadManagementUnavailable || (error instanceof DOMException && error.name === 'TimeoutError') ||
      (error instanceof TypeError && error.cause instanceof Error)) {
      message = `无法连接 ${CAD_PRODUCT} 管理服务。请检查连接后重试。`
    }
    else if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
  }
  const activate = async (key: string): Promise<void> => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows 凭据加密不可用')
    await verifyKey(origin, activationPath, key)
    await writeFile(file + '.tmp', safeStorage.encryptString(key))
    await rename(file + '.tmp', file)
    activeKey = key
  }
  return retry ? prompt(activate, message, retry) : prompt(activate, message)
}
