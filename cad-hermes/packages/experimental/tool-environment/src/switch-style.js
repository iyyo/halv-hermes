import { copyDefinition, EntryStyle } from './style.js';
/**
 * Keeps entry names and parameters, and binds each call of an entry that is neither `'explicit'` nor
 * `'independent'` to the environment its Agent's Session selected. A call without an Agent runs locally. A
 * model step that selects another environment, such as through `change_host`, affects the calls prepared
 * after it.
 */
export class SwitchStyle extends EntryStyle {
    bind;
    /** @param bind - the target its Session selected for one root call; undefined for the local environment. */
    constructor(bind) {
        super();
        this.bind = bind;
    }
    derive(definition) {
        const bind = this.bind;
        return copyDefinition(definition, { resolveEnvironment: (_args, exec) => bind(exec) });
    }
}
//# sourceMappingURL=switch-style.js.map