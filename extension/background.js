importScripts('shared.js')

const INSTALL_HINT = `Run this in a terminal and try again:\n${SETUP_COMMAND}`
const STOPPED_HINT = 'The local host stopped in the middle of the request. Try again; if it repeats, use Update the local host in the agent menu.'
const NOT_INSTALLED_PATTERN = /not found|forbidden/i
const UPDATE_FAILED_HINT = `The local host did not answer. Run this in a terminal instead:\n${SETUP_COMMAND}`
const BADGE_DONE = '✓'
const BADGE_COLOR = '#1f6feb'
const SEEN_GRACE_MS = 1500
const NOTIFICATION_ICON = 'icons/icon128.png'
const MAX_HISTORY_TURNS = 6
const MAX_HISTORY_ANSWER_CHARS = 12000
const HEAD_CHECK_INTERVAL_MS = 60000
const LOCATE_TIMEOUT_MS = 15000
const REVIEWING_MODES = ['review', 'update']
const FRESH_SESSION_MODES = ['review', 'fix', 'threads']
const EDITING_MODES = ['fix', 'threads']

const runs = new Map()
const unseen = new Map()
const headChecks = new Map()
let queue = Promise.resolve()

function enqueue(task) {
  const result = queue.then(task)
  queue = result.catch(() => {})
  return result
}

function newChat() {
  return { id: crypto.randomUUID(), entries: [], running: false, sessionId: null, sessionEngine: null, sessionPlace: null, folder: '' }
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

function withoutLimitNotices(entries) {
  return entries.filter(entry => !entry.limit)
}

function clearLimitNotices() {
  return enqueue(async () => {
    const stored = await chrome.storage.session.get(null)
    for (const [key, chat] of Object.entries(stored)) {
      if (!key.startsWith('chat:') || !chat.entries.some(entry => entry.limit)) continue
      chat.entries = withoutLimitNotices(chat.entries)
      await chrome.storage.session.set({ [key]: chat })
    }
  })
}

function isActive(current) {
  return runs.get(current.pr.key) === current
}

function pageUrl(page) {
  const base = `https://github.com/${page.repo}`
  if (page.kind === PULL_REQUEST) return `${base}/pull/${page.number}`
  return page.kind === ISSUE ? `${base}/issues/${page.number}` : base
}

function activityNow() {
  const activity = {}
  for (const [key, page] of unseen) activity[key] = { label: page.label, url: pageUrl(page), state: RUN_DONE }
  for (const [key, current] of runs) activity[key] = { label: current.pr.label, url: pageUrl(current.pr), state: RUN_RUNNING }
  return activity
}

async function markTabs(activity) {
  const { tabs = {} } = await chrome.storage.session.get('tabs')
  for (const [tabId, key] of Object.entries(tabs)) {
    const state = activity[key] ? activity[key].state : null
    chrome.tabs.sendMessage(Number(tabId), { type: 'run-state', state }).catch(() => {})
  }
}

function syncBadge() {
  const activity = activityNow()
  chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOR })
  chrome.action.setBadgeText({ text: runs.size ? String(runs.size) : unseen.size ? BADGE_DONE : '' })
  chrome.storage.session.set({ activity })
  markTabs(activity)
}

async function restoreUnseen() {
  const { activity = {} } = await chrome.storage.session.get('activity')
  for (const [key, item] of Object.entries(activity)) {
    const page = parsePage(item.url)
    if (item.state === RUN_DONE && page && !unseen.has(key)) unseen.set(key, page)
  }
  syncBadge()
}

async function notify(current, entry) {
  const { key, label } = current.pr
  if (!unseen.has(key) || !chrome.notifications) return
  const { options = {} } = await chrome.storage.local.get('options')
  if (!options.notify) return
  const message = entry.completed ? `${describeRequest(current.pr, current).split('\n')[0]}: finished` : `Stopped: ${entry.text.split('\n')[0]}`
  chrome.notifications.create(key, { type: 'basic', iconUrl: chrome.runtime.getURL(NOTIFICATION_ICON), title: label, message })
}

function announce(current, entry) {
  unseen.set(current.pr.key, current.pr)
  setTimeout(() => notify(current, entry), SEEN_GRACE_MS)
}

function markSeen(key) {
  unseen.delete(key)
  syncBadge()
  if (chrome.notifications) chrome.notifications.clear(key)
}

