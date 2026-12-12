import type { EnvironmentAliases } from './aliases.ts';
import { type EnvironmentStyle, type TargetIn, type ToolView } from './style.ts';
/** Options of the prefix style. */
export interface PrefixStyleOptions {
    /** Text between the environment name and the tool name. */
    readonly separator: string;
}
/**
 * Keeps every entry under its own name in the local environment, and adds, for each registered environment
 * and each entry that declares `environment: 'bound'`, an entry named `<environment><separator><tool>`
 * that runs in that environment. The environment name is its handle with every character outside
 * `[a-zA-Z0-9_-]` replaced by `_`. Queries throw `ToolCompositionError` when two environments receive
 * the same name, when a prefixed name exceeds 64 characters, when a prefixed name equals another entry's name,
 * or when the root includes a PTC program entry, whose role a prefixed name would lose.
 */
export declare class PrefixStyle implements EnvironmentStyle {
    private readonly aliases;
    private readonly options;
    private readonly target;
    /** One prefixed copy per inner definition and environment, so repeated queries return the same entry object. */
    private readonly prefixed;
    /**
     * @param aliases - the registered environments.
     * @param options - separator of the prefixed names.
     * @param target - the target of a call to a named environment.
     */
    constructor(aliases: EnvironmentAliases, options: PrefixStyleOptions, target: TargetIn);
    rewrite(root: ToolView): ToolView;
    private get;
    /**
     * @returns the registered environments with their prefixes.
     * @throws ToolCompositionError when two environments receive the same name.
     */
    private environments;
    /**
     * @throws ToolCompositionError when the prefixed name exceeds the length model APIs accept.
     */
    private offer;
}
//# sourceMappingURL=prefix-style.d.ts.map