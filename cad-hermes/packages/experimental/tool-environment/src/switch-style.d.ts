/** Switch style: every call runs in the environment its Agent's Session selected. @module */
import type { ToolDefinition, ToolEnvironmentTarget, ToolExecutionInput } from '@deepseek-ai/dsh-tools';
import { EntryStyle } from './style.ts';
/**
 * Keeps entry names and parameters, and binds each call of an entry that is neither `'explicit'` nor
 * `'independent'` to the environment its Agent's Session selected. A call without an Agent runs locally. A
 * model step that selects another environment, such as through `change_host`, affects the calls prepared
 * after it.
 */
export declare class SwitchStyle extends EntryStyle {
    private readonly bind;
    /** @param bind - the target its Session selected for one root call; undefined for the local environment. */
    constructor(bind: (exec: Readonly<ToolExecutionInput>) => ToolEnvironmentTarget | undefined);
    protected derive(definition: ToolDefinition): ToolDefinition;
}
//# sourceMappingURL=switch-style.d.ts.map