async function showPage(key) {
  const { tabs = {} } = await chrome.storage.session.get('tabs')
  const tabId = Object.keys(tabs).find(id => tabs[id] === key)
  if (!tabId) return
  const tab = await chrome.tabs.update(Number(tabId), { active: true })
  if (tab && chrome.windows) chrome.windows.update(tab.windowId, { focused: true })
}

let watchingNotifications = false

function watchNotifications() {
  if (!chrome.notifications || watchingNotifications) return
  watchingNotifications = true
  chrome.notifications.onClicked.addListener(showPage)
}

watchNotifications()
restoreUnseen()
chrome.permissions.onAdded.addListener(watchNotifications)

function release(current) {
  if (isActive(current)) {
    runs.delete(current.pr.key)
    clearLimitNotices()
  }
  syncBadge()
  if (!current.port) return
  const closing = current.port
  current.port = null
  closing.disconnect()
}

function finish(current, entry) {
  if (!isActive(current)) return
  if (entry && (entry.completed || entry.kind !== 'summary')) announce(current, entry)
  release(current)
  updateChat(current.pr.key, chat => {
    chat.running = false
    if (entry) chat.entries.push(entry)
  })
}

function describeResult(message) {
  if (message.cancelled) return { kind: 'summary', text: 'Stopped' }
  const entry = { kind: 'summary', completed: true, text: `Done in ${formatDuration(message.duration_ms || 0)}` }
  if (typeof message.cost_usd === 'number') {
    entry.detail = `About $${message.cost_usd.toFixed(2)} at API prices. With a subscription this counts against your usage limits.`
  }
  return entry
}

function historyOf(chat) {
  const turns = []
  for (const entry of chat.entries) {
    if (entry.kind === 'user') turns.push({ question: entry.text, answer: '' })
    else if (entry.kind === 'text' && turns.length) {
      const turn = turns[turns.length - 1]
      turn.answer = `${turn.answer}${turn.answer ? '\n\n' : ''}${entry.text}`
    }
  }
  return turns
    .filter(turn => turn.answer)
    .slice(-MAX_HISTORY_TURNS)
    .map(turn => ({ question: turn.question, answer: turn.answer.slice(-MAX_HISTORY_ANSWER_CHARS) }))
}

async function launch(current, path) {
  current.awaitingFolder = false
  await chrome.storage.local.set({ [folderStorageKey(current.pr.repo)]: path })
  const chat = await updateChat(current.pr.key, stored => (stored.folder = path))
  const dismissedKey = dismissedStorageKey(current.pr.repo)
  const dismissed = REVIEWING_MODES.includes(current.mode) ? (await chrome.storage.local.get(dismissedKey))[dismissedKey] : undefined
  if (!isActive(current) || !current.port) return
  const resumable =
    current.resumable &&
    !FRESH_SESSION_MODES.includes(current.mode) &&
    chat.sessionId &&
    chat.sessionEngine === current.engine &&
    chat.sessionPlace === current.place
  current.port.postMessage({
    type: 'run',
    id: current.id,
    mode: current.mode,
    text: current.text,
    path,
    repo: current.pr.repo,
    kind: current.pr.kind,
    page: current.page,
    pr: current.pr.number,
    engine: current.engine,
    model: current.model,
    access: current.readOnly ? READ_ACCESS : FULL_ACCESS,
    worktree: current.worktree,
    session_id: resumable ? chat.sessionId : undefined,
    history: resumable ? undefined : historyOf(chat),
    selection: current.selection || undefined,
    since: current.since || undefined,
    dismissed,
  })
}

async function handleFolders(current, message) {
  const { key } = current.pr
  const paths = message.candidates.map(candidate => candidate.path)
  if (paths.length === 0) {
    current.awaitingFolder = true
    append(key, { kind: 'clone', repo: message.repo, roots: message.roots })
    return
  }
  const folderKey = folderStorageKey(message.repo)
  const stored = await chrome.storage.local.get(folderKey)
  if (!isActive(current)) return
  if (paths.includes(stored[folderKey])) launch(current, stored[folderKey])
  else if (paths.length === 1) launch(current, paths[0])
  else {
    current.awaitingFolder = true
    append(key, { kind: 'choices', repo: message.repo, candidates: message.candidates })
  }
}

