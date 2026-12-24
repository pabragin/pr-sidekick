const SCROLL_STICK_DISTANCE_PX = 80
const TIMER_INTERVAL_MS = 1000
const WAITING_ENTRY_KINDS = ['clone', 'choices']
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
const FALLBACK_ENGINES = [{ id: 'claude', label: 'Claude', available: true, models: [{ id: 'default', label: 'Default' }] }]

const elements = {
  label: document.getElementById('pr-label'),
  newReview: document.getElementById('new-review'),
  scroll: document.getElementById('scroll'),
  empty: document.getElementById('empty'),
  emptyTitle: document.getElementById('empty-title'),
  emptyText: document.getElementById('empty-text'),
  review: document.getElementById('review-button'),
  transcript: document.getElementById('transcript'),
  working: document.getElementById('working'),
  workingLabel: document.getElementById('working-label'),
  workingTimer: document.getElementById('working-timer'),
  input: document.getElementById('input'),
  model: document.getElementById('model'),
  actions: document.getElementById('actions'),
  send: document.getElementById('send-button'),
  footnote: document.getElementById('footnote'),
}

const view = {
  pr: null,
  tabId: null,
  url: null,
  chat: null,
  activeRun: null,
  engines: FALLBACK_ENGINES,
  selection: DEFAULT_SELECTION,
  renderedId: null,
  renderedCount: 0,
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

function isBusyElsewhere() {
  return Boolean(view.activeRun && view.pr && view.activeRun.key !== view.pr.key)
}

function hasEntries() {
  return Boolean(view.chat && view.chat.entries.length)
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

function appendChoices(entry) {
  const callout = element('div', 'callout', `Several local clones of ${entry.repo} were found. Choose one:`)
  const choices = element('div', 'choices')
  for (const candidate of entry.candidates) {
    const button = element('button', '', candidate.branch ? `${candidate.path} (${candidate.branch})` : candidate.path)
    button.type = 'button'
    button.addEventListener('click', () => {
      choices.querySelectorAll('button').forEach(choice => (choice.disabled = true))
      chrome.runtime.sendMessage({ type: 'choose-folder', path: candidate.path })
    })
    choices.append(button)
  }
  callout.append(choices)
  elements.transcript.append(callout)
}

function appendClone(entry) {
  const name = entry.repo.split('/')[1]
  const callout = element('div', 'callout', `No local clone of ${entry.repo} was found. Clone it to review here?`)
  const choices = element('div', 'choices')
  for (const root of entry.roots) {
    const button = element('button', '', `Clone into ${root}/${name}`)
    button.type = 'button'
    button.addEventListener('click', () => {
      choices.querySelectorAll('button').forEach(choice => (choice.disabled = true))
      chrome.runtime.sendMessage({ type: 'clone-repo', root })
    })
    choices.append(button)
  }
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
    if (engine.id === entry.engine || !engine.available) continue
    const button = element('button', '', `Continue with ${engine.label}`)
    button.type = 'button'
    button.addEventListener('click', async () => {
      view.selection = { engine: engine.id, model: engine.models[0].id }
      await chrome.storage.local.set({ selection: view.selection })
      renderPicker()
      start(entry.request.mode, entry.request.text)
    })
    choices.append(button)
  }
  callout.append(choices)
  elements.transcript.append(callout)
}

function appendEntry(entry) {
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
    message.append(element('div', 'comment-header', author ? author.label : 'Agent'), renderMarkdown(entry.text))
    elements.transcript.append(message)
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
  view.steps = null
  view.timeline = null
  view.stage = null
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
  for (const entry of chat.entries.slice(view.renderedCount)) appendEntry(entry)
  view.renderedCount = chat.entries.length
  renderWorking()
  if (stick || fresh) scroll.scrollTop = scroll.scrollHeight
}

function renderEmpty() {
  resetTranscript()
  elements.working.hidden = true
  elements.emptyTitle.textContent = view.pr ? 'Review this pull request?' : 'No pull request here'
  elements.emptyText.textContent = view.pr
    ? 'Runs in your local clone, with the project instructions and memory.'
    : 'Open a pull request on GitHub to review it.'
  elements.review.textContent = view.pr ? `Review ${view.pr.label}` : ''
}

function syncControls() {
  const running = isRunning()
  const busyElsewhere = isBusyElsewhere()
  const enabled = Boolean(view.pr) && !busyElsewhere
  elements.input.disabled = !enabled
  if (!view.pr) elements.input.placeholder = 'Open a pull request on GitHub'
  else if (busyElsewhere) elements.input.placeholder = `Working on ${view.activeRun.label}…`
  else elements.input.placeholder = hasEntries() ? 'Reply…' : 'Ask about this pull request'
  elements.send.disabled = !enabled || (!running && !elements.input.value.trim())
  elements.send.classList.toggle('stop', running)
  elements.send.setAttribute('aria-label', running ? 'Stop' : 'Send')
  elements.model.disabled = running
  const lastEntry = view.chat && view.chat.entries[view.chat.entries.length - 1]
  const reviewed = Boolean(lastEntry && lastEntry.completed && view.chat.hasReview)
  elements.actions.hidden = !reviewed || running || busyElsewhere || !view.pr
  elements.newReview.hidden = !hasEntries() || running || busyElsewhere
  elements.review.hidden = !view.pr || busyElsewhere
}

function render() {
  elements.label.textContent = view.pr ? view.pr.label : 'PR Sidekick'
  elements.empty.hidden = hasEntries()
  if (hasEntries()) renderTranscript()
  else renderEmpty()
  const folder = view.chat && view.chat.folder
  elements.footnote.textContent = folder ? `Runs locally in ${folder}` : 'Runs locally with your own Claude Code or Codex'
  syncControls()
}

function renderPicker() {
  elements.model.replaceChildren()
  for (const engine of view.engines) {
    for (const model of engine.models) {
      const option = element('option', '', `${engine.label} · ${model.label}`)
      option.value = `${engine.id}:${model.id}`
      option.disabled = !engine.available
      elements.model.append(option)
    }
  }
  elements.model.value = `${view.selection.engine}:${view.selection.model}`
  if (elements.model.selectedIndex < 0) elements.model.selectedIndex = 0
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
}

async function refreshActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  const pullRequest = parsePullRequest(tab && tab.url)
  view.tabId = tab ? tab.id : null
  view.url = tab ? tab.url : null
  if ((pullRequest && pullRequest.key) === (view.pr && view.pr.key)) return
  view.pr = pullRequest
  await loadChat()
}

