const SCROLL_STICK_DISTANCE_PX = 80
const TIMER_INTERVAL_MS = 1000
const SHORT_COMMIT_CHARS = 7
const MAX_RECENT_STORED = 8
const REVEAL_RETRIES = 10
const REVEAL_RETRY_MS = 500
const WAITING_ENTRY_KINDS = ['clone', 'choices']
const LINE_ANCHOR_PATTERN = /^#diff-([0-9a-f]{64})([LR])(\d+)(?:-[LR](\d+))?$/
const DIFF_PAGE_PATTERN = /^(https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+\/(?:files|changes))(?:[?#]|$)/
const REVIEW_WORDING =
  'Write it the way I would write it myself, in the language this repository uses for reviews, with no mention of AI or of this tool.'
const REVIEW_ACTIONS = [
  {
    label: 'Approve',
    variant: 'btn-primary',
    prompt: 'Approve this pull request on GitHub now. Add a short comment only if there is something worth saying. Then tell me the result.',
  },
  {
    label: 'Post findings',
    variant: '',
    prompt: `Post your findings to this pull request on GitHub as one review of type comment: inline comments for the findings that have a file and line in the diff, the rest in the review body. ${REVIEW_WORDING} Then give me the link.`,
  },
  {
    label: 'Request changes',
    variant: 'btn-danger',
    prompt: `Post your findings to this pull request on GitHub as one review that requests changes: inline comments for the findings that have a file and line in the diff, the rest in the review body. ${REVIEW_WORDING} Then give me the link.`,
  },
  {
    label: 'Draft review first',
    variant: 'btn-invisible',
    prompt: 'Show me the exact text of the review you would post to this pull request: the body and every inline comment with its file and line. Do not post anything yet.',
  },
]
const FILES_STARTER = {
  label: 'Which files matter?',
  prompt:
    'Which changed files deserve my attention first? Rank the files of this pull request by how much they matter for reviewing it: core logic, behaviour changes, security, data and public API first. Leave out lockfiles, generated code, snapshots, formatting-only changes and plain renames. Answer with a numbered list and nothing else: each item is the path with the line of the hunk that matters most, written as `path:line`, then one short sentence on why it matters.',
}
const CI_LABEL = 'Check CI'
const FINDING_MODES = ['review', 'update']
const COPIED_MS = 1500
const OWN_PR_HIDDEN_ACTIONS = ['Approve', 'Request changes']
const FIX_ALL_LABEL = 'Fix all findings'
const FIX_PROMPT_INTRO =
  'Fix this review finding. Make the smallest change that fixes it, keep the conventions of the repository, and add or update a test when there are tests for this code.'
const FINDING_POST_PROMPT = `Post only this one finding to this pull request on GitHub as a single review comment: inline on its file and line when the line is in the diff, otherwise as a general comment on the pull request. Post nothing else. ${REVIEW_WORDING} Then give me the link.`
const FALLBACK_ENGINES = [
  { id: 'claude', label: 'Claude', state: 'ready', available: true, fix: [], models: [{ id: 'default', label: 'Default' }] },
]

const elements = {
  label: document.getElementById('pr-label'),
  newReview: document.getElementById('new-review'),
  scroll: document.getElementById('scroll'),
  empty: document.getElementById('empty'),
  emptyTitle: document.getElementById('empty-title'),
  emptyText: document.getElementById('empty-text'),
  review: document.getElementById('review-button'),
  starters: document.getElementById('starters'),
  transcript: document.getElementById('transcript'),
  working: document.getElementById('working'),
  workingLabel: document.getElementById('working-label'),
  workingTimer: document.getElementById('working-timer'),
  stale: document.getElementById('stale'),
  staleText: document.getElementById('stale-text'),
  staleReview: document.getElementById('stale-review'),
  chips: document.getElementById('chips'),
  input: document.getElementById('input'),
  actions: document.getElementById('actions'),
  actionsNote: document.getElementById('actions-note'),
  send: document.getElementById('send-button'),
  footnote: document.getElementById('footnote'),
}

const view = {
  pr: null,
  tabId: null,
  url: null,
  chat: null,
  engines: FALLBACK_ENGINES,
  selection: DEFAULT_SELECTION,
  lastModels: {},
  recent: {},
  options: {},
  pageText: '',
  dismissedAnchor: null,
  pendingReveal: null,
  anchors: new Map(),
  anchoredFiles: null,
  renderedId: null,
  renderedCount: 0,
  textMessage: null,
  textIndex: -1,
  textLength: 0,
  steps: null,
  timeline: null,
  stage: null,
}

function element(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function isRunning() {
  return Boolean(view.chat && view.chat.running)
}

function hasEntries() {
  return Boolean(view.chat && view.chat.entries.length)
}

function currentEngine() {
  return view.engines.find(engine => engine.id === view.selection.engine) || view.engines[0]
}

function saveSelection() {
  renderPicker()
  syncControls()
  return chrome.storage.local.set({ selection: view.selection, lastModels: view.lastModels, recent: view.recent })
}

function selectEngine(id) {
  view.selection = { engine: id, model: view.lastModels[id] || DEFAULT_SELECTION.model }
  return saveSelection()
}

function selectModel(id) {
  const { engine } = view.selection
  view.selection = { engine, model: id }
  view.lastModels = { ...view.lastModels, [engine]: id }
  view.recent = { ...view.recent, [engine]: [id, ...(view.recent[engine] || []).filter(model => model !== id)].slice(0, MAX_RECENT_STORED) }
  saveSelection()
}

function setOption(name, value) {
  view.options = { ...view.options, [name]: value }
  chrome.storage.local.set({ options: view.options })
  render()
}

function recheckEngines() {
  chrome.runtime.sendMessage({ type: 'check-engines' })
}

async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

async function refreshAnchors() {
  const files = (view.chat && view.chat.files) || []
  if (files === view.anchoredFiles) return
  view.anchoredFiles = files
  const anchors = new Map()
  for (const path of files) anchors.set(await sha256(path), path)
  if (view.anchoredFiles !== files) return
  view.anchors = anchors
  renderChips()
}

function lineSelection() {
  if (!view.url) return null
  const hashStart = view.url.indexOf('#')
  const match = hashStart < 0 ? null : view.url.slice(hashStart).match(LINE_ANCHOR_PATTERN)
  if (!match || view.url.slice(hashStart) === view.dismissedAnchor) return null
  const start = Number(match[3])
  const end = Math.max(start, Number(match[4] || match[3]))
  const path = view.anchors.get(match[1])
  const lines = start === end ? `${start}` : `${start}-${end}`
  return { selection: { anchor: match[1], side: match[2], start, end }, label: path ? `${path}:${lines}` : `Lines ${lines}` }
}

function activeSelection() {
  if (view.pageText) {
    const lines = view.pageText.split('\n').length
    return { selection: { text: view.pageText }, label: `Selected text, ${lines} ${lines === 1 ? 'line' : 'lines'}` }
  }
  return lineSelection()
}

function dismissSelection() {
  if (view.pageText) view.pageText = ''
  else view.dismissedAnchor = view.url.slice(view.url.indexOf('#'))
  renderChips()
}

function renderChips() {
  const active = view.pr ? activeSelection() : null
  elements.chips.hidden = !active
  elements.chips.replaceChildren()
  if (!active) return
  const chip = element('span', 'chip')
  const dismiss = element('button', 'chip-dismiss', '×')
  dismiss.type = 'button'
  dismiss.setAttribute('aria-label', 'Remove the selection')
  dismiss.addEventListener('click', dismissSelection)
  chip.append(element('span', 'chip-label', active.label), dismiss)
  elements.chips.append(chip)
}

function startSteps(title) {
  if (view.steps) view.steps.details.classList.add('done')
  if (!view.timeline) {
    view.timeline = element('div', 'timeline')
    elements.transcript.append(view.timeline)
  }
  const details = element('details', 'steps')
  const summary = element('summary')
  const latest = element('span', 'steps-latest')
  const count = element('span', 'steps-count')
  const list = element('div', 'steps-list')
  summary.append(element('span', 'steps-status'), element('span', 'steps-title', title), latest, count)
  details.append(summary, list)
  view.timeline.append(details)
  view.steps = { details, latest, count, list, total: 0 }
}

function appendStep(entry) {
  if (!view.steps) startSteps('')
  view.steps.total += 1
  view.steps.latest.textContent = entry.text
  view.steps.count.textContent = view.steps.total > 1 ? `+${view.steps.total - 1}` : ''
  const line = element('div', 'step', entry.text)
  if (entry.detail && entry.detail !== entry.text) line.title = entry.detail
  view.steps.list.append(line)
}

function renderWorking() {
  if (!isRunning()) {
    for (const unfinished of elements.transcript.querySelectorAll('.steps:not(.done)')) unfinished.classList.add('done')
  }
  const lastEntry = view.chat && view.chat.entries[view.chat.entries.length - 1]
  const running = isRunning() && !WAITING_ENTRY_KINDS.includes(lastEntry && lastEntry.kind)
  elements.working.hidden = !running
  if (!running) return
  elements.workingLabel.textContent = `${view.stage || 'Working'}…`
  elements.workingTimer.textContent = view.chat.startedAt ? formatDuration(Date.now() - view.chat.startedAt) : ''
}

function choiceButton(choices, label, message) {
  const button = element('button', '', label)
  button.type = 'button'
  button.addEventListener('click', () => {
    choices.querySelectorAll('button').forEach(choice => (choice.disabled = true))
    chrome.runtime.sendMessage({ ...message, key: view.pr.key })
  })
  choices.append(button)
}

function appendChoices(entry) {
  const callout = element('div', 'callout', `Several local clones of ${entry.repo} were found. Choose one:`)
  const choices = element('div', 'choices')
  for (const candidate of entry.candidates) {
    const label = candidate.branch ? `${candidate.path} (${candidate.branch})` : candidate.path
    choiceButton(choices, label, { type: 'choose-folder', path: candidate.path })
  }
  callout.append(choices)
  elements.transcript.append(callout)
}

function appendClone(entry) {
  const name = entry.repo.split('/')[1]
  const callout = element('div', 'callout', `No local clone of ${entry.repo} was found. Clone it to review here?`)
  const choices = element('div', 'choices')
  for (const root of entry.roots) choiceButton(choices, `Clone into ${root}/${name}`, { type: 'clone-repo', root })
  callout.append(choices)
  elements.transcript.append(callout)
}

function appendLimit(entry) {
  const limited = view.engines.find(engine => engine.id === entry.engine)
  const callout = element('div', 'callout limit')
  callout.append(element('div', 'callout-title', `${limited ? limited.label : 'Agent'} usage limit reached`))
  if (entry.resetsAt) {
    callout.append(element('div', '', `The ${limitWindowLabel(entry.window)} limit resets at ${formatReset(entry.resetsAt)}.`))
  }
  callout.append(element('div', 'callout-detail', entry.text))
  const choices = element('div', 'choices')
  for (const engine of view.engines) {
    if (engine.id === entry.engine || !engine.available || (entry.request.action && engine.readonly)) continue
    const button = element('button', '', `Continue with ${engine.label}`)
    button.type = 'button'
    button.addEventListener('click', async () => {
      await selectEngine(engine.id)
      start(entry.request)
    })
    choices.append(button)
  }
  callout.append(choices)
  elements.transcript.append(callout)
}

function findingActions(entry, index, item, number) {
  const source = findingSource(entry.text, item)
  const row = element('div', 'finding-actions')
  const copy = element('button', 'link', 'Copy')
  copy.type = 'button'
  copy.addEventListener('click', async () => {
    await navigator.clipboard.writeText(source)
    copy.textContent = 'Copied'
    setTimeout(() => (copy.textContent = 'Copy'), COPIED_MS)
  })
  const post = element('button', 'link finding-post', 'Post to PR')
  post.type = 'button'
  post.dataset.posts = 'true'
  post.dataset.finding = `${index}:${number}`
  post.addEventListener('click', () => {
    start({
      mode: 'ask',
      text: `${FINDING_POST_PROMPT}\n\n<finding>\n${source}\n</finding>`,
      label: `Post finding ${number}`,
      action: true,
      finding: post.dataset.finding,
    })
  })
  const fix = element('button', 'link finding-fix', 'Fix')
  fix.type = 'button'
  fix.dataset.posts = 'true'
  fix.addEventListener('click', () => start({ mode: 'fix', text: source, label: `Fix finding ${number}`, action: true }))
  const fixPrompt = element('button', 'link finding-fix-prompt', 'Copy fix prompt')
  fixPrompt.type = 'button'
  fixPrompt.addEventListener('click', async () => {
    await navigator.clipboard.writeText(`${FIX_PROMPT_INTRO} It is from the review of ${view.url.split('#')[0]}\n\n${source}`)
    fixPrompt.textContent = 'Copied'
    setTimeout(() => (fixPrompt.textContent = 'Copy fix prompt'), COPIED_MS)
  })
  row.append(copy, post, fix, fixPrompt)
  return row
}

function renderAnswer(entry, index) {
  const container = renderMarkdown(entry.text)
  if (!FINDING_MODES.includes(entry.mode)) return container
  container.querySelectorAll(':scope > ol > li[data-lines]').forEach((item, position) => {
    item.append(findingActions(entry, index, item, position + 1))
  })
  return container
}

function appendEntry(entry, index) {
  if (entry.kind === 'step') {
    appendStep(entry)
    return
  }
  if (entry.kind === 'stage') {
    startSteps(entry.text)
    view.stage = entry.text
    return
  }
  if (view.steps) view.steps.details.classList.add('done')
  view.steps = null
  view.timeline = null
  view.stage = null
  if (entry.kind === 'user') {
    const message = element('div', 'message user')
    message.append(element('div', 'bubble', entry.text))
    elements.transcript.append(message)
  } else if (entry.kind === 'text') {
    const author = view.engines.find(engine => engine.id === entry.engine)
    const message = element('div', 'message assistant')
    message.append(element('div', 'comment-header', author ? author.label : 'Agent'), renderAnswer(entry, index))
    elements.transcript.append(message)
    view.textMessage = message
    view.textIndex = index
    view.textLength = entry.text.length
  } else if (entry.kind === 'summary') {
    const meta = element('div', 'meta', entry.text)
    if (entry.detail) meta.title = entry.detail
    elements.transcript.append(meta)
  } else if (entry.kind === 'choices') appendChoices(entry)
  else if (entry.kind === 'clone') appendClone(entry)
  else if (entry.kind === 'limit') appendLimit(entry)
  else elements.transcript.append(element('div', entry.kind === 'error' ? 'callout error' : 'callout', entry.text))
}

function resetTranscript() {
  elements.transcript.replaceChildren()
  view.renderedId = null
  view.renderedCount = 0
  view.textMessage = null
  view.textIndex = -1
  view.textLength = 0
  view.steps = null
  view.timeline = null
  view.stage = null
}

function refreshGrowingText(chat) {
  const growing = chat.entries[view.textIndex]
  if (!growing || growing.kind !== 'text' || growing.text.length === view.textLength) return
  view.textMessage.querySelector('.markdown').replaceWith(renderAnswer(growing, view.textIndex))
  view.textLength = growing.text.length
}

function renderTranscript() {
  const { chat } = view
  if (chat.id !== view.renderedId || chat.entries.length < view.renderedCount) {
    resetTranscript()
    view.renderedId = chat.id
  }
  const { scroll } = elements
  const stick = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < SCROLL_STICK_DISTANCE_PX
  const fresh = view.renderedCount === 0
  refreshGrowingText(chat)
  for (let index = view.renderedCount; index < chat.entries.length; index += 1) appendEntry(chat.entries[index], index)
  view.renderedCount = chat.entries.length
  renderWorking()
  if (stick || fresh) scroll.scrollTop = scroll.scrollHeight
}

function renderEmpty() {
  resetTranscript()
  elements.working.hidden = true
  elements.emptyTitle.textContent = view.pr ? 'Review this pull request?' : 'No pull request here'
  elements.emptyText.textContent = view.pr
    ? 'Runs in your local clone, with the project instructions and memory. On your own pull request it can also fix what it finds.'
    : 'Open a pull request on GitHub to review it.'
  elements.review.textContent = view.pr ? `Review ${view.pr.label}` : ''
}

function isStale() {
  const { chat } = view
  return Boolean(chat && chat.reviewHead && chat.latestHead && chat.latestHead !== chat.reviewHead)
}

function renderStale() {
  const stale = isStale() && !isRunning()
  elements.stale.hidden = !stale
  if (!stale) return
  const from = view.chat.reviewHead.slice(0, SHORT_COMMIT_CHARS)
  const to = view.chat.latestHead.slice(0, SHORT_COMMIT_CHARS)
  elements.staleText.textContent = `New commits were pushed since this review (${from} → ${to}).`
}

function syncControls() {
  const running = isRunning()
  const enabled = Boolean(view.pr)
  const engine = currentEngine()
  elements.input.disabled = !enabled
  if (!view.pr) elements.input.placeholder = 'Open a pull request on GitHub'
  else elements.input.placeholder = hasEntries() ? 'Reply…' : 'Ask about this pull request'
  elements.send.disabled = !enabled || (!running && !elements.input.value.trim())
  elements.send.classList.toggle('stop', running)
  elements.send.setAttribute('aria-label', running ? 'Stop' : 'Send')
  setPickerDisabled(running)
  const lastEntry = view.chat && view.chat.entries[view.chat.entries.length - 1]
  const reviewed = Boolean(lastEntry && lastEntry.completed && view.chat.hasReview)
  const showActions = reviewed && !running && Boolean(view.pr)
  elements.actions.hidden = !showActions
  const posted = (view.chat && view.chat.posted) || []
  for (const button of document.querySelectorAll('[data-posts]')) button.disabled = Boolean(engine.readonly) || running
  for (const button of elements.transcript.querySelectorAll('.finding-post')) {
    button.textContent = posted.includes(button.dataset.finding) ? 'Post again' : 'Post to PR'
  }
  const fixable = Boolean(view.chat && view.chat.fixable)
  const own = Boolean(view.chat && view.chat.own)
  for (const button of document.querySelectorAll('.finding-fix, [data-fix-all]')) button.hidden = !fixable
  for (const button of elements.transcript.querySelectorAll('.finding-fix-prompt')) button.hidden = fixable
  for (const button of elements.actions.querySelectorAll('[data-reviewer]')) button.hidden = own
  elements.actionsNote.hidden = !showActions || !engine.readonly
  elements.actionsNote.textContent = `${engine.label} runs read-only here. Pick another agent to post the review; it gets this conversation as context.`
  elements.newReview.hidden = !hasEntries() || running
  elements.review.hidden = !view.pr
  elements.starters.hidden = !view.pr
}

function render() {
  elements.label.textContent = view.pr ? view.pr.label : 'PR Sidekick'
  elements.empty.hidden = hasEntries()
  if (hasEntries()) renderTranscript()
  else renderEmpty()
  const folder = view.chat && view.chat.folder
  const place = view.options.worktree ? ' · isolated worktree' : ''
  elements.footnote.textContent = folder ? `Runs locally in ${folder}${place}` : `Runs locally with your own coding agent${place}`
  renderStale()
  renderChips()
  refreshAnchors()
  syncControls()
}

async function loadChat() {
  if (!view.pr) {
    view.chat = null
    render()
    return
  }
  const { key } = view.pr
  const stored = await chrome.storage.session.get(chatStorageKey(key))
  if (!view.pr || view.pr.key !== key) return
  view.chat = stored[chatStorageKey(key)] || null
  render()
  checkHead()
}

function checkHead() {
  if (view.pr && view.chat && view.chat.reviewHead && !isRunning()) chrome.runtime.sendMessage({ type: 'check-head', url: view.url })
}

async function refreshActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  const pullRequest = parsePullRequest(tab && tab.url)
  const sameTab = Boolean(tab) && tab.id === view.tabId
  view.tabId = tab ? tab.id : null
  view.url = tab ? tab.url : null
  if (!sameTab) view.pageText = ''
  if ((pullRequest && pullRequest.key) === (view.pr && view.pr.key)) {
    renderChips()
    checkHead()
    return
  }
  view.pr = pullRequest
  view.pageText = ''
  view.dismissedAnchor = null
  await loadChat()
}

function start(request) {
  if (!view.pr || isRunning()) return
  chrome.runtime.sendMessage({ type: 'start', url: view.url, tabId: view.tabId, request })
}

function submitInput() {
  if (isRunning()) {
    chrome.runtime.sendMessage({ type: 'cancel', key: view.pr.key })
    return
  }
  const text = elements.input.value.trim()
  if (!text) return
  const active = activeSelection()
  elements.input.value = ''
  resizeInput()
  start({ mode: 'ask', text, selection: active ? active.selection : undefined, selectionLabel: active ? active.label : undefined })
  if (active) dismissSelection()
}

function resizeInput() {
  elements.input.style.height = 'auto'
  elements.input.style.height = `${elements.input.scrollHeight}px`
}

function sendReveal(tabId, reveal, attempt = 0) {
  chrome.tabs.sendMessage(tabId, reveal).catch(() => {
    if (attempt < REVEAL_RETRIES) setTimeout(() => sendReveal(tabId, reveal, attempt + 1), REVEAL_RETRY_MS)
  })
}

async function openFile(path, line, endLine) {
  if (!view.pr || view.tabId === null) return
  const { repo, number } = view.pr
  const files = (view.chat && view.chat.files) || []
  const head = view.chat && view.chat.head
  if (files.length && !files.includes(path) && head) {
    const encoded = path.split('/').map(encodeURIComponent).join('/')
    const lines = endLine > line ? `L${line}-L${endLine}` : `L${line}`
    chrome.tabs.create({ url: `https://github.com/${repo}/blob/${head}/${encoded}#${lines}` })
    return
  }
  const anchor = await sha256(path)
  const reveal = { type: 'reveal', anchor, line, endLine }
  if (DIFF_PAGE_PATTERN.test(view.url || '')) {
    sendReveal(view.tabId, reveal)
    return
  }
  view.pendingReveal = reveal
  chrome.tabs.update(view.tabId, { url: `https://github.com/${repo}/pull/${number}/files#diff-${anchor}R${line}` })
}

function addAction(container, label, variant, request, posts) {
  const button = element('button', `btn btn-sm ${variant}`.trim(), label)
  button.type = 'button'
  if (posts) button.dataset.posts = 'true'
  if (OWN_PR_HIDDEN_ACTIONS.includes(label)) button.dataset.reviewer = 'true'
  if (label === FIX_ALL_LABEL) button.dataset.fixAll = 'true'
  button.addEventListener('click', () => start(request))
  container.append(button)
}

elements.review.addEventListener('click', () => start({ mode: 'review' }))
elements.newReview.addEventListener('click', () => start({ mode: 'review' }))
elements.staleReview.addEventListener('click', () => start({ mode: 'update', since: view.chat.reviewHead }))
elements.send.addEventListener('click', submitInput)
elements.input.addEventListener('input', () => {
  resizeInput()
  syncControls()
})
elements.input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    submitInput()
  }
})
elements.transcript.addEventListener('click', event => {
  const link = event.target.closest('a.file-link')
  if (!link) return
  event.preventDefault()
  openFile(link.dataset.path, Number(link.dataset.line), Number(link.dataset.endLine))
})

