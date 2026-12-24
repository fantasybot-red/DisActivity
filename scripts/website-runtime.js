// MPL-2.0: see PreMiD-CATALOG.txt and PreMiD-LICENSE.txt
// Installed once in the extension's isolated world. No background timers or listeners.
(() => {
  const request = globalThis.__rpcActivityRequest
  delete globalThis.__rpcActivityRequest
  if (!request || window.top !== window || document.hidden || location.href !== request.url) return
  function select(name) {
    switch (name) {
      /*ACTIVITIES*/
    }
  }
  const selected = select(request.name)
  if (!selected) return
  const [{ service, defaults, strings, hosts }, register] = selected
  if (location.protocol !== 'https:' || location.port || !hosts.some((host) =>
    host === location.hostname || (host.startsWith('www.') ? host.slice(4) : `www.${host}`) === location.hostname)) return
  globalThis.__rpcActivity = { name: service, update }
  async function update() {
    const locationAtStart = location.href
    let activity = null
    const updates = []
    class Presence {
      serviceName = service
      on(event, handler) {
        if (event === 'UpdateData') updates.push(handler)
      }
      readLocalSetting(name) { return name === 'lang' ? 'en' : defaults[name] }
      readLocalStrings(keys) {
        return Object.fromEntries(Object.entries(keys).map(([name, key]) => [name, strings[key] ?? name]))
      }
      async getSetting(name) { return this.readLocalSetting(name) }
      async getStrings(keys) { return this.readLocalStrings(keys) }
      setActivity(data) {
        if (!data) return this.clearActivity()
        const { details, state, type, startTimestamp, endTimestamp, buttons } = data
        activity = { details, state, type, startTimestamp, endTimestamp }
        if (Array.isArray(buttons)) {
          activity.buttons = buttons.slice(0, 8).flatMap((button) =>
            typeof button?.label === 'string' && typeof button?.url === 'string'
              ? [{ label: button.label, url: button.url }]
              : [])
        }
      }
      clearActivity() { activity = null }
      info() {}
      error() {}
      success() {}
    }
    try {
      register(Presence)
      for (const update of updates) await update()
      if (document.hidden || location.href !== locationAtStart) return null
      return activity
    } catch {
      return null
    }
  }
})()
