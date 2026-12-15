/** One registry per loaded tools plugin; other plugins obtain it through Cordis. */
export function createToolRegistry(open) {
  const tools = new Map()
  const listeners = new Set()
  const notify = () => { for (const listener of [...listeners]) listener() }
  return {
    register(value) {
      if (!value || !['id', 'title', 'hint', 'panelKey'].every(key => typeof value[key] === 'string' && value[key].trim())) {
        console.warn('[somnusTools] Ignored invalid tool registration')
        return () => {}
      }
      const entry = Object.freeze({ ...value, order: Number.isFinite(value.order) ? value.order : 0 })
      const token = Symbol(entry.id)
      tools.set(entry.id, { token, entry })
      notify()
      return () => {
        if (tools.get(entry.id)?.token !== token) return
        tools.delete(entry.id)
        notify()
      }
    },
    entries() {
      return [...tools.values()].map(({ entry }) => ({ ...entry })).sort((a, b) => a.order - b.order || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    open(panelKey) {
      if (![...tools.values()].some(({ entry }) => entry.panelKey === panelKey)) throw new Error('该工具已停用，请返回工具页刷新。')
      open(panelKey)
    },
  }
}

/** Register on the injected scope so service and opener disappear together on unload. */
export function registerTools(ctx, registry, ToolsPage, ToolsIcon) {
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'plugin-tools', locale: 'somnus-tools' }, ToolsPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: 'plugin-tools', order: -20, locale: 'somnus-tools', label: () => '工具',
  }, ToolsIcon))
  ctx.effect(() => ctx.reflect.provide('somnusTools', registry), 'Somnus business tool registry')
}

