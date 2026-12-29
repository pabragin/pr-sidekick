const BUTTON_LABELS = [
  [/^\/[^/]+\/[^/]+\/pull\/\d+/, 'Review with Sidekick'],
  [/^\/[^/]+\/[^/]+\/issues\/\d+/, 'Investigate with Sidekick'],
]
const REPOSITORY_PATH_PATTERN = /^\/[^/]+\/[^/]+/
const BUTTON_ID = 'pr-sidekick-button'
const LOCATION_CHECK_INTERVAL_MS = 1000
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'
const SELECTION_DELAY_MS = 250
const REVEAL_POLL_MS = 200
const REVEAL_FILE_TIMEOUT_MS = 10000
const REVEAL_LINE_TIMEOUT_MS = 10000
const REVEAL_MARK_MS = 4000
const REVEAL_SCROLL_PASSES = 3
const REVEAL_SETTLE_MS = 350
const MAX_MARKED_LINES = 200
const REVEALED_CLASS = 'pr-sidekick-revealed'
const THREAD_EXPAND_SELECTOR = 'button[data-telemetry-action="pull_requests.thread.expand"]'
const EXPAND_FILE_PATTERN = /^\s*Expand file(?! (up|down))/i
const LOAD_DIFF_PATTERN = /Load diff/i
const EXPAND_LINES_PATTERN = /^\s*Expand all lines/i
const MAX_SELECTION_CHARS = 20000
const MARK_PATH =
  'M29 34a11 11 0 1 0 22 0a11 11 0 1 0-22 0M29 96a11 11 0 1 0 22 0a11 11 0 1 0-22 0M77 96a11 11 0 1 0 22 0a11 11 0 1 0-22 0M40 45v40M88 85V62q0-16-16-16h-8M73 35 62 46l11 11'

let reportedSelection = ''
let ownButton = null
const TITLE_MARKS = { running: '⏳ ', done: '✅ ' }
let titleMark = ''
let syncTimer = null
let selectionTimer = null

function createMark() {
  const icon = document.createElementNS(SVG_NAMESPACE, 'svg')
  const path = document.createElementNS(SVG_NAMESPACE, 'path')
  icon.setAttribute('viewBox', '0 0 128 128')
  icon.setAttribute('aria-hidden', 'true')
  path.setAttribute('d', MARK_PATH)
  path.setAttribute('fill', 'none')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', '11')
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('stroke-linejoin', 'round')
  icon.append(path)
  return icon
}

function markTitle(state) {
  const bare = titleMark && document.title.startsWith(titleMark) ? document.title.slice(titleMark.length) : document.title
  titleMark = TITLE_MARKS[state] || ''
  document.title = titleMark + bare
}

function isAlive() {
  return Boolean(chrome.runtime && chrome.runtime.id)
}

function retire() {
  clearInterval(syncTimer)
  clearTimeout(selectionTimer)
  document.removeEventListener('selectionchange', scheduleSelectionReport)
  if (ownButton) ownButton.remove()
}

function pageButtonLabel() {
  const match = BUTTON_LABELS.find(([pattern]) => pattern.test(location.pathname))
  return match ? match[1] : null
}

function createButton(label) {
  const button = document.createElement('button')
  button.id = BUTTON_ID
  button.type = 'button'
  button.dataset.label = label
  button.append(createMark(), label)
  button.addEventListener('click', event => {
    if (!event.isTrusted) return
    if (isAlive()) chrome.runtime.sendMessage({ type: 'review-request', url: location.href })
    else retire()
  })
  return button
}

function syncButton() {
  if (!isAlive()) {
    retire()
    return
  }
  if (titleMark && !document.title.startsWith(titleMark)) document.title = titleMark + document.title
  const existing = document.getElementById(BUTTON_ID)
  const label = pageButtonLabel()
  const current = existing && existing === ownButton && existing.dataset.label === label
  if (existing && !current) existing.remove()
  if (label && !current) {
    ownButton = createButton(label)
    document.body.appendChild(ownButton)
  }
}

function scheduleSelectionReport() {
  clearTimeout(selectionTimer)
  selectionTimer = setTimeout(reportSelection, SELECTION_DELAY_MS)
}

