import type { DesktopLocale, DesktopMessages } from './locale.ts'

export const CAD_PRODUCT = 'HALV CAD'
const translations = new WeakMap<DesktopMessages, DesktopMessages>()

const installFirst: Record<DesktopLocale['id'], string> = {
  'zh-CN': '请先安装 HALV CAD，再管理 halv 命令。',
  en: 'Install HALV CAD before managing the halv command.',
  ja: 'halv コマンドを管理するには、先に HALV CAD をインストールしてください。',
  es: 'Instala HALV CAD antes de gestionar el comando halv.',
  fr: 'Installez HALV CAD avant de gérer la commande halv.',
  de: 'Installieren Sie HALV CAD, bevor Sie den Befehl halv verwalten.',
  ru: 'Сначала установите HALV CAD, чтобы управлять командой halv.',
  pt: 'Instale o HALV CAD antes de gerenciar o comando halv.',
}

/** Apply the desktop identity to static copy before paths or other user data are inserted. */
export function cadLocale(locale: DesktopLocale): DesktopLocale {
  const cached = translations.get(locale.messages)
  if (cached) return { id: locale.id, messages: cached }
  const messages = { ...locale.messages }
  for (const key of Object.keys(messages) as (keyof DesktopMessages)[]) {
    messages[key] = messages[key]
      .replaceAll('DeepSeek Harness', CAD_PRODUCT)
      .replaceAll('Harness', CAD_PRODUCT)
      .replaceAll('DeepSeek', 'HALV')
      .replaceAll('DSH', CAD_PRODUCT)
      .replaceAll('dsh', 'halv')
  }
  messages.cliCommandInstallApp = installFirst[locale.id]
  if (locale.id === 'zh-CN') {
    messages.startupAddressInUse = '已有 HALV CAD 实例正在运行。请退出后重试。'
    messages.welcomeKeyDescription = '配置模型后即可使用 HALV CAD。'
  }
  translations.set(locale.messages, messages)
  return { id: locale.id, messages }
}

/** Keep the catalog's model key for routing and the variant suffix for selection. */
export function cadModelLabel(label: string): string {
  return label.replace(/\b(?:deep[\s-]*seek(?:[\s-]+harness)?|dsh)\b/giu, 'HALV')
}
