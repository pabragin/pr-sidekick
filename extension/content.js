const PR_PATH_PATTERN = /^\/[^/]+\/[^/]+\/pull\/\d+/
const BUTTON_ID = 'pr-sidekick-button'
const LOCATION_CHECK_INTERVAL_MS = 1000
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'
const SELECTION_DELAY_MS = 250
const REVEAL_POLL_MS = 200
const REVEAL_FILE_TIMEOUT_MS = 10000
const REVEAL_LINE_TIMEOUT_MS = 10000
const REVEAL_MARK_MS = 4000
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

function createButton() {
  const button = document.createElement('button')
  button.id = BUTTON_ID
  button.type = 'button'
  button.append(createMark(), 'Review with Sidekick')
  button.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'review-request', url: location.href })
  })
  return button
}

function syncButton() {
  const existing = document.getElementById(BUTTON_ID)
  const onPullRequest = PR_PATH_PATTERN.test(location.pathname)
  if (onPullRequest && !existing) document.body.appendChild(createButton())
  if (!onPullRequest && existing) existing.remove()
}

function reportSelection() {
  if (!PR_PATH_PATTERN.test(location.pathname)) return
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
  const file = await waitFor(() => document.getElementById(`diff-${anchor}`), REVEAL_FILE_TIMEOUT_MS)
  if (!file) return { found: false }
  file.scrollIntoView({ block: 'start' })
  const cell = await openLine(file, anchor, line)
  if (!cell) return { found: false }
  markRows(file, anchor, line, endLine || line)
  await wait(REVEAL_POLL_MS)
  cell.scrollIntoView({ block: 'center' })
  return { found: true }
}

syncButton()
setInterval(syncButton, LOCATION_CHECK_INTERVAL_MS)
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.type !== 'reveal') return false
  revealLine(message).then(respond)
  return true
})
document.addEventListener('selectionchange', () => {
  clearTimeout(selectionTimer)
  selectionTimer = setTimeout(reportSelection, SELECTION_DELAY_MS)
})