for (const action of REVIEW_ACTIONS) {
  const posts = action.label !== 'Draft review first'
  addAction(elements.actions, action.label, action.variant, { mode: 'ask', text: action.prompt, label: action.label, action: posts }, posts)
}
addAction(elements.actions, FIX_ALL_LABEL, 'btn-primary', { mode: 'fix', text: '', label: FIX_ALL_LABEL, action: true }, true)
addAction(elements.actions, CI_LABEL, '', { mode: 'ci' }, false)
addAction(elements.starters, FILES_STARTER.label, '', { mode: 'ask', text: FILES_STARTER.prompt, label: FILES_STARTER.label }, false)
addAction(elements.starters, CI_LABEL, '', { mode: 'ci' }, false)

chrome.tabs.onActivated.addListener(refreshActiveTab)
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url || changeInfo.status === 'loading') refreshActiveTab()
  if (changeInfo.status !== 'complete' || tabId !== view.tabId || !view.pendingReveal) return
  sendReveal(tabId, view.pendingReveal)
  view.pendingReveal = null
})
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message.type !== 'selection' || !sender.tab || sender.tab.id !== view.tabId) return
  view.pageText = message.text
  renderChips()
})
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local') {
    if (changes.engines && changes.engines.newValue) {
      view.engines = changes.engines.newValue
      renderPicker()
      syncControls()
    } else if (changes.enginesCheckedAt) renderPicker()
    return
  }
  const chatChange = view.pr && changes[chatStorageKey(view.pr.key)]
  if (!chatChange) return
  const wasRunning = isRunning()
  view.chat = chatChange.newValue || null
  render()
  if (wasRunning && !isRunning()) checkHead()
})

async function initialize() {
  const local = await chrome.storage.local.get(['engines', 'selection', 'lastModels', 'recent', 'options'])
  view.engines = local.engines || FALLBACK_ENGINES
  view.selection = local.selection || DEFAULT_SELECTION
  view.lastModels = local.lastModels || {}
  view.recent = local.recent || {}
  view.options = local.options || {}
  renderPicker()
  render()
  chrome.runtime.sendMessage({ type: 'panel-opened' })
  await refreshActiveTab()
}

setInterval(renderWorking, TIMER_INTERVAL_MS)
initialize()
