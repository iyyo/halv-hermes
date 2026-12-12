/**
 * The selection of the host a Session's tool calls run on, exposed to other Host plugins. The switch style
 * reads the same selection, whether the model recorded it with `change_host` or a Host plugin recorded it here.
 * @module
 */
import { Service, type Context } from '@deepseek-ai/cordis';
import type { EnvironmentRegistry } from '@deepseek-ai/dsh-environment';
import { HarnessError } from '@deepseek-ai/dsh-llm';
import type { Session } from '@deepseek-ai/dsh-session';
import type { WorkingDirectoryService } from '@deepseek-ai/dsh-working-directory';
import type { EnvironmentAliases } from './aliases.ts';
import type { DirectoryRunner } from './change-host.ts';
import type { EnvironmentSelection } from './selection.ts';
declare module '@deepseek-ai/cordis' {
    interface Context {
        toolEnvironments: ToolEnvironmentService;
    }
}
/** One host a Session's tool calls can run on. */
export interface ToolEnvironmentHost {
    /** Name to pass to {@link ToolEnvironmentService.set}: a registered environment's handle, or the local alias. */
    readonly handle: string;
    /** User-facing name. */
    readonly displayName: string;
    /** Whether this is the machine dsh runs on, which always uses the Session's working directory. */
    readonly local: boolean;
    /**
     * Platform of the host, such as `darwin`; given for the local host only, because another host's platform
     * would need a connection.
     */
    readonly platform?: string;
}
/** The host a Session's tool calls run on. */
export interface ToolEnvironmentSelection {
    /** Environment handle, as {@link ToolEnvironmentHost.handle} gives it. */
    readonly host: string;
    /** Absolute directory in that environment that relative paths resolve against. */
    readonly cwd: string;
}
/** A caller named a host or directory a Session's tool calls cannot use. */
export declare class ToolEnvironmentSelectionError extends HarnessError {
    /** @param message - the refused host or directory and how to correct it. */
    constructor(message: string);
}
/** Reads and records the host a Session's tool calls run on. */
export declare class ToolEnvironmentService extends Service {
    private readonly environments;
    private readonly aliases;
    private readonly store;
    private readonly workingDirectory;
    private readonly resolve;
    private readonly lifetime;
    /**
     * @param ctx - context owning the service registration.
     * @param environments - registry of the non-local hosts.
     * @param aliases - names of the hosts.
     * @param store - the per-Session selection every switch-style call reads.
     * @param workingDirectory - the Session's local directory, which a selection keeps.
     * @param resolve - remote directory check of the host a selection names.
     */
    constructor(ctx: Context, environments: Pick<EnvironmentRegistry, 'handle'>, aliases: EnvironmentAliases, store: EnvironmentSelection, workingDirectory: Pick<WorkingDirectoryService, 'get'>, resolve: DirectoryRunner);
    /**
     * List the hosts a Session's tool calls can run on, as configured right now.
     * @returns the local host first, then the registered environments in registration order.
     * @throws EnvironmentAliasConflictError when a registered environment handle equals the local alias.
     */
    hosts(): readonly ToolEnvironmentHost[];
    /**
     * Read the host one Session's following tool calls run on.
     * @param session - Session whose selection is read.
     * @returns the selected host and directory, or undefined while the local host is selected.
     */
    selectionOf(session: Session): ToolEnvironmentSelection | undefined;
    /**
     * Record the host one Session's following tool calls run on. The switch style reads it for every call prepared
     * afterwards, so a Host plugin can select a host for a new Session; the Session's local working directory is kept.
     * @param session - Session whose selection changes.
     * @param target - host and absolute directory in it, or undefined to select the local host.
     * @returns the committed selection, or undefined for the local host.
     * @throws WorktreeSessionError when the Session has used the worktree plugin, whose checkouts are local directories.
     * @throws ToolEnvironmentSelectionError when the host is the local one, the directory is not absolute, or the
     *   host reports no such directory.
     * @throws EnvironmentAliasConflictError when a registered environment handle equals the local alias.
     * @throws the caller's abort reason.
     */
    set(session: Session, target: ToolEnvironmentSelection | undefined): Promise<ToolEnvironmentSelection | undefined>;
}
//# sourceMappingURL=service.d.ts.map