function describeLimitWarning(message) {
  const used = typeof message.utilization === 'number' ? `${Math.round(message.utilization * PERCENT)}% of the` : 'Most of the'
  const reset = message.resets_at ? ` It resets at ${formatReset(message.resets_at)}.` : ''
  return `${used} ${limitWindowLabel(message.window)} limit is used.${reset}`
}

function appendText(current, message) {
  return updateChat(current.pr.key, chat => {
    const last = chat.entries[chat.entries.length - 1]
    if (message.append && last && last.kind === 'text') last.text += message.text
    else chat.entries.push({ kind: 'text', text: message.text, engine: current.engine, mode: current.mode })
  })
}

function recordChange(current, message) {
  return updateChat(current.pr.key, chat => {
    chat.head = message.head
    chat.files = message.files
    chat.own = Boolean(message.own)
    chat.fixable = Boolean(message.fixable)
    chat.access = message.access
    if (message.head) chat.latestHead = message.head
    if (message.head && REVIEWING_MODES.includes(current.mode)) chat.reviewHead = message.head
  })
}

function handleHostMessage(current, message) {
  if (!isActive(current) || message.id !== current.id) return
  const { key } = current.pr
  const { engine, mode, text, label } = current
  if (message.type === 'repos') handleFolders(current, message)
  else if (message.type === 'link-error') append(key, { kind: 'notice', text: message.message })
  else if (message.type === 'step') append(key, { kind: 'step', text: message.text, detail: message.detail })
  else if (message.type === 'stage') append(key, { kind: 'stage', text: message.text })
  else if (message.type === 'text') appendText(current, message)
  else if (message.type === 'change') recordChange(current, message)
  else if (message.type === 'checks') updateChat(key, chat => (chat.unlocked = [...new Set([...(chat.unlocked || []), 'ci'])]))
  else if (message.type === 'access') updateChat(key, chat => (chat.access = message.access))
  else if (message.type === 'session') {
    updateChat(key, chat => {
      chat.sessionId = message.session_id
      chat.sessionEngine = engine
      chat.sessionPlace = current.place
    })
  } else if (message.type === 'limit-warning') append(key, { kind: 'notice', text: describeLimitWarning(message) })
  else if (message.type === 'limited') {
    finish(current, {
      kind: 'limit',
      engine,
      text: message.message,
      resetsAt: message.resets_at,
      window: message.window,
      request: { mode, text, label, action: current.action, since: current.since },
    })
  } else if (message.type === 'done') finish(current, describeResult(message))
  else if (message.type === 'error') finish(current, { kind: 'error', text: message.message })
}

function handleHostDisconnect(current) {
  const reason = chrome.runtime.lastError ? chrome.runtime.lastError.message : 'The local host stopped'
  current.port = null
  finish(current, { kind: 'error', text: `${reason}\n${NOT_INSTALLED_PATTERN.test(reason) ? INSTALL_HINT : STOPPED_HINT}` })
}

function describeRequest(pullRequest, request) {
  if (request.mode === 'review') return `Review ${pullRequest.label}`
  if (request.mode === 'update') return 'Review the new commits'
  if (request.mode === 'ci') return 'Check CI'
  const text = request.label || request.text
  return request.selectionLabel ? `${text}\n↳ ${request.selectionLabel}` : text
}

