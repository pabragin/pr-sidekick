const PR_PATH_PATTERN = /^\/[^/]+\/[^/]+\/pull\/\d+/
const BUTTON_ID = 'pr-sidekick-button'
const LOCATION_CHECK_INTERVAL_MS = 1000
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'
const SELECTION_DELAY_MS = 250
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

syncButton()
setInterval(syncButton, LOCATION_CHECK_INTERVAL_MS)
document.addEventListener('selectionchange', () => {
  clearTimeout(selectionTimer)
  selectionTimer = setTimeout(reportSelection, SELECTION_DELAY_MS)
})
