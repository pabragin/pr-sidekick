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
const SUGGESTION_WORDING =
  'When the fix for an inline finding is a small replacement you are sure of, add a GitHub suggestion block (```suggestion) with the exact new lines: attach that comment to exactly the lines it replaces and keep their indentation.'
const commitPin = commit =>
  `The review was made on commit ${commit}. Post with that commit as \`commit_id\`, so the comments stay on the code that was reviewed. If GitHub rejects that commit, stop and tell me instead of posting on another commit.`
const PINNED_ACTIONS = ['Post findings', 'Request changes']
const QUEUE_TTL_MS = 5 * 60 * 1000
const MEDIA_BLOCKS = 'p, li, td, th, h1, h2, h3, h4, h5, h6'
const loadedMedia = new Map()
const REVIEW_ACTIONS = [
  {
    label: 'Approve',
    variant: 'btn-primary',
    prompt: 'Approve this pull request on GitHub now. Add a short comment only if there is something worth saying. Then tell me the result.',
  },
  {
    label: 'Post findings',
    variant: '',
    prompt: `Post your findings to this pull request on GitHub as one review of type comment: inline comments for the findings that have a file and line in the diff, the rest in the review body. ${SUGGESTION_WORDING} ${REVIEW_WORDING} Then give me the link.`,
  },
  {
    label: 'Request changes',
    variant: 'btn-danger',
    prompt: `Post your findings to this pull request on GitHub as one review that requests changes: inline comments for the findings that have a file and line in the diff, the rest in the review body. ${SUGGESTION_WORDING} ${REVIEW_WORDING} Then give me the link.`,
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
const COMMENT_WORDING = 'Write it the way I would write it myself, in the language of this issue, with no mention of AI or of this tool.'
const ISSUE_FIX_LABEL = 'Fix and open a draft PR'
const ISSUE_ACTIONS = [
  {
    label: 'Post comment',
    variant: '',
    posts: true,
    prompt: `Post what you found as one comment on this issue on GitHub: what the cause is, where it is in the code and what you suggest. ${COMMENT_WORDING} Then give me the link.`,
  },
  {
    label: 'Draft comment first',
    variant: 'btn-invisible',
    posts: false,
    prompt: `Show me the exact text of the comment you would post on this issue. ${COMMENT_WORDING} Do not post anything yet.`,
  },
  {
    label: 'Plan the fix',
    variant: '',
    posts: false,
    prompt: 'Write a short plan for fixing this issue: the files and functions to change as `path:line`, the change in each, the tests to add, and the risks. Do not change anything yet.',
  },
]
const RELATED_STARTER = {
  label: 'Find related issues',
  prompt:
    'Search this repository on GitHub for issues and pull requests related to this one, open or closed: the same symptom or the same code. List each with its number, state and one line on how it relates, and say whether this issue looks like a duplicate.',
}
const PAGE_STARTER = {
  label: 'Explain this page',
  prompt: 'Explain what I am looking at on this page: what this code or folder is for, how it is used by the rest of the repository, and what is worth knowing before changing it.',
}
const WINDOWS = 'windows'
const WINDOWS_TEXT = 'PR Sidekick works on macOS and Linux for now: its local program is not ready for Windows.'
const SETUP_RECHECK_MS = 3000
const SETUP_TEXTS = {
  missing: {
    title: 'One command in a terminal',
    text: 'PR Sidekick runs your own coding agent on this computer, so it needs a small local program. The command installs it and says what else is missing. This panel continues on its own when it is done.',
  },
  outdated: {
    title: 'Update the local host',
    text: 'The local program is older than this extension. Run this in a terminal.',
    button: 'The local program is older than this extension. Update downloads the new version from GitHub and installs it.',
  },
}
const SETUP_PROBLEMS = [
  {
    pattern: /forbidden/i,
    title: 'The local program does not know this extension',
    text: 'It is installed, but for another copy of the extension. Run the command again in a terminal: it registers this one. This panel continues on its own when it is done.',
  },
  {
    pattern: /exited|failed to start|communicating/i,
    title: 'The local program does not start',
    text: 'It is registered, but it stops as soon as it starts: Python or one of its files may be missing. Run the command again in a terminal: it installs a fresh copy. This panel continues on its own when it is done.',
  },
]
const LOCAL_NOTE = 'Runs in your local clone, with the project instructions and memory.'
const EMPTY_TEXTS = {
  pr: {
    title: 'Review this pull request?',
    text: `${LOCAL_NOTE} On your own pull request it can also fix what it finds.`,
    placeholder: 'Ask about this pull request',
  },
  issue: { title: 'Look into this issue?', text: `${LOCAL_NOTE} The agent reads the issue and its comments.`, placeholder: 'Ask about this issue' },
  repo: { title: 'Ask about this repository', text: `${LOCAL_NOTE} The agent knows which page you are on.`, placeholder: 'Ask about this repository' },
  none: { title: 'Nothing to look at here', text: 'Open a repository, an issue or a pull request on GitHub.', placeholder: '' },
}
const FINDING_MODES = ['review', 'update']
const COPIED_MS = 1500
const FIX_ALL_LABEL = 'Fix all findings'
const CI_FIX_LABEL = 'Fix the failing checks'
const CI_FIX_TEXT = 'The failing checks you explained above that this pull request caused. Leave the flaky and the unclear ones alone.'
const CI_POST_LABEL = 'Post the CI findings'
const CI_POST_PROMPT = `Post one general comment on this pull request on GitHub that says which checks fail because of this pull request and why, from your explanation above: the cause with \`path:line\` where you cited code, and the short fix when there is one. Leave out the checks you judged flaky or unclear. Post nothing else. ${REVIEW_WORDING} Then give me the link.`
const OWN_PR_HIDDEN_ACTIONS = ['Approve', 'Request changes', CI_POST_LABEL]
const FIXING_ACTIONS = [FIX_ALL_LABEL, CI_FIX_LABEL]
const THREADS_LABEL = 'Address review comments'
const THREADS_REPLY_LABEL = 'Reply in the threads'
const DESCRIPTION_LABEL = 'Write the description'
const DESCRIPTION_PROMPT =
  'Draft a title and a description for this pull request from its diff and its commits. Follow the pull request template and the style of this repository, write it the way I would write it myself, with no mention of AI or of this tool. Show me the title and the description exactly as they would appear. Do not change anything on GitHub yet.'
const DESCRIPTION_UPDATE_LABEL = 'Update the pull request'
const AUTHOR_ACTIONS = [THREADS_LABEL, DESCRIPTION_LABEL, DESCRIPTION_UPDATE_LABEL]
const DESCRIPTION_UPDATE_PROMPT =
  'Set the title and the description of this pull request on GitHub to the ones you drafted above, with `gh pr edit`. Change nothing else. Then give me the link.'
const THREADS_REPLY_PROMPT =
  'Post the replies you drafted above in their review threads on GitHub, one reply per thread, and nothing else. Use `gh api repos/OWNER/REPO/pulls/NUMBER/comments/ID/replies -f body=...` with the id of the first comment of the thread; list the review comments with `gh api repos/OWNER/REPO/pulls/NUMBER/comments` if you do not have the ids. Do not resolve the threads. Then give me the links.'
const FIX_PROMPT_INTRO =
  'Fix this review finding. Make the smallest change that fixes it, keep the conventions of the repository, and add or update a test when there are tests for this code.'
const FINDING_POST_PROMPT = `Post only this one finding to this pull request on GitHub as a single review comment: inline on its file and line when the line is in the diff, otherwise as a general comment on the pull request. Post nothing else. ${SUGGESTION_WORDING} ${REVIEW_WORDING} Then give me the link.`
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
  queue: document.getElementById('queue'),
  activity: document.getElementById('activity'),
  queueList: document.getElementById('queue-list'),
  transcript: document.getElementById('transcript'),
  working: document.getElementById('working'),
  workingLabel: document.getElementById('working-label'),
  workingTimer: document.getElementById('working-timer'),
  stale: document.getElementById('stale'),
  account: document.getElementById('account'),
  staleText: document.getElementById('stale-text'),
  staleReview: document.getElementById('stale-review'),
  chips: document.getElementById('chips'),
  input: document.getElementById('input'),
  actions: document.getElementById('actions'),
  actionsNote: document.getElementById('actions-note'),
  send: document.getElementById('send-button'),
  footnote: document.getElementById('footnote'),
  setup: document.getElementById('setup'),
  setupTitle: document.getElementById('setup-title'),
  setupText: document.getElementById('setup-text'),
  setupSteps: document.getElementById('setup-steps'),
  setupUpdate: document.getElementById('setup-update'),
  setupError: document.getElementById('setup-error'),
  setupCheck: document.getElementById('setup-check'),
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
  host: null,
  dismissed: [],
  activity: {},
  tabs: {},
  owners: {},
  queue: [],
  queueAt: 0,
  seenMark: '',
  platform: detectPlatform(),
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
  const callout = element('div', 'callout', `No local clone of ${entry.repo} was found. Point to your clone, or clone it here.`)
  const form = element('form', 'link-form')
  const input = element('input')
  input.type = 'text'
  input.placeholder = `Folder of your clone, for example ~/git/${name}`
  input.spellcheck = false
  input.setAttribute('aria-label', 'Folder of your clone')
  const use = element('button', 'btn btn-sm', 'Use this folder')
  use.type = 'submit'
  form.append(input, use)
  form.addEventListener('submit', event => {
    event.preventDefault()
    if (input.value.trim()) chrome.runtime.sendMessage({ type: 'link-repo', key: view.pr.key, path: input.value.trim() })
  })
  const choices = element('div', 'choices')
  for (const root of entry.roots) choiceButton(choices, `Clone into ${root}/${name}`, { type: 'clone-repo', root })
  callout.append(form, choices)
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
      pinned: true,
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
  const kept = source.slice(0, MAX_DISMISSED_CHARS)
  const dismiss = element('button', 'link finding-dismiss')
  dismiss.type = 'button'
  dismiss.title = 'Later reviews of this repository will not repeat a dismissed finding'
  const show = dismissed => {
    item.classList.toggle('finding-dismissed', dismissed)
    dismiss.textContent = dismissed ? 'Restore' : 'Dismiss'
  }
  show(view.dismissed.includes(kept))
  dismiss.addEventListener('click', async () => {
    const others = view.dismissed.filter(text => text !== kept)
    const dismissed = others.length === view.dismissed.length
    view.dismissed = dismissed ? [...others, kept].slice(-MAX_DISMISSED) : others
    await chrome.storage.local.set({ [dismissedStorageKey(view.pr.repo)]: view.dismissed })
    show(dismissed)
  })
  row.append(copy, post, fix, fixPrompt, dismiss)
  return row
}

function forgetDismissed() {
  chrome.storage.local.remove(dismissedStorageKey(view.pr.repo))
  view.dismissed = []
  render()
}

function setNotify(wanted) {
  if (!wanted) return setOption('notify', false)
  chrome.permissions.request({ permissions: ['notifications'] }, granted => setOption('notify', Boolean(granted)))
}

function showPage(key, url) {
  const tabId = Object.keys(view.tabs).find(id => view.tabs[id] === key)
  if (!tabId) return chrome.tabs.create({ url })
  chrome.tabs.update(Number(tabId), { active: true }, tab => tab && chrome.windows.update(tab.windowId, { focused: true }))
}

function renderActivity() {
  const others = Object.entries(view.activity).filter(([key]) => !view.pr || key !== view.pr.key)
  elements.activity.hidden = others.length === 0
  elements.activity.replaceChildren(
    ...others.map(([key, item]) => {
      const done = item.state === RUN_DONE
      const row = element('button', done ? 'activity-item done' : 'activity-item')
      row.type = 'button'
      row.title = 'Go to this tab'
      row.append(element('span', 'activity-state', done ? 'Finished' : 'Running'), element('span', 'activity-label', item.label), element('span', 'activity-go', 'Show'))
      row.addEventListener('click', () => showPage(key, item.url))
      return row
    }),
  )
}

function isOwn() {
  if (view.chat && view.chat.own !== undefined) return Boolean(view.chat.own)
  return Boolean(view.pr && view.owners[view.pr.key] && view.owners[view.pr.key].own)
}

function loadOwnership() {
  if (pageKind() !== PULL_REQUEST || view.owners[view.pr.key]) return
  const { key, repo, number } = view.pr
  view.owners[key] = {}
  const { tabId } = view
  chrome.runtime.sendMessage({ type: 'ownership', repo, pr: number }, async answer => {
    view.owners[key] = answer || {}
    syncControls()
    if (!view.owners[key].viewer) return
    view.owners[key].page = await chrome.tabs.sendMessage(tabId, { type: 'page-login' }).catch(() => '')
    syncControls()
  })
}

function renderAccount() {
  const { viewer, page } = (view.pr && view.owners[view.pr.key]) || {}
  const differs = Boolean(viewer && page) && viewer.toLowerCase() !== page.toLowerCase()
  elements.account.hidden = !differs
  if (differs) elements.account.textContent = `This page is signed in as ${page}, the GitHub CLI as ${viewer}. Reviews, comments and pushes from here go out as ${viewer}.`
}

function renderQueue() {
  const items = view.pr || needsSetup() ? [] : view.queue
  elements.queue.hidden = items.length === 0
  elements.queueList.replaceChildren(
    ...items.map(item => {
      const row = element('li')
      const link = element('button', 'link', `${item.repo}#${item.number}`)
      link.type = 'button'
      link.addEventListener('click', () => chrome.tabs.update(view.tabId, { url: item.url }))
      row.append(link, element('span', 'queue-title', item.title), element('span', 'menu-sub', item.author))
      return row
    }),
  )
}

function loadQueue() {
  if (view.pr || Date.now() - view.queueAt < QUEUE_TTL_MS) return
  view.queueAt = Date.now()
  chrome.runtime.sendMessage({ type: 'queue' }, answer => {
    view.queue = (answer && answer.items) || []
    renderQueue()
  })
}

function reportSeen() {
  if (!view.pr || !view.chat || view.chat.running) return
  const mark = `${view.pr.key}:${view.chat.entries.length}`
  if (mark === view.seenMark) return
  view.seenMark = mark
  chrome.runtime.sendMessage({ type: 'seen', key: view.pr.key })
}

function shortPath(files, file) {
  const parts = file.split('/')
  const name = parts[parts.length - 1]
  const shared = files.filter(other => other.split('/').pop() === name).length > 1
  return shared && parts.length > 1 ? parts.slice(-2).join('/') : name
}

function mediaLabel(source) {
  if (source.startsWith('https://')) return 'Show the attachment'
  return `Show ${source.split('/').pop()}`
}

function loadLocalMedia(path) {
  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connectNative(HOST_NAME)
    const chunks = []
    let settled = false
    port.onMessage.addListener(message => {
      if (message.type === 'media-chunk') chunks.push(Uint8Array.from(atob(message.data), character => character.charCodeAt(0)))
      else if (message.type === 'media-end') {
        settled = true
        resolve({ url: URL.createObjectURL(new Blob(chunks, { type: message.mime })), video: message.mime.startsWith('video/') })
        port.disconnect()
      } else if (message.type === 'media-error') {
        settled = true
        reject(new Error(message.message))
        port.disconnect()
      }
    })
    port.onDisconnect.addListener(() => settled || reject(new Error('The local host did not answer')))
    port.postMessage({ type: 'media', path })
  })
}

