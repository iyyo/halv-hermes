/** Parameter style: each call names its environment in an optional argument. @module */
import { type ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { EnvironmentAliases } from './aliases.ts';
import { EntryStyle, type TargetIn } from './style.ts';
/** Options of the parameter style. */
export interface ParameterStyleOptions {
    /** Name of the optional argument that names the environment of a call. */
    readonly parameter: string;
}
/**
 * Adds an optional string argument, named by `parameter`, to entries that declare `environment: 'bound'`;
 * the argument names the environment of the call, and an omitted argument runs locally. Entries that do
 * not declare environment support keep their schema but read the same argument, so a call that names a
 * non-local environment fails as `ENVIRONMENT_UNSUPPORTED`. Every rewritten entry removes the argument
 * before its tool sees the arguments. `'explicit'` and `'independent'` entries, and entries without
 * environment support whose own schema declares the argument, stay unchanged.
 */
export declare class ParameterStyle extends EntryStyle {
    private readonly aliases;
    private readonly options;
    private readonly target;
    /**
     * @param aliases - names of the environments the argument accepts.
     * @param options - name of the argument.
     * @param target - the target of a call to a named environment.
     */
    constructor(aliases: EnvironmentAliases, options: ParameterStyleOptions, target: TargetIn);
    /**
     * @throws ToolCompositionError when a bound entry's schema already declares the argument.
     */
    protected derive(definition: ToolDefinition): ToolDefinition;
    /**
     * @throws ToolArgsError when the argument is not a string or names no environment.
     */
    private bind;
}
//# sourceMappingURL=parameter-style.d.ts.map