function start(mode, text, label) {
  if (!view.pr || isRunning() || isBusyElsewhere()) return
  chrome.runtime.sendMessage({ type: 'start', mode, text, label, url: view.url, tabId: view.tabId })
}

function submitInput() {
  if (isRunning()) {
    chrome.runtime.sendMessage({ type: 'cancel' })
    return
  }
  const text = elements.input.value.trim()
  if (!text) return
  elements.input.value = ''
  resizeInput()
  start('ask', text)
}

function resizeInput() {
  elements.input.style.height = 'auto'
  elements.input.style.height = `${elements.input.scrollHeight}px`
}

elements.review.addEventListener('click', () => start('review'))
elements.newReview.addEventListener('click', () => start('review'))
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
elements.model.addEventListener('change', () => {
  const [engine, model] = elements.model.value.split(':')
  view.selection = { engine, model }
  chrome.storage.local.set({ selection: view.selection })
})

for (const action of REVIEW_ACTIONS) {
  const button = element('button', `btn btn-sm ${action.variant}`.trim(), action.label)
  button.type = 'button'
  button.addEventListener('click', () => start('ask', action.prompt, action.label))
  elements.actions.append(button)
}

chrome.tabs.onActivated.addListener(refreshActiveTab)
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url || changeInfo.status === 'loading') refreshActiveTab()
})
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local') {
    if (changes.engines && changes.engines.newValue) {
      view.engines = changes.engines.newValue
      renderPicker()
    }
    return
  }
  if (changes.activeRun) view.activeRun = changes.activeRun.newValue || null
  const chatChange = view.pr && changes[chatStorageKey(view.pr.key)]
  if (chatChange) view.chat = chatChange.newValue || null
  if (changes.activeRun || chatChange) render()
})

async function initialize() {
  const [local, session] = await Promise.all([
    chrome.storage.local.get(['engines', 'selection']),
    chrome.storage.session.get('activeRun'),
  ])
  view.engines = local.engines || FALLBACK_ENGINES
  view.selection = local.selection || DEFAULT_SELECTION
  view.activeRun = session.activeRun || null
  renderPicker()
  render()
  chrome.runtime.sendMessage({ type: 'panel-opened' })
  await refreshActiveTab()
}

setInterval(renderWorking, TIMER_INTERVAL_MS)
initialize()