function hideSource(container, source) {
  for (const mention of container.querySelectorAll('.media-source')) {
    if (mention.dataset.source !== source) continue
    mention.hidden = true
    const block = mention.closest('p')
    const empty = node => (node.nodeType === Node.TEXT_NODE ? !node.textContent.trim() : node.hidden)
    if (block && [...block.childNodes].every(empty)) block.hidden = true
  }
}

function mediaElement(media, source, onFailure, onReady) {
  const shown = element(media.video ? 'video' : 'img', 'media')
  if (media.video) {
    shown.controls = true
    shown.preload = 'metadata'
  } else shown.alt = source
  shown.addEventListener(media.video ? 'loadedmetadata' : 'load', onReady)
  shown.addEventListener('error', onFailure)
  shown.src = media.url
  return shown
}

function showMedia(slot, source, container) {
  const media = loadedMedia.get(source)
  const retryAsPicture = () => {
    if (!media.video || !media.remote) return slot.replaceChildren(element('span', 'callout-detail', 'This file could not be shown here.'))
    loadedMedia.set(source, { ...media, video: false })
    showMedia(slot, source, container)
  }
  slot.replaceChildren(mediaElement(media, source, retryAsPicture, () => media.remote && hideSource(container, source)))
}

function mediaSlot(source, container) {
  const slot = element('div', 'media-slot')
  if (loadedMedia.has(source)) {
    showMedia(slot, source, container)
    return slot
  }
  const show = element('button', 'link', mediaLabel(source))
  show.type = 'button'
  show.addEventListener('click', async () => {
    show.disabled = true
    show.textContent = 'Loading…'
    try {
      loadedMedia.set(source, source.startsWith('https://') ? { url: source, video: true, remote: true } : await loadLocalMedia(source))
      showMedia(slot, source, container)
    } catch (error) {
      slot.replaceChildren(element('span', 'callout-detail', error.message))
    }
  })
  slot.append(show)
  return slot
}

