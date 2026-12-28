const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { webcrypto } = require('node:crypto')
const { JSDOM } = require('jsdom')

const EXTENSION_DIRECTORY = path.join(__dirname, '..', '..', 'extension')
const SETTLE_MS = 30
const SCRIPT_PATTERN = /<script src="([^"]+)"><\/script>/g

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function event() {
  const listeners = []
  return { addListener: listener => listeners.push(listener), fire: (...values) => listeners.forEach(listener => listener(...values)) }
}

function storageArea(data, name, changed) {
  const notify = changes => changed.fire(changes, name)
  return {
    async get(keys) {
      if (keys === null || keys === undefined) return clone(data)
      const list = typeof keys === 'string' ? [keys] : keys
      return Object.fromEntries(list.filter(key => key in data).map(key => [key, clone(data[key])]))
    },
    async set(values) {
      for (const [key, value] of Object.entries(values)) data[key] = clone(value)
      notify(Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { newValue: clone(value) }])))
    },
    async remove(key) {
      delete data[key]
      notify({ [key]: {} })
    },
  }
}

function fakeChrome({ local = {}, session = {}, tab = null, answers = {}, grantsPermissions = true }) {
  const data = { local: clone(local), session: clone(session) }
  const calls = { messages: [], tabUpdates: [], tabCreates: [], tabMessages: [], ports: [], windows: [] }
  const state = { tab }
  const storageChanged = event()
  const chrome = {
    storage: {
      local: storageArea(data.local, 'local', storageChanged),
      session: storageArea(data.session, 'session', storageChanged),
      onChanged: storageChanged,
    },
    runtime: {
      id: 'test',
      lastError: null,
      onMessage: event(),
      sendMessage(message, respond) {
        calls.messages.push(clone(message))
        const answer = answers[message.type] ? answers[message.type](message) : undefined
        if (respond) respond(answer)
        return Promise.resolve(answer)
      },
      connectNative() {
        const port = { posted: [], onMessage: event(), onDisconnect: event(), postMessage: message => port.posted.push(clone(message)), disconnect() {} }
        calls.ports.push(port)
        return port
      },
    },
    tabs: {
      onActivated: event(),
      onUpdated: event(),
      query: async () => (state.tab ? [clone(state.tab)] : []),
      update(tabId, change, done) {
        calls.tabUpdates.push([tabId, clone(change)])
        if (done) done({ id: tabId, windowId: 1 })
      },
      create: change => calls.tabCreates.push(clone(change)),
      sendMessage: async (tabId, message) => {
        calls.tabMessages.push([tabId, clone(message)])
        return answers.tabMessage ? answers.tabMessage(message) : undefined
      },
    },
    windows: { update: (windowId, change) => calls.windows.push([windowId, clone(change)]) },
    permissions: { request: (wanted, done) => done(grantsPermissions) },
    scripting: { insertCSS: async () => {}, executeScript: async () => {} },
  }
  return { chrome, data, calls, state }
}

function openPage(html, url, scripts, options) {
  const dom = new JSDOM(html.replace(SCRIPT_PATTERN, ''), { url, runScripts: 'outside-only', pretendToBeVisual: true })
  const { window } = dom
  const fake = fakeChrome(options)
  const copied = []
  window.chrome = fake.chrome
  Object.defineProperty(window, 'crypto', { value: webcrypto, configurable: true })
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: async text => copied.push(text) }, configurable: true })
  window.Element.prototype.scrollIntoView = () => {}
  window.URL.createObjectURL = () => 'blob:test'
  const context = dom.getInternalVMContext()
  for (const script of scripts) vm.runInContext(fs.readFileSync(path.join(EXTENSION_DIRECTORY, script), 'utf8'), context, { filename: script })
  const settle = () => new Promise(resolve => setTimeout(resolve, SETTLE_MS))
  const page = {
    ...fake,
    window,
    document: window.document,
    copied,
    settle,
    evaluate: expression => vm.runInContext(expression, context),
    close: () => window.close(),
    sent: type => fake.calls.messages.filter(message => message.type === type),
    click: async target => {
      const node = typeof target === 'string' ? window.document.querySelector(target) : target
      if (!node) throw new Error(`Nothing to click: ${target}`)
      node.click()
      await settle()
    },
    button: (label, root = window.document) => [...root.querySelectorAll('button')].find(button => button.textContent.trim() === label),
    visible: node => Boolean(node) && !node.closest('[hidden]'),
    async showTab(tab) {
      fake.state.tab = tab
      fake.chrome.tabs.onActivated.fire({ tabId: tab.id })
      await settle()
    },
  }
  return page
}

async function loadPanel(test, options = {}) {
  const html = fs.readFileSync(path.join(EXTENSION_DIRECTORY, 'sidepanel.html'), 'utf8')
  const scripts = [...html.matchAll(SCRIPT_PATTERN)].map(match => match[1])
  const panel = openPage(html, 'chrome-extension://test/sidepanel.html', scripts, options)
  test.after(panel.close)
  await panel.settle()
  return panel
}

async function loadContent(test, url, body = '', options = {}) {
  const page = openPage(`<!doctype html><html><head><title>Page title</title></head><body>${body}</body></html>`, url, ['content.js'], options)
  test.after(page.close)
  await page.settle()
  return page
}

module.exports = { loadPanel, loadContent }
