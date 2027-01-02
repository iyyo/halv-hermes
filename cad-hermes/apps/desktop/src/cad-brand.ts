import type { DesktopLocale, DesktopMessages } from './locale.ts'

export const CAD_PRODUCT = '简栈 CAD'
export const CAD_LOGO = 'jianzhan-logo.png'

const translations = new WeakMap<DesktopMessages, DesktopMessages>()

const installFirst: Record<DesktopLocale['id'], string> = {
  'zh-CN': `请先安装 ${CAD_PRODUCT}，再管理 halv 命令。`,
  en: `Install ${CAD_PRODUCT} before managing the halv command.`,
  ja: `halv コマンドを管理するには、先に ${CAD_PRODUCT} をインストールしてください。`,
  es: `Instala ${CAD_PRODUCT} antes de gestionar el comando halv.`,
  fr: `Installez ${CAD_PRODUCT} avant de gérer la commande halv.`,
  de: `Installieren Sie ${CAD_PRODUCT}, bevor Sie den Befehl halv verwalten.`,
  ru: `Сначала установите ${CAD_PRODUCT}, чтобы управлять командой halv.`,
  pt: `Instale o ${CAD_PRODUCT} antes de gerenciar o comando halv.`,
}

/** Apply the desktop identity to static copy before paths or other user data are inserted. */
export function cadLocale(locale: DesktopLocale): DesktopLocale {
  const cached = translations.get(locale.messages)
  if (cached) return { id: locale.id, messages: cached }
  const messages = { ...locale.messages }
  for (const key of Object.keys(messages) as (keyof DesktopMessages)[]) {
    messages[key] = messages[key]
      .replaceAll('HALV CAD', CAD_PRODUCT)
      .replaceAll('DeepSeek Harness', CAD_PRODUCT)
      .replaceAll('Harness', CAD_PRODUCT)
      .replaceAll('DeepSeek', 'HALV')
      .replaceAll('DSH', CAD_PRODUCT)
      .replaceAll('dsh', 'halv')
  }
  messages.cliCommandInstallApp = installFirst[locale.id]
  if (locale.id === 'zh-CN') {
    messages.startupAddressInUse = `已有 ${CAD_PRODUCT} 实例正在运行。请退出后重试。`
    messages.welcomeKeyDescription = `配置模型后即可使用 ${CAD_PRODUCT}。`
  }
  translations.set(locale.messages, messages)
  return { id: locale.id, messages }
}

/** Keep the catalog's model key for routing and the variant suffix for selection. */
export function cadModelLabel(label: string): string {
  return label.replace(/\b(?:deep[\s-]*seek(?:[\s-]+harness)?|dsh)\b/giu, 'HALV')
}