function decorateMedia(container) {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  const found = []
  while (walker.nextNode()) {
    const node = walker.currentNode
    if (node.parentElement.closest('a, pre')) continue
    const block = node.parentElement.closest(MEDIA_BLOCKS) || container
    for (const match of node.textContent.matchAll(MEDIA_PATTERN)) found.push([block, match[0], node, match.index])
  }
  for (const [, source, node, index] of [...found].reverse()) {
    if (!source.startsWith('https://')) continue
    const range = document.createRange()
    range.setStart(node, index)
    range.setEnd(node, index + source.length)
    const mention = element('span', 'media-source')
    mention.dataset.source = source
    range.surroundContents(mention)
  }
  const seen = new Set()
  const last = new Map()
  for (const [block, source] of found) {
    if (seen.has(source)) continue
    seen.add(source)
    const slot = mediaSlot(source, container)
    if (block === container || block.matches('td, th, li')) block.append(slot)
    else (last.get(block) || block).after(slot)
    last.set(block, slot)
  }
}

function decorateFileLinks(container) {
  const files = (view.chat && view.chat.files) || []
  for (const link of container.querySelectorAll('a.file-link')) {
    const { path, line, endLine } = link.dataset
    const changed = changedFile(files, path)
    const lines = endLine !== line ? `${line}-${endLine}` : line
    if (changed) {
      link.classList.add('in-pr')
      link.title = `${changed}:${lines}\nShow in this pull request`
      ;(link.querySelector('code') || link).textContent = `${shortPath(files, changed)}:${lines}`
    } else if (files.length || pageKind() !== PULL_REQUEST) {
      link.classList.add('external')
      const note = pageKind() === PULL_REQUEST ? 'Not changed in this pull request: opens in a new tab' : 'Opens on GitHub in a new tab'
      link.title = `${path}:${lines}\n${note}`
    }
  }
}

