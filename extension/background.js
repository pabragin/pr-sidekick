importScripts('shared.js')

const INSTALL_HINT = 'Run install.sh from the pr-sidekick folder and reload the extension.'

let port = null
let run = null
let queue = Promise.resolve()

function enqueue(task) {
  const result = queue.then(task)
  queue = result.catch(() => {})
  return result
}

function newChat() {
  return { id: crypto.randomUUID(), entries: [], running: false, sessionId: null, sessionEngine: null, folder: '' }
}

async function readChat(key) {
  const stored = await chrome.storage.session.get(chatStorageKey(key))
  return stored[chatStorageKey(key)] || newChat()
}

function updateChat(key, change) {
  return enqueue(async () => {
    const chat = await readChat(key)
    change(chat)
    await chrome.storage.session.set({ [chatStorageKey(key)]: chat })
    return chat
  })
}

function append(key, entry) {
  return updateChat(key, chat => chat.entries.push(entry))
}

function closePort() {
  if (!port) return
  const closing = port
  port = null
  closing.disconnect()
}

function finish(entry) {
  if (!run) return
  const { key } = run.pr
  run = null
  closePort()
  updateChat(key, chat => {
    chat.running = false
    if (entry) chat.entries.push(entry)
  })
  chrome.storage.session.remove('activeRun')
}

function describeResult(message) {
  if (message.cancelled) return { kind: 'summary', text: 'Stopped' }
  const entry = { kind: 'summary', completed: true, text: `Done in ${formatDuration(message.duration_ms || 0)}` }
  if (typeof message.cost_usd === 'number') {
    entry.detail = `About $${message.cost_usd.toFixed(2)} at API prices. With a subscription this counts against your usage limits.`
  }
  return entry
}

async function launch(path) {
  const current = run
  current.awaitingFolder = false
  await chrome.storage.local.set({ [folderStorageKey(current.pr.repo)]: path })
  const chat = await updateChat(current.pr.key, stored => (stored.folder = path))
  if (run !== current || !port) return
  const resumable = current.mode === 'ask' && chat.sessionId && chat.sessionEngine === current.engine
  port.postMessage({
    type: 'run',
    id: current.id,
    mode: current.mode,
    text: current.text,
    path,
    repo: current.pr.repo,
    pr: current.pr.number,
    engine: current.engine,
    model: current.model,
    access: ACCESS,
    session_id: resumable ? chat.sessionId : undefined,
  })
}

async function handleFolders(message) {
  const current = run
  const paths = message.candidates.map(candidate => candidate.path)
  if (paths.length === 0) {
    run.awaitingFolder = true
    append(run.pr.key, { kind: 'clone', repo: message.repo, roots: message.roots })
    return
  }
  const folderKey = folderStorageKey(message.repo)
  const stored = await chrome.storage.local.get(folderKey)
  if (run !== current) return
  if (paths.includes(stored[folderKey])) launch(stored[folderKey])
  else if (paths.length === 1) launch(paths[0])
  else {
    run.awaitingFolder = true
    append(run.pr.key, { kind: 'choices', repo: message.repo, candidates: message.candidates })
  }
}

function describeLimitWarning(message) {
  const used = typeof message.utilization === 'number' ? `${Math.round(message.utilization * PERCENT)}% of the` : 'Most of the'
  const reset = message.resets_at ? ` It resets at ${formatReset(message.resets_at)}.` : ''
  return `${used} ${limitWindowLabel(message.window)} limit is used.${reset}`
}

function handleHostMessage(message) {
  if (!run || message.id !== run.id) return
  const { key } = run.pr
  const { engine, mode, text } = run
  if (message.type === 'repos') handleFolders(message)
  else if (message.type === 'step') append(key, { kind: 'step', text: message.text, detail: message.detail })
  else if (message.type === 'stage') append(key, { kind: 'stage', text: message.text })
  else if (message.type === 'text') append(key, { kind: 'text', text: message.text, engine })
  else if (message.type === 'session') {
    updateChat(key, chat => {
      chat.sessionId = message.session_id
      chat.sessionEngine = engine
    })
  } else if (message.type === 'limit-warning') append(key, { kind: 'notice', text: describeLimitWarning(message) })
  else if (message.type === 'limited') {
    finish({
      kind: 'limit',
      engine,
      text: message.message,
      resetsAt: message.resets_at,
      window: message.window,
      request: { mode, text },
    })
  } else if (message.type === 'done') finish(describeResult(message))
  else if (message.type === 'error') finish({ kind: 'error', text: message.message })
}

