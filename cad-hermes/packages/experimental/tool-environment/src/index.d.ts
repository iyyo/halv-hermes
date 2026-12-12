/**
 * Tool environments: selects an environment registry that offers the entries of the root a scope selects, native
 * tools or the PTC program entry, in the execution environments of `ctx.environments`. In the switch style, the
 * Session's recorded selection names the host and directory of its following calls, which `change_host` offers to
 * the model only when configured and a Host plugin may record through `ctx.toolEnvironments`; in the parameter
 * style, each call names its host in an optional argument; in the prefix style, each host receives prefixed
 * copies of the tools. Tools declaring `environment: 'bound'` run on the chosen host, and other tools fail there,
 * except `'explicit'` and `'independent'` tools. The registry offers whichever root the scope selects,
 * including one that loads or reloads later.
 * @module @deepseek-ai/dsh-tool-environment
 */
import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
export { EnvironmentAliasConflictError } from './aliases.ts';
export type { EnvironmentAlias } from './aliases.ts';
export { WorktreeSessionError } from './selection.ts';
export { ToolEnvironmentSelectionError, ToolEnvironmentService, type ToolEnvironmentHost, type ToolEnvironmentSelection, } from './service.ts';
/** Cordis plugin name. */
export declare const name = "tool-environment";
/** Tool registration, environments, the selection projection, the prompt context, and the local directory each selection keeps. */
export declare const inject: string[];
/** Environment style, host names, and whether the model may switch hosts. */
export interface Config {
    /**
     * How the model chooses an environment. `switch`: the `change_host` tool selects the environment of the
     * following calls. `parameter`: bound tools take an optional parameter naming the environment. `prefix`:
     * each environment receives a copy of every bound tool under a prefixed name.
     */
    style: 'switch' | 'parameter' | 'prefix';
    /** Name of the environment parameter of the `parameter` style. */
    parameter: string;
    /** Separator between environment name and tool name in the `prefix` style. */
    separator: string;
    /** Name the model uses for the local environment. */
    localAlias: string;
    /**
     * Whether the switch style offers `change_host` to the model. False by default: the model then runs every call on
     * the locally selected host, and only a Host plugin selects another one through `ctx.toolEnvironments`.
     */
    allowHostSwitch: boolean;
}
/** Loader configuration and defaults. */
export declare const Config: z<Partial<Config>, Config>;
/**
 * Select the environment registry of the mounting scope, with the selection projection and, in the switch style,
 * `change_host` and its prompt context.
 * @param ctx - context owning the root selection, registrations, and their lifetime.
 * @param config - style and host names.
 * @returns once the environment registry is selected.
 * @throws ToolCompositionError when the style cannot offer the selected root's entries.
 */
export declare function apply(ctx: Context, config: Config): Promise<void>;
//# sourceMappingURL=index.d.ts.map