function renderAnswer(entry, index) {
  const container = renderMarkdown(entry.text)
  decorateFileLinks(container)
  decorateMedia(container)
  if (!FINDING_MODES.includes(entry.mode)) return container
  container.querySelectorAll(':scope > ol > li[data-lines]').forEach((item, position) => {
    const body = element('div', 'finding-body')
    body.append(...item.childNodes)
    item.append(body, findingActions(entry, index, item, position + 1))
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

function pageKind() {
  return view.pr ? view.pr.kind : null
}

function renderEmpty() {
  resetTranscript()
  elements.working.hidden = true
  const texts = EMPTY_TEXTS[pageKind()] || EMPTY_TEXTS.none
  elements.emptyTitle.textContent = texts.title
  elements.emptyText.textContent = texts.text
  elements.review.textContent = pageKind() === PULL_REQUEST ? `Review ${view.pr.label}` : ''
}

function detectPlatform() {
  const name = `${(navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || ''}`.toLowerCase()
  return name.includes('win') ? WINDOWS : ''
}

function needsSetup() {
  return Boolean(view.host && view.host.state !== HOST_READY)
}

function setupCommand() {
  const row = element('div', 'fix-command')
  const copy = element('button', 'link', 'Copy')
  copy.type = 'button'
  copy.addEventListener('click', async () => {
    await navigator.clipboard.writeText(SETUP_COMMAND)
    copy.textContent = 'Copied'
    setTimeout(() => (copy.textContent = 'Copy'), COPIED_MS)
  })
  row.append(element('code', '', SETUP_COMMAND), copy)
  return row
}

function showsSetupCommand(selfUpdating) {
  if (selfUpdating && !view.host.error) return false
  return view.host.state === HOST_OUTDATED || view.platform !== WINDOWS
}

function recheckSetup() {
  if (needsSetup() && view.host.state === HOST_MISSING && !document.hidden) recheckEngines()
}

function renderSetup() {
  elements.setup.hidden = !needsSetup()
  if (!needsSetup()) return
  const problem = view.host.state === HOST_MISSING && SETUP_PROBLEMS.find(known => known.pattern.test(view.host.reason || ''))
  const texts = problem || SETUP_TEXTS[view.host.state] || SETUP_TEXTS[HOST_MISSING]
  const selfUpdating = canUpdateHost() && view.host.state === HOST_OUTDATED
  const command = showsSetupCommand(selfUpdating)
  elements.setupTitle.textContent = texts.title
  elements.setupText.textContent = selfUpdating ? texts.button : view.platform === WINDOWS ? WINDOWS_TEXT : texts.text
  if (command && !elements.setupSteps.firstChild) elements.setupSteps.append(setupCommand())
  elements.setupSteps.hidden = !command
  elements.setupUpdate.hidden = !selfUpdating
  elements.setupUpdate.disabled = Boolean(view.host.updating)
  elements.setupUpdate.textContent = view.host.updating ? 'Updating…' : 'Update'
  elements.setupError.hidden = !view.host.error
  elements.setupError.textContent = view.host.error || ''
}

function canUpdateHost() {
  return Boolean(view.host && (view.host.version || 0) >= SELF_UPDATING_HOST_VERSION)
}

function updateHost() {
  chrome.runtime.sendMessage({ type: 'update-host' })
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
  renderAccount()
  elements.input.disabled = !enabled
  if (!view.pr) elements.input.placeholder = 'Open a repository, issue or pull request on GitHub'
  else elements.input.placeholder = hasEntries() ? 'Reply…' : EMPTY_TEXTS[pageKind()].placeholder
  elements.send.disabled = !enabled || (!running && !elements.input.value.trim())
  elements.send.classList.toggle('stop', running)
  elements.send.setAttribute('aria-label', running ? 'Stop' : 'Send')
  setPickerDisabled(running)
  const lastEntry = view.chat && view.chat.entries.findLast(entry => !entry.limit)
  const answered = Boolean(lastEntry && lastEntry.completed)
  const hasReview = Boolean(view.chat && view.chat.hasReview)
  const unlocked = (view.chat && view.chat.unlocked) || []
  const showActions = !running && answered && (pageKind() === PULL_REQUEST ? hasReview || unlocked.length > 0 : pageKind() === ISSUE)
  elements.actions.hidden = !showActions
  const posted = (view.chat && view.chat.posted) || []
  for (const button of document.querySelectorAll('[data-posts]')) button.disabled = Boolean(engine.readonly) || running
  for (const button of elements.transcript.querySelectorAll('.finding-post')) {
    button.textContent = posted.includes(button.dataset.finding) ? 'Post again' : 'Post to PR'
  }
  const fixable = Boolean(view.chat && view.chat.fixable)
  const own = isOwn()
  for (const button of elements.transcript.querySelectorAll('.finding-fix')) button.hidden = !fixable
  for (const button of elements.transcript.querySelectorAll('.finding-fix-prompt')) button.hidden = fixable
  for (const button of elements.actions.querySelectorAll('button')) {
    const { kind, reviewer, fixAll, needs, author } = button.dataset
    const unmet = needs === 'review' ? !hasReview : Boolean(needs) && !unlocked.includes(needs)
    button.hidden = kind !== pageKind() || (Boolean(reviewer) && own) || (Boolean(fixAll) && !fixable) || (Boolean(author) && !own) || unmet
  }
  elements.actionsNote.hidden = !showActions || !engine.readonly
  elements.actionsNote.textContent = `${engine.label} runs read-only here. Pick another agent to post or fix; it gets this conversation as context.`
  elements.newReview.hidden = !hasEntries() || running
  elements.newReview.textContent = pageKind() === PULL_REQUEST ? 'New review' : 'New chat'
  elements.review.hidden = pageKind() !== PULL_REQUEST || needsSetup()
  elements.starters.hidden = !view.pr || needsSetup()
  for (const button of elements.starters.querySelectorAll('[data-kind]')) {
    button.hidden = button.dataset.kind !== pageKind() || (Boolean(button.dataset.author) && !own)
  }
}

function render() {
  elements.label.textContent = view.pr ? view.pr.label : 'PR Sidekick'
  elements.empty.hidden = hasEntries()
  if (hasEntries()) renderTranscript()
  else renderEmpty()
  const folder = view.chat && view.chat.folder
  const readOnly = view.chat && view.chat.access === READ_ACCESS ? ' · read-only' : ''
  const place = (view.options.worktree ? ' · isolated worktree' : '') + readOnly
  elements.footnote.textContent = folder ? `Runs locally in ${folder}${place}` : `Runs locally with your own coding agent${place}`
  renderSetup()
  renderActivity()
  renderQueue()
  reportSeen()
  renderStale()
  renderChips()
  refreshAnchors()
  syncControls()
}

async function loadChat() {
  if (!view.pr) {
    view.chat = null
    render()
    loadQueue()
    return
  }
  const { key } = view.pr
  const dismissedKey = dismissedStorageKey(view.pr.repo)
  const stored = await chrome.storage.session.get(chatStorageKey(key))
  const kept = await chrome.storage.local.get(dismissedKey)
  if (!view.pr || view.pr.key !== key) return
  view.dismissed = kept[dismissedKey] || []
  view.chat = stored[chatStorageKey(key)] || null
  loadOwnership()
  render()
  checkHead()
}

function checkHead() {
  if (view.pr && view.chat && view.chat.reviewHead && !isRunning()) chrome.runtime.sendMessage({ type: 'check-head', url: view.url })
}

async function refreshActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  const pullRequest = parsePage(tab && tab.url)
  const sameTab = Boolean(tab) && tab.id === view.tabId
  view.tabId = tab ? tab.id : null
  view.url = tab ? tab.url : null
  if (!sameTab) view.pageText = ''
  if ((pullRequest && pullRequest.key) === (view.pr && view.pr.key)) {
    renderChips()
    checkHead()
    loadQueue()
    return
  }
  view.pr = pullRequest
  view.pageText = ''
  view.dismissedAnchor = null
  await loadChat()
}

function start({ pinned, ...request }) {
  if (!view.pr || isRunning()) return
  const reviewed = pinned && view.chat && view.chat.reviewHead
  const text = reviewed ? `${request.text}\n\n${commitPin(reviewed)}` : request.text
  chrome.runtime.sendMessage({ type: 'start', url: view.url, tabId: view.tabId, request: { ...request, text, page: view.url } })
}

function startOver() {
  if (pageKind() === PULL_REQUEST) start({ mode: 'review' })
  else chrome.runtime.sendMessage({ type: 'forget', key: view.pr.key })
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

function changedFile(files, path) {
  const cited = path.replace(/^\.?\//, '')
  if (files.includes(cited)) return cited
  return files.find(file => file.endsWith(`/${cited}`)) || files.find(file => cited.endsWith(`/${file}`)) || null
}

async function injectPageScript(tabId) {
  await chrome.scripting.insertCSS({ target: { tabId }, files: ['content.css'] }).catch(() => {})
  await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] }).catch(() => {})
}

async function sendReveal(tabId, reveal, attempt = 0) {
  try {
    const result = await chrome.tabs.sendMessage(tabId, reveal)
    if (!result || !result.found) chrome.tabs.update(tabId, { url: `${reveal.page}#diff-${reveal.anchor}R${reveal.line}` })
  } catch (error) {
    if (attempt >= REVEAL_RETRIES) return
    if (attempt === 1) await injectPageScript(tabId)
    setTimeout(() => sendReveal(tabId, reveal, attempt + 1), REVEAL_RETRY_MS)
  }
}

async function openFile(path, line, endLine) {
  if (!view.pr || view.tabId === null) return
  const { repo, number } = view.pr
  const files = (view.chat && view.chat.files) || []
  const head = view.chat && view.chat.head
  const changed = changedFile(files, path)
  const outside = pageKind() !== PULL_REQUEST || (files.length && !changed && head)
  if (outside) {
    const folder = view.chat && view.chat.folder
    const located = await chrome.runtime.sendMessage({ type: 'locate', url: view.url, folder, file: path }).catch(() => null)
    const encoded = (located || path).split('/').map(encodeURIComponent).join('/')
    const lines = endLine > line ? `L${line}-L${endLine}` : `L${line}`
    const commit = pageKind() === PULL_REQUEST ? head : 'HEAD'
    chrome.tabs.create({ url: `https://github.com/${repo}/blob/${commit}/${encoded}#${lines}` })
    return
  }
  const anchor = await sha256(changed || path)
  const onDiff = (view.url || '').match(DIFF_PAGE_PATTERN)
  const page = onDiff ? onDiff[1] : `https://github.com/${repo}/pull/${number}/files`
  const reveal = { type: 'reveal', anchor, line, endLine, page }
  if (onDiff) {
    sendReveal(view.tabId, reveal)
    return
  }
  view.pendingReveal = reveal
  chrome.tabs.update(view.tabId, { url: `${page}#diff-${anchor}R${line}` })
}

function addAction(container, label, variant, request, posts, kind, needs) {
  const button = element('button', `btn btn-sm ${variant}`.trim(), label)
  button.type = 'button'
  if (kind) button.dataset.kind = kind
  if (needs) button.dataset.needs = needs
  if (posts) button.dataset.posts = 'true'
  if (OWN_PR_HIDDEN_ACTIONS.includes(label)) button.dataset.reviewer = 'true'
  if (FIXING_ACTIONS.includes(label)) button.dataset.fixAll = 'true'
  if (AUTHOR_ACTIONS.includes(label)) button.dataset.author = 'true'
  button.addEventListener('click', () => start(request))
  container.append(button)
}

elements.review.addEventListener('click', () => start({ mode: 'review' }))
elements.newReview.addEventListener('click', startOver)
elements.staleReview.addEventListener('click', () => start({ mode: 'update', since: view.chat.reviewHead }))
elements.setupUpdate.addEventListener('click', updateHost)
elements.setupCheck.addEventListener('click', () => {
  elements.setupCheck.textContent = 'Checking…'
  recheckEngines()
})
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
  const request = { mode: 'ask', text: action.prompt, label: action.label, action: posts, pinned: PINNED_ACTIONS.includes(action.label) }
  addAction(elements.actions, action.label, action.variant, request, posts, PULL_REQUEST, 'review')
}
addAction(elements.actions, FIX_ALL_LABEL, 'btn-primary', { mode: 'fix', text: '', label: FIX_ALL_LABEL, action: true }, true, PULL_REQUEST, 'review')
addAction(elements.actions, THREADS_REPLY_LABEL, 'btn-primary', { mode: 'ask', text: THREADS_REPLY_PROMPT, label: THREADS_REPLY_LABEL, action: true }, true, PULL_REQUEST, 'threads')
addAction(elements.actions, DESCRIPTION_UPDATE_LABEL, 'btn-primary', { mode: 'ask', text: DESCRIPTION_UPDATE_PROMPT, label: DESCRIPTION_UPDATE_LABEL, action: true }, true, PULL_REQUEST, 'description')
addAction(elements.actions, CI_FIX_LABEL, 'btn-primary', { mode: 'fix', text: CI_FIX_TEXT, label: CI_FIX_LABEL, action: true }, true, PULL_REQUEST, 'ci')
addAction(elements.actions, CI_POST_LABEL, 'btn-primary', { mode: 'ask', text: CI_POST_PROMPT, label: CI_POST_LABEL, action: true }, true, PULL_REQUEST, 'ci')
addAction(elements.actions, THREADS_LABEL, '', { mode: 'threads', label: THREADS_LABEL, action: true, unlocks: 'threads' }, false, PULL_REQUEST)
addAction(elements.actions, CI_LABEL, '', { mode: 'ci' }, false, PULL_REQUEST)
addAction(elements.actions, ISSUE_FIX_LABEL, 'btn-primary', { mode: 'fix', text: '', label: ISSUE_FIX_LABEL, action: true }, true, ISSUE)
for (const action of ISSUE_ACTIONS) {
  const request = { mode: 'ask', text: action.prompt, label: action.label, action: action.posts }
  addAction(elements.actions, action.label, action.variant, request, action.posts, ISSUE)
}
addAction(elements.starters, FILES_STARTER.label, '', { mode: 'ask', text: FILES_STARTER.prompt, label: FILES_STARTER.label }, false, PULL_REQUEST)
addAction(elements.starters, THREADS_LABEL, '', { mode: 'threads', label: THREADS_LABEL, action: true, unlocks: 'threads' }, false, PULL_REQUEST)
addAction(elements.starters, DESCRIPTION_LABEL, '', { mode: 'ask', text: DESCRIPTION_PROMPT, label: DESCRIPTION_LABEL, unlocks: 'description' }, false, PULL_REQUEST)
addAction(elements.starters, CI_LABEL, '', { mode: 'ci' }, false, PULL_REQUEST)
addAction(elements.starters, INVESTIGATE_LABEL, 'btn-primary', { mode: 'ask', text: INVESTIGATE_PROMPT, label: INVESTIGATE_LABEL }, false, ISSUE)
addAction(elements.starters, RELATED_STARTER.label, '', { mode: 'ask', text: RELATED_STARTER.prompt, label: RELATED_STARTER.label }, false, ISSUE)
addAction(elements.starters, PAGE_STARTER.label, '', { mode: 'ask', text: PAGE_STARTER.prompt, label: PAGE_STARTER.label }, false, REPOSITORY)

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
    if (changes.host) {
      view.host = changes.host.newValue || null
      elements.setupCheck.textContent = 'Check again'
      renderPicker()
      render()
    }
    return
  }
  if (changes.tabs) view.tabs = changes.tabs.newValue || {}
  if (changes.activity) {
    view.activity = changes.activity.newValue || {}
    renderActivity()
  }
  const chatChange = view.pr && changes[chatStorageKey(view.pr.key)]
  if (!chatChange) return
  const wasRunning = isRunning()
  view.chat = chatChange.newValue || null
  render()
  if (wasRunning && !isRunning()) checkHead()
})

async function initialize() {
  const local = await chrome.storage.local.get(['engines', 'selection', 'lastModels', 'recent', 'options', 'host'])
  view.host = local.host || null
  view.engines = local.engines || FALLBACK_ENGINES
  view.selection = local.selection || DEFAULT_SELECTION
  view.lastModels = local.lastModels || {}
  view.recent = local.recent || {}
  view.options = local.options || {}
  const session = await chrome.storage.session.get(['activity', 'tabs'])
  view.activity = session.activity || {}
  view.tabs = session.tabs || {}
  renderPicker()
  render()
  chrome.runtime.sendMessage({ type: 'panel-opened' })
  await refreshActiveTab()
}

setInterval(renderWorking, TIMER_INTERVAL_MS)
setInterval(recheckSetup, SETUP_RECHECK_MS)
initialize()
