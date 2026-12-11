/** Import a conversation attachment into the selected execution environment. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { EnvironmentFiles } from '@deepseek-ai/dsh-fs-env'
import { remoteSandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import { defineTool, EnvironmentUnavailableError, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-sandbox-policy'

/** @param ctx - Desktop Host with the attachment store and tool registry. */
export function registerAttachmentImport(ctx: Context): void {
  ctx.inject(['environments', 'attachments', 'tools'], scope => {
    const { environments, attachments } = scope
    const files = new EnvironmentFiles(environments)
    scope.effect(() => scope.tools.register(defineTool({
      name: 'halv_import_attachment',
      description: 'Copy a file uploaded in this conversation into the selected execution workspace and return its path. Use this before reading an attachment with file tools in a separate execution environment.',
      environment: 'bound',
      parameters: {
        name: { type: 'string', required: true, description: 'Exact filename shown in the uploaded file handle.' },
        digest: { type: 'string', required: true, description: 'The eight hexadecimal characters after sha256 in the file handle.' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, path) => [{ type: 'text', text: path }],
      },
      async execute({ name, digest }, { agent, environment, signal }) {
        if (!agent || !environment) throw new ToolContextUnavailableError('Attachment import requires a selected execution environment.')
        if (!/^[a-f0-9]{8}$/u.test(digest)) throw new ToolArgsError(['Use the eight-character SHA-256 prefix from the attachment handle.'])
        const { session } = agent
        const matches = new Map<string, FileAttachmentRef>()
        // The session log limits the import to files explicitly uploaded to this conversation.
        for (const event of session.snapshotEvents()) {
          if (event.type !== 'user/message' && event.type !== 'agent/inbox/spliced') continue
          const messages = event.type === 'user/message' ? [event.data] : event.data.inserted
          for (const message of messages) {
            for (const block of message.content) {
              if (block.type !== 'file' || block.attachment.name !== name || !block.attachment.attachmentId.startsWith(`sha256:${digest}`)) continue
              matches.set(block.attachment.attachmentId, block.attachment)
            }
          }
        }
        const ref = matches.values().next().value
        if (matches.size !== 1 || !ref) throw new ToolArgsError(['The filename and digest must identify one attachment in this conversation.'])
        const policy = agent.ctx.get('sandboxPolicy')?.resolve({ session })
        if (!policy || policy.mode === 'read-only') throw new ToolContextUnavailableError('Attachment import requires a writable workspace.')
        const capacity = Math.floor((environments.limits.maxMessageBytes - 4096) / 2)
        if (ref.bytes > capacity) throw new ToolArgsError(['The attachment exceeds the execution environment transfer limit.'])
        const chunks: Uint8Array[] = []
        for await (const chunk of attachments.readFileStream(ref, signal)) chunks.push(chunk)
        const handle = environments.handle(environment.id)
        if (!handle) throw new EnvironmentUnavailableError(environment.id)
        const cwd = environment.cwd ?? (await environments.capabilities(handle, { signal })).cwd
        const sandbox = await remoteSandboxPolicy(policy, cwd, async () => cwd)
        const fs = files.files(handle)
        const extension = /\.[a-z0-9]{1,12}$/iu.exec(ref.name)?.[0] ?? ''
        const target = await fs.resolve(`attachment-${randomUUID()}${extension}`, { cwd, signal })
        await fs.writeBytes(target, Buffer.concat(chunks), { kind: 'createIfAbsent' }, signal, sandbox)
        return fs.processPath(target)
      },
    })), 'HALV attachment import')
  })
}
