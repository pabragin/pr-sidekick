const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { webcrypto } = require('node:crypto')

const EXTENSION_DIRECTORY = path.join(__dirname, '..', '..', 'extension')
const SETTLE_MS = 20

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function storageArea(data) {
  return {
    async get(keys) {
      if (keys === null || keys === undefined) return clone(data)
      const list = typeof keys === 'string' ? [keys] : keys
      return Object.fromEntries(list.filter(key => key in data).map(key => [key, clone(data[key])]))
    },
    async set(values) {
      for (const [key, value] of Object.entries(values)) data[key] = clone(value)
    },
    async remove(key) {
      delete data[key]
    },
  }
}

function loadShared() {
  const context = vm.createContext({})
  vm.runInContext(fs.readFileSync(path.join(EXTENSION_DIRECTORY, 'shared.js'), 'utf8'), context)
  return name => vm.runInContext(name, context)
}

function loadBackground(local = {}) {
  const data = { local: clone(local), session: {} }
  const ports = []
  const listeners = []
  const injected = []
  const connectNative = () => {
    const handlers = []
    const closers = []
    const port = {
      posted: [],
      disconnected: false,
      onMessage: { addListener: handler => handlers.push(handler) },
      onDisconnect: { addListener: closer => closers.push(closer) },
      fail: reason => {
        chrome.runtime.lastError = { message: reason }
        closers.forEach(closer => closer())
        chrome.runtime.lastError = null
      },
      postMessage: message => port.posted.push(clone(message)),
      disconnect: () => (port.disconnected = true),
      emit: message => handlers.forEach(handler => handler({ ...message, id: port.posted[0].id })),
    }
    ports.push(port)
    return port
  }
  const shown = { badge: '', notifications: [], cleared: [], marks: [] }
  const chrome = {
    storage: { local: storageArea(data.local), session: storageArea(data.session) },
    runtime: {
      connectNative,
      getURL: file => `chrome-extension://test/${file}`,
      lastError: null,
      onInstalled: { addListener() {} },
      onMessage: { addListener: listener => listeners.push(listener) },
    },
    sidePanel: { setPanelBehavior() {}, open: async () => {} },
    action: { setBadgeText: ({ text }) => (shown.badge = text), setBadgeBackgroundColor() {} },
    notifications: {
      create: (id, options) => shown.notifications.push({ id, ...options }),
      clear: id => shown.cleared.push(id),
      onClicked: { addListener() {} },
    },
    permissions: { onAdded: { addListener() {} } },
    tabs: {
      onUpdated: { addListener() {} },
      onRemoved: { addListener() {} },
      query: async () => [],
      sendMessage: async (tabId, message) => shown.marks.push([tabId, message.state]),
    },
    scripting: { insertCSS: async target => injected.push(target), executeScript: async target => injected.push(target) },
  }
  const context = vm.createContext({ chrome, crypto: webcrypto, console, setTimeout, clearTimeout, Date, Promise })
  context.importScripts = file => vm.runInContext(fs.readFileSync(path.join(EXTENSION_DIRECTORY, file), 'utf8'), context)
  vm.runInContext(fs.readFileSync(path.join(EXTENSION_DIRECTORY, 'background.js'), 'utf8'), context)
  const settle = () => new Promise(resolve => setTimeout(resolve, SETTLE_MS))
  return {
    data,
    ports,
    shown,
    settle,
    chat: key => data.session[`chat:${key}`],
    send: async (message, sender = {}) => {
      const answers = []
      listeners.forEach(listener => listener(message, sender, answer => answers.push(answer)))
      await settle()
      return answers
    },
    emit: async (port, message) => {
      port.emit(message)
      await settle()
    },
  }
}

module.exports = { loadBackground, loadShared }