async function startRun(pullRequest, request) {
  const { key } = pullRequest
  if (runs.has(key)) return
  const { options: { parallel = DEFAULT_PARALLEL_RUNS } = {} } = await chrome.storage.local.get('options')
  if (runs.has(key)) return
  if (runs.size >= parallel) {
    const text = `${runs.size} requests are already in progress on other pages. Stop one, wait for it to finish, or raise the limit in the agent menu.`
    updateChat(key, chat => {
      chat.entries = [...withoutLimitNotices(chat.entries), { kind: 'notice', limit: true, text }]
    })
    return
  }
  const current = {
    id: crypto.randomUUID(),
    pr: pullRequest,
    mode: request.mode,
    text: request.text || '',
    label: request.label,
    action: Boolean(request.action),
    selection: request.selection,
    since: request.since,
    page: request.page,
    awaitingFolder: false,
    port: null,
  }
  runs.set(key, current)
  syncBadge()
  const { selection = DEFAULT_SELECTION, options = {}, engines = [] } = await chrome.storage.local.get(['selection', 'options', 'engines'])
  const engine = engines.find(candidate => candidate.id === selection.engine)
  current.engine = selection.engine
  current.model = selection.model
  current.resumable = !engine || engine.resumable !== false
  current.readOnly = Boolean(options.worktree) && !current.action
  current.worktree = current.readOnly && pullRequest.kind === PULL_REQUEST
  current.place = EDITING_MODES.includes(current.mode) ? 'fix' : current.worktree ? 'worktree' : 'clone'
  await updateChat(key, chat => {
    if (current.mode === 'review') Object.assign(chat, newChat(), { folder: chat.folder })
    chat.entries = withoutLimitNotices(chat.entries)
    chat.entries.push({ kind: 'user', text: describeRequest(pullRequest, request) })
    if (REVIEWING_MODES.includes(current.mode)) chat.hasReview = true
    if (current.mode === 'ci') chat.unlocked = (chat.unlocked || []).filter(unlocked => unlocked !== 'ci')
    if (request.unlocks) chat.unlocked = [...new Set([...(chat.unlocked || []), request.unlocks])]
    if (request.finding) chat.posted = [...(chat.posted || []), request.finding]
    chat.running = true
    chat.startedAt = Date.now()
  })
  if (!isActive(current)) return
  current.port = chrome.runtime.connectNative(HOST_NAME)
  current.port.onMessage.addListener(message => handleHostMessage(current, message))
  current.port.onDisconnect.addListener(() => handleHostDisconnect(current))
  current.port.postMessage({ type: 'resolve', id: current.id, repo: pullRequest.repo })
}

function cancelRun(key) {
  const current = runs.get(key)
  if (!current) return
  if (current.awaitingFolder) finish(current, { kind: 'summary', text: 'Stopped' })
  else if (current.port) current.port.postMessage({ type: 'cancel' })
}

function trackTab(tabId, url) {
  return enqueue(async () => {
    const { tabs = {} } = await chrome.storage.session.get('tabs')
    const previous = tabs[tabId]
    const pullRequest = parsePage(url)
    const current = pullRequest ? pullRequest.key : undefined
    if (previous === current) return
    if (current) tabs[tabId] = current
    else delete tabs[tabId]
    await chrome.storage.session.set({ tabs })
    if (!previous || Object.values(tabs).includes(previous)) {
      markTabs(activityNow())
      return
    }
    const abandoned = runs.get(previous)
    if (abandoned) release(abandoned)
    await chrome.storage.session.remove(chatStorageKey(previous))
    markSeen(previous)
  })
}

function askHost(request, answerTypes, onAnswer, onFailure) {
  const lookup = chrome.runtime.connectNative(HOST_NAME)
  let answered = false
  lookup.onMessage.addListener(message => {
    if (!answerTypes.includes(message.type)) return
    answered = true
    onAnswer(message)
    lookup.disconnect()
  })
  lookup.onDisconnect.addListener(() => {
    const reason = chrome.runtime.lastError ? chrome.runtime.lastError.message : ''
    if (!answered && onFailure) onFailure(reason)
  })
  lookup.postMessage(request)
}

function refreshEngines(refresh) {
  askHost(
    { type: 'engines', refresh },
    ['engines'],
    message => {
      const version = message.host_version || 0
      const state = version >= REQUIRED_HOST_VERSION ? HOST_READY : HOST_OUTDATED
      chrome.storage.local.set({ engines: message.engines, enginesCheckedAt: Date.now(), host: { state, version } })
    },
    reason => chrome.storage.local.set({ enginesCheckedAt: Date.now(), host: { state: HOST_MISSING, reason } }),
  )
}

async function updateHost() {
  const { host = {} } = await chrome.storage.local.get('host')
  await chrome.storage.local.set({ host: { ...host, updating: true, error: undefined } })
  const fail = error => chrome.storage.local.set({ host: { ...host, updating: false, error } })
  askHost(
    { type: 'update' },
    ['updated', 'update-error'],
    message => {
      if (message.type === 'updated') refreshEngines(true)
      else fail(message.message)
    },
    () => fail(UPDATE_FAILED_HINT),
  )
}

async function checkHead(url) {
  const pullRequest = parsePage(url)
  if (!pullRequest || pullRequest.kind !== PULL_REQUEST || runs.has(pullRequest.key)) return
  if (Date.now() - (headChecks.get(pullRequest.key) || 0) < HEAD_CHECK_INTERVAL_MS) return
  const chat = await readChat(pullRequest.key)
  if (!chat.reviewHead) return
  headChecks.set(pullRequest.key, Date.now())
  askHost({ type: 'head', repo: pullRequest.repo, pr: pullRequest.number }, ['head'], message => {
    if (!message.sha) return
    updateChat(pullRequest.key, stored => {
      if (stored.reviewHead) stored.latestHead = message.sha
    })
  })
}