function reportSelection() {
  if (!isAlive() || !REPOSITORY_PATH_PATTERN.test(location.pathname)) return
  const text = String(document.getSelection() || '').trim()
  if (text === reportedSelection) return
  reportedSelection = text
  chrome.runtime.sendMessage({ type: 'selection', text: text.slice(0, MAX_SELECTION_CHARS) }).catch(() => {})
}

function wait(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds))
}

async function waitFor(find, timeout) {
  const deadline = Date.now() + timeout
  let found = find()
  while (!found && Date.now() < deadline) {
    await wait(REVEAL_POLL_MS)
    found = find()
  }
  return found
}

function buttonLabel(button) {
  const labelledBy = button.getAttribute('aria-labelledby')
  const labels = labelledBy ? labelledBy.split(' ').map(id => document.getElementById(id)) : []
  return [button.getAttribute('aria-label'), ...labels.map(label => label && label.textContent), button.textContent].filter(Boolean).join(' ')
}

function findButton(container, pattern) {
  return [...container.querySelectorAll('button')].find(button => pattern.test(buttonLabel(button)))
}

function findLineCell(file, anchor, line) {
  for (const side of ['right', 'left']) {
    const cell = file.querySelector(`[data-diff-cell="line-number"][data-diff-side="${side}"][data-line-number="${line}"]`)
    if (cell) return cell
  }
  return document.getElementById(`diff-${anchor}R${line}`)
}

async function openLine(file, anchor, line) {
  const openers = [
    () => findButton(file, EXPAND_FILE_PATTERN),
    () => findButton(file, LOAD_DIFF_PATTERN),
    () => file.querySelector('.js-expand-all-difflines-button') || findButton(file, EXPAND_LINES_PATTERN),
  ]
  const used = new Set()
  const deadline = Date.now() + REVEAL_LINE_TIMEOUT_MS
  let cell = findLineCell(file, anchor, line)
  while (!cell && Date.now() < deadline) {
    const next = openers.findIndex((opener, index) => !used.has(index) && opener())
    if (next >= 0) {
      used.add(next)
      openers[next]().click()
    }
    await wait(REVEAL_POLL_MS)
    cell = findLineCell(file, anchor, line)
  }
  return cell
}

function markRows(file, anchor, line, endLine) {
  const rows = []
  for (let current = line; current <= Math.min(endLine, line + MAX_MARKED_LINES); current += 1) {
    const cell = findLineCell(file, anchor, current)
    if (cell && cell.closest('tr')) rows.push(cell.closest('tr'))
  }
  for (const row of rows) {
    row.classList.add(REVEALED_CLASS)
    for (const expand of row.querySelectorAll(THREAD_EXPAND_SELECTOR)) expand.click()
  }
  setTimeout(() => rows.forEach(row => row.classList.remove(REVEALED_CLASS)), REVEAL_MARK_MS)
}

async function revealLine({ anchor, line, endLine }) {
  if (!document.getElementById(`diff-${anchor}`)) location.hash = `#diff-${anchor}`
  const file = await waitFor(() => document.getElementById(`diff-${anchor}`), REVEAL_FILE_TIMEOUT_MS)
  if (!file) return { found: false }
  file.scrollIntoView({ block: 'start' })
  if (!(await openLine(file, anchor, line))) return { found: false }
  markRows(file, anchor, line, endLine || line)
  for (let pass = 0; pass < REVEAL_SCROLL_PASSES; pass += 1) {
    await wait(REVEAL_SETTLE_MS)
    const cell = findLineCell(file, anchor, line)
    if (cell) cell.scrollIntoView({ block: 'center' })
  }
  return { found: true }
}

syncButton()
syncTimer = setInterval(syncButton, LOCATION_CHECK_INTERVAL_MS)
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.type === 'run-state') markTitle(message.state)
  if (message.type === 'page-login') respond((document.querySelector('meta[name="user-login"]') || {}).content || '')
  if (message.type !== 'reveal') return false
  revealLine(message).then(respond)
  return true
})
document.addEventListener('selectionchange', scheduleSelectionReport)
