/**
 * The environment registry `ctx.tools.setEnvironments()` selects: it has no tools of its own and offers the
 * entries of the root view `ctx.tools` includes, as its style rewrites them.
 */
export class EnvironmentToolRegistry {
    style;
    view;
    /** @param style - the rewriting of the root's entries. */
    constructor(style) {
        this.style = style;
    }
    /**
     * @throws Error always: the registry offers only the entries of the roots it includes.
     */
    register() {
        throw new Error('an environment registry has no tools of its own');
    }
    /**
     * Include the roots view; `ctx.tools` includes it once.
     * @param roots - the root each viewing scope selects, resolved at every query.
     * @returns the disposer that removes the inclusion.
     * @throws Error when a view is already included.
     */
    include(roots) {
        if (this.view !== undefined)
            throw new Error('an environment registry includes one roots view');
        const view = this.style.rewrite(roots);
        this.view = view;
        return () => { if (this.view === view)
            this.view = undefined; };
    }
    get(name, scope) {
        return this.view?.get(name, scope);
    }
    getAll(scope) {
        return this.view?.getAll(scope) ?? [];
    }
}
/**
 * A style that offers each root entry at most once, rewritten by `derive()`. `'explicit'` and `'independent'`
 * entries stay unchanged, and each derived copy is created once per root definition.
 */
export class EntryStyle {
    /** The entry offered for each inner definition. */
    offered = new WeakMap();
    rewrite(root) {
        return {
            get: (name, scope) => {
                const definition = root.get(name, scope);
                return definition === undefined ? undefined : this.offer(definition);
            },
            getAll: scope => root.getAll(scope).map(definition => this.offer(definition)),
        };
    }
    offer(definition) {
        if (definition.environment === 'explicit' || definition.environment === 'independent')
            return definition;
        let offered = this.offered.get(definition);
        if (offered === undefined) {
            offered = this.derive(definition);
            this.offered.set(definition, offered);
        }
        return offered;
    }
}
/**
 * Copy a definition with its prototype and own property descriptors, then override some properties.
 * Getters, such as a description that follows current state, keep working on the copy, and `origin`
 * names the copied definition.
 * @param definition - definition to copy; it stays unchanged.
 * @param overrides - properties that replace or add to the copy's own properties.
 * @returns the copy.
 */
export function copyDefinition(definition, overrides) {
    const descriptors = Object.getOwnPropertyDescriptors(definition);
    for (const [key, value] of Object.entries({ ...overrides, origin: definition })) {
        descriptors[key] = { value, enumerable: true, configurable: true, writable: false };
    }
    return Object.create(Object.getPrototypeOf(definition), descriptors);
}
//# sourceMappingURL=style.js.map