async function recoverInterruptedChats() {
  const stored = await chrome.storage.session.get(null)
  for (const [key, chat] of Object.entries(stored)) {
    if (!key.startsWith('chat:') || !chat.running || runs.has(key.slice('chat:'.length))) continue
    chat.running = false
    chat.entries.push({ kind: 'error', text: 'The review was interrupted.' })
    await chrome.storage.session.set({ [key]: chat })
  }
}

async function injectIntoOpenTabs() {
  const tabs = await chrome.tabs.query({ url: 'https://github.com/*' })
  for (const tab of tabs) {
    const target = { tabId: tab.id }
    chrome.scripting.insertCSS({ target, files: ['content.css'] }).catch(() => {})
    chrome.scripting.executeScript({ target, files: ['content.js'] }).catch(() => {})
  }
}

chrome.runtime.onInstalled.addListener(injectIntoOpenTabs)
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
enqueue(recoverInterruptedChats)

function locateFile(message, respond) {
  const pullRequest = parsePage(message.url)
  if (!pullRequest || !message.folder) {
    respond(null)
    return
  }
  const request = { type: 'locate', repo: pullRequest.repo, pr: pullRequest.number, path: message.folder, file: message.file }
  const timer = setTimeout(() => respond(null), LOCATE_TIMEOUT_MS)
  askHost(request, ['located'], answer => {
    clearTimeout(timer)
    respond(answer.file || null)
  })
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.type === 'locate') {
    locateFile(message, respond)
    return true
  }
  if (message.type === 'queue') {
    askHost({ type: 'queue' }, ['queue'], answer => respond({ items: answer.items }), () => respond({ items: null }))
    return true
  }
  if (message.type === 'ownership') {
    const request = { type: 'ownership', repo: message.repo, pr: message.pr }
    askHost(request, ['ownership'], answer => respond({ own: answer.own, fixable: answer.fixable, viewer: answer.viewer }), () => respond({}))
    return true
  }
  if (message.type === 'seen') markSeen(message.key)
  if (message.type === 'review-request' && sender.tab) {
    chrome.sidePanel.open({ tabId: sender.tab.id }).catch(() => {})
    const pullRequest = parsePage(message.url)
    if (!pullRequest) return
    trackTab(sender.tab.id, message.url)
    if (pullRequest.kind === PULL_REQUEST) startRun(pullRequest, { mode: 'review' })
    else if (pullRequest.kind === ISSUE) startRun(pullRequest, { mode: 'ask', text: INVESTIGATE_PROMPT, label: INVESTIGATE_LABEL })
  } else if (message.type === 'start') {
    const pullRequest = parsePage(message.url)
    if (!pullRequest) return
    trackTab(message.tabId, message.url)
    startRun(pullRequest, message.request)
  } else if (message.type === 'cancel') cancelRun(message.key)
  else if (message.type === 'forget') {
    if (!runs.has(message.key)) enqueue(() => chrome.storage.session.remove(chatStorageKey(message.key)))
  }
  else if (message.type === 'choose-folder') {
    const current = runs.get(message.key)
    if (current && current.awaitingFolder) launch(current, message.path)
  } else if (message.type === 'clone-repo') {
    const current = runs.get(message.key)
    if (!current || !current.awaitingFolder || !current.port) return
    current.awaitingFolder = false
    current.port.postMessage({ type: 'clone', id: current.id, repo: current.pr.repo, root: message.root })
  } else if (message.type === 'link-repo') {
    const current = runs.get(message.key)
    if (current && current.awaitingFolder && current.port) {
      current.port.postMessage({ type: 'link', id: current.id, repo: current.pr.repo, path: message.path })
    }
  } else if (message.type === 'update-host') updateHost()
  else if (message.type === 'panel-opened') refreshEngines(false)
  else if (message.type === 'check-engines') refreshEngines(true)
  else if (message.type === 'check-head') checkHead(message.url)
})

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === 'loading') trackTab(tabId, tab.url)
})
chrome.tabs.onRemoved.addListener(tabId => trackTab(tabId, null))