function handleHostDisconnect() {
  const reason = chrome.runtime.lastError ? chrome.runtime.lastError.message : 'The local host stopped'
  port = null
  finish({ kind: 'error', text: `${reason}\n${INSTALL_HINT}` })
}

async function startRun(pullRequest, mode, text, label) {
  if (run) {
    if (run.pr.key !== pullRequest.key) {
      append(pullRequest.key, { kind: 'notice', text: `Still working on ${run.pr.label}. Stop it or wait for it to finish.` })
    }
    return
  }
  const current = { id: Date.now(), pr: pullRequest, mode, text, awaitingFolder: false }
  run = current
  const { selection = DEFAULT_SELECTION } = await chrome.storage.local.get('selection')
  current.engine = selection.engine
  current.model = selection.model
  await chrome.storage.session.set({ activeRun: { key: pullRequest.key, label: pullRequest.label } })
  await updateChat(pullRequest.key, chat => {
    if (mode === 'review') Object.assign(chat, newChat(), { folder: chat.folder })
    chat.entries.push({ kind: 'user', text: mode === 'review' ? `Review ${pullRequest.label}` : label || text })
    if (mode === 'review') chat.hasReview = true
    chat.running = true
    chat.startedAt = Date.now()
  })
  if (run !== current) return
  port = chrome.runtime.connectNative(HOST_NAME)
  port.onMessage.addListener(handleHostMessage)
  port.onDisconnect.addListener(handleHostDisconnect)
  port.postMessage({ type: 'resolve', id: current.id, repo: pullRequest.repo })
}

function cancelRun() {
  if (!run) return
  if (run.awaitingFolder) finish({ kind: 'summary', text: 'Stopped' })
  else if (port) port.postMessage({ type: 'cancel' })
}

function trackTab(tabId, url) {
  return enqueue(async () => {
    const { tabs = {} } = await chrome.storage.session.get('tabs')
    const previous = tabs[tabId]
    const pullRequest = parsePullRequest(url)
    const current = pullRequest ? pullRequest.key : undefined
    if (previous === current) return
    if (current) tabs[tabId] = current
    else delete tabs[tabId]
    await chrome.storage.session.set({ tabs })
    if (!previous || Object.values(tabs).includes(previous)) return
    if (run && run.pr.key === previous) {
      run = null
      closePort()
      await chrome.storage.session.remove('activeRun')
    }
    await chrome.storage.session.remove(chatStorageKey(previous))
  })
}

function refreshEngines() {
  const lookup = chrome.runtime.connectNative(HOST_NAME)
  lookup.onMessage.addListener(message => {
    if (message.type !== 'engines') return
    chrome.storage.local.set({ engines: message.engines })
    lookup.disconnect()
  })
  lookup.onDisconnect.addListener(() => void chrome.runtime.lastError)
  lookup.postMessage({ type: 'engines' })
}

async function recoverInterruptedChats() {
  if (run) return
  const stored = await chrome.storage.session.get(null)
  for (const [key, chat] of Object.entries(stored)) {
    if (!key.startsWith('chat:') || !chat.running || run) continue
    chat.running = false
    chat.entries.push({ kind: 'error', text: 'The review was interrupted.' })
    await chrome.storage.session.set({ [key]: chat })
  }
  if (!run) await chrome.storage.session.remove('activeRun')
}

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
enqueue(recoverInterruptedChats)

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message.type === 'review-request' && sender.tab) {
    chrome.sidePanel.open({ tabId: sender.tab.id }).catch(() => {})
    const pullRequest = parsePullRequest(message.url)
    if (!pullRequest) return
    trackTab(sender.tab.id, message.url)
    startRun(pullRequest, 'review', '')
  } else if (message.type === 'start') {
    const pullRequest = parsePullRequest(message.url)
    if (!pullRequest) return
    trackTab(message.tabId, message.url)
    startRun(pullRequest, message.mode, message.text || '', message.label)
  } else if (message.type === 'cancel') cancelRun()
  else if (message.type === 'choose-folder') {
    if (run && run.awaitingFolder) launch(message.path)
  } else if (message.type === 'clone-repo') {
    if (!run || !run.awaitingFolder || !port) return
    run.awaitingFolder = false
    port.postMessage({ type: 'clone', id: run.id, repo: run.pr.repo, root: message.root })
  } else if (message.type === 'panel-opened') refreshEngines()
})

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === 'loading') trackTab(tabId, tab.url)
})
chrome.tabs.onRemoved.addListener(tabId => trackTab(tabId, null))
