const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { test } = require('node:test')
const { loadPanel } = require('./page')

const PAGE = 'https://github.com/octo/repo/pull/1'
const KEY = 'octo/repo#1'
const TAB = { id: 5, url: PAGE }
const REVIEWED = 'a'.repeat(40)
const PUSHED = 'b'.repeat(40)
const FILES = ['src/stats.py', 'src/top.py', 'lib/deep/util.py']
const REVIEW = [
  'Two problems.',
  '',
  '1. **High: empty list crashes** in `src/stats.py:2`. Return 0.0 for an empty input.',
  '2. **Low: unclear name** in `src/top.py:7-9`, see also README.md:3.',
].join('\n')
const ENGINES = [
  { id: 'claude', label: 'Claude', state: 'ready', available: true, fix: [], models: [{ id: 'default', label: 'Default' }, { id: 'opus', label: 'Opus' }] },
  {
    id: 'codex',
    label: 'Codex',
    state: 'not_installed',
    available: false,
    fix: [{ text: 'Install Codex', command: 'npm install -g @openai/codex' }],
    models: [{ id: 'default', label: 'Default' }],
  },
  { id: 'cursor', label: 'Cursor', state: 'ready', available: true, readonly: true, fix: [], models: [{ id: 'default', label: 'Default' }] },
]

const sha256 = text => createHash('sha256').update(text).digest('hex')

function reviewed(changes = {}) {
  return {
    id: 'chat-1',
    running: false,
    hasReview: true,
    folder: '/code/repo',
    head: REVIEWED,
    reviewHead: REVIEWED,
    latestHead: REVIEWED,
    files: FILES,
    own: false,
    fixable: false,
    entries: [
      { kind: 'user', text: 'Review octo/repo #1' },
      { kind: 'text', text: REVIEW, engine: 'claude', mode: 'review' },
      { kind: 'summary', completed: true, text: 'Done in 5s' },
    ],
    ...changes,
  }
}

function withChat(chat, options = {}) {
  return { tab: TAB, session: { [`chat:${KEY}`]: chat, ...options.session }, local: { engines: ENGINES, host: { state: 'ready', version: 3 }, ...options.local }, answers: options.answers }
}

const actionButton = (panel, label) => panel.button(label, panel.document.getElementById('actions'))

test('markdown from the agent is sanitized and only GitHub links stay links', async t => {
  const panel = await loadPanel(t)
  const html = panel.evaluate(
    'renderMarkdown("<script>alert(1)</script> <img src=x onerror=alert(1)> ![p](https://evil.test/p.png) [doc](https://github.com/octo/repo) [out](https://evil.test/x)").innerHTML',
  )
  assert.doesNotMatch(html, /<script|<img/)
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/)
  assert.match(html, /<a href="https:\/\/github\.com\/octo\/repo" target="_blank" rel="noopener noreferrer">doc<\/a>/)
  assert.doesNotMatch(html, /href="https:\/\/evil/)
  assert.match(html, /out \(https:\/\/evil\.test\/x\)/)
})

test('file references become links and tables get a scroll wrapper', async t => {
  const panel = await loadPanel(t)
  const links = JSON.parse(
    panel.evaluate(
      'JSON.stringify([...renderMarkdown("See `src/a.py:12-14` and lib/b.js:3, not v1.2:3000 or `code`.\\n\\n```\\nsrc/c.py:1\\n```").querySelectorAll("a.file-link")].map(link => ({ ...link.dataset })))',
    ),
  )
  assert.deepEqual(links, [
    { path: 'src/a.py', line: '12', endLine: '14' },
    { path: 'lib/b.js', line: '3', endLine: '3' },
  ])
  assert.equal(panel.evaluate('renderMarkdown("| a | b |\\n|---|---|\\n| 1 | 2 |").querySelector(".table-scroll > table") !== null'), true)
})

test('a review shows actions under every finding and none under a plain answer', async t => {
  const chat = reviewed()
  chat.entries.push({ kind: 'user', text: 'Why?' }, { kind: 'text', text: '1. Because.\n2. And so.', engine: 'claude', mode: 'ask' }, { kind: 'summary', completed: true, text: 'Done in 1s' })
  const panel = await loadPanel(t, withChat(chat))
  const rows = [...panel.document.querySelectorAll('.finding-actions')]
  assert.equal(rows.length, 2)
  assert.deepEqual(
    [...rows[0].querySelectorAll('button')].filter(button => !button.hidden).map(button => button.textContent),
    ['Copy', 'Post to PR', 'Copy fix prompt', 'Dismiss'],
  )
  await panel.click(panel.button('Copy', rows[0]))
  assert.deepEqual(panel.copied, ['**High: empty list crashes** in `src/stats.py:2`. Return 0.0 for an empty input.'])
  assert.equal(panel.document.getElementById('pr-label').textContent, 'octo/repo #1')
  assert.match(panel.document.getElementById('footnote').textContent, /Runs locally in \/code\/repo/)
})

test('posting one finding names the reviewed commit and marks the finding as posted', async t => {
  const panel = await loadPanel(t, withChat(reviewed()))
  await panel.click(panel.document.querySelector('.finding-post'))
  const [{ request, url, tabId }] = panel.sent('start')
  assert.equal(url, PAGE)
  assert.equal(tabId, TAB.id)
  assert.equal(request.label, 'Post finding 1')
  assert.equal(request.finding, '1:1')
  assert.equal(request.action, true)
  assert.equal('pinned' in request, false)
  assert.match(request.text, /<finding>\n\*\*High: empty list crashes\*\*/)
  assert.match(request.text, new RegExp(`commit ${REVIEWED}\\. Post with that commit as \`commit_id\``))
})

test('review actions pin the commit, a draft and an approval do not', async t => {
  const panel = await loadPanel(t, withChat(reviewed()))
  for (const label of ['Post findings', 'Request changes', 'Draft review first', 'Approve']) await panel.click(actionButton(panel, label))
  const texts = Object.fromEntries(panel.sent('start').map(({ request }) => [request.label, request.text]))
  assert.match(texts['Post findings'], /commit_id/)
  assert.match(texts['Request changes'], /commit_id/)
  assert.doesNotMatch(texts['Draft review first'], /commit_id/)
  assert.doesNotMatch(texts.Approve, /commit_id/)
})

test('dismissing a finding folds it, remembers it for the repository and can be undone', async t => {
  const panel = await loadPanel(t, withChat(reviewed()))
  const item = panel.document.querySelector('.markdown > ol > li')
  const dismiss = item.querySelector('.finding-dismiss')
  await panel.click(dismiss)
  assert.equal(item.classList.contains('finding-dismissed'), true)
  assert.equal(dismiss.textContent, 'Restore')
  assert.deepEqual(panel.data.local['dismissed:octo/repo'], ['**High: empty list crashes** in `src/stats.py:2`. Return 0.0 for an empty input.'])
  await panel.click(dismiss)
  assert.equal(item.classList.contains('finding-dismissed'), false)
  assert.deepEqual(panel.data.local['dismissed:octo/repo'], [])
})

test('a finding dismissed earlier is shown folded', async t => {
  const kept = '**High: empty list crashes** in `src/stats.py:2`. Return 0.0 for an empty input.'
  const panel = await loadPanel(t, withChat(reviewed(), { local: { 'dismissed:octo/repo': [kept] } }))
  const items = [...panel.document.querySelectorAll('.markdown > ol > li')]
  assert.deepEqual(items.map(item => item.classList.contains('finding-dismissed')), [true, false])
})

test("on someone else's pull request the author's buttons are hidden", async t => {
  const panel = await loadPanel(t, withChat(reviewed({ own: false })))
  assert.equal(panel.visible(actionButton(panel, 'Approve')), true)
  assert.equal(panel.visible(actionButton(panel, 'Request changes')), true)
  assert.equal(panel.visible(actionButton(panel, 'Address review comments')), false)
  assert.equal(panel.visible(actionButton(panel, 'Fix all findings')), false)
  assert.equal(panel.visible(panel.document.querySelector('.finding-fix')), false)
})

test('on my own pull request I can fix and address comments but not approve', async t => {
  const panel = await loadPanel(t, withChat(reviewed({ own: true, fixable: true })))
  assert.equal(panel.visible(actionButton(panel, 'Approve')), false)
  assert.equal(panel.visible(actionButton(panel, 'Request changes')), false)
  assert.equal(panel.visible(actionButton(panel, 'Address review comments')), true)
  assert.equal(panel.visible(actionButton(panel, 'Fix all findings')), true)
  assert.equal(panel.visible(panel.document.querySelector('.finding-fix-prompt')), false)
  await panel.click(panel.document.querySelector('.finding-fix'))
  const [{ request }] = panel.sent('start')
  assert.deepEqual({ mode: request.mode, label: request.label, action: request.action }, { mode: 'fix', label: 'Fix finding 1', action: true })
  assert.match(request.text, /^\*\*High: empty list crashes\*\*/)
})

test('before the first run the panel asks the host whose pull request it is', async t => {
  const panel = await loadPanel(t, { tab: TAB, local: { engines: ENGINES, host: { state: 'ready', version: 3 } }, answers: { ownership: () => ({ own: true, fixable: true }) } })
  assert.deepEqual(panel.sent('ownership'), [{ type: 'ownership', repo: 'octo/repo', pr: 1 }])
  const starters = panel.document.getElementById('starters')
  assert.equal(panel.visible(panel.button('Address review comments', starters)), true)
  assert.equal(panel.visible(panel.button('Which files matter?', starters)), true)
  assert.equal(panel.document.getElementById('review-button').textContent, 'Review octo/repo #1')
  await panel.click('#review-button')
  assert.deepEqual(panel.sent('start')[0].request, { mode: 'review', page: PAGE })
})

test('a read-only agent cannot post and the panel says why', async t => {
  const panel = await loadPanel(t, withChat(reviewed(), { local: { selection: { engine: 'cursor', model: 'default' } } }))
  assert.equal(actionButton(panel, 'Post findings').disabled, true)
  assert.equal(panel.document.querySelector('.finding-post').disabled, true)
  assert.equal(actionButton(panel, 'Draft review first').disabled, false)
  assert.match(panel.document.getElementById('actions-note').textContent, /Cursor runs read-only here/)
  assert.equal(panel.document.getElementById('actions-note').hidden, false)
})

test('new commits show a notice that reviews only the difference', async t => {
  const panel = await loadPanel(t, withChat(reviewed({ latestHead: PUSHED })))
  assert.equal(panel.document.getElementById('stale').hidden, false)
  assert.equal(panel.document.getElementById('stale-text').textContent, 'New commits were pushed since this review (aaaaaaa → bbbbbbb).')
  await panel.click('#stale-review')
  assert.deepEqual(panel.sent('start')[0].request, { mode: 'update', since: REVIEWED, page: PAGE })
})

test('typing a question sends it, and Send becomes Stop while a run is going', async t => {
  const panel = await loadPanel(t, withChat(reviewed()))
  const input = panel.document.getElementById('input')
  const send = panel.document.getElementById('send-button')
  assert.equal(send.disabled, true)
  input.value = '  Is this safe?  '
  input.dispatchEvent(new panel.window.Event('input'))
  assert.equal(send.disabled, false)
  input.dispatchEvent(new panel.window.KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))
  await panel.settle()
  assert.equal(panel.sent('start')[0].request.text, 'Is this safe?')
  assert.equal(input.value, '')
  await panel.chrome.storage.session.set({ [`chat:${KEY}`]: reviewed({ running: true, startedAt: Date.now() }) })
  await panel.settle()
  assert.equal(send.classList.contains('stop'), true)
  assert.equal(panel.document.getElementById('actions').hidden, true)
  await panel.click(send)
  assert.deepEqual(panel.sent('cancel'), [{ type: 'cancel', key: KEY }])
  assert.equal(panel.sent('start').length, 1)
})

test('a file changed in the pull request opens in its diff, another file opens on GitHub', async t => {
  const panel = await loadPanel(t, withChat(reviewed(), { answers: { locate: () => 'docs/README.md' } }))
  const [changed, range, outside] = panel.document.querySelectorAll('a.file-link')
  assert.equal(changed.classList.contains('in-pr'), true)
  assert.equal(changed.textContent, 'stats.py:2')
  assert.equal(range.textContent, 'top.py:7-9')
  assert.equal(outside.classList.contains('external'), true)
  await panel.click(changed)
  assert.deepEqual(panel.calls.tabUpdates.pop(), [TAB.id, { url: `${PAGE}/files#diff-${sha256('src/stats.py')}R2` }])
  await panel.click(outside)
  assert.deepEqual(panel.sent('locate'), [{ type: 'locate', url: PAGE, folder: '/code/repo', file: 'README.md' }])
  assert.deepEqual(panel.calls.tabCreates, [{ url: `https://github.com/octo/repo/blob/${REVIEWED}/docs/README.md#L3` }])
})

test('on the diff page a file link scrolls the page instead of reloading it', async t => {
  const tab = { id: 5, url: `${PAGE}/files` }
  const panel = await loadPanel(t, { ...withChat(reviewed(), { answers: { tabMessage: () => ({ found: true }) } }), tab })
  await panel.click(panel.document.querySelector('a.file-link'))
  assert.deepEqual(panel.calls.tabMessages, [[5, { type: 'reveal', anchor: sha256('src/stats.py'), line: 2, endLine: 2, page: `${PAGE}/files` }]])
  assert.deepEqual(panel.calls.tabUpdates, [])
})

test('lines selected in the diff become a chip that travels with the question', async t => {
  const tab = { id: 5, url: `${PAGE}/files#diff-${sha256('src/top.py')}R10-R12` }
  const panel = await loadPanel(t, { ...withChat(reviewed()), tab })
  assert.equal(panel.document.querySelector('.chip-label').textContent, 'src/top.py:10-12')
  const input = panel.document.getElementById('input')
  input.value = 'What does this do?'
  input.dispatchEvent(new panel.window.Event('input'))
  await panel.click('#send-button')
  const { request } = panel.sent('start')[0]
  assert.deepEqual(request.selection, { anchor: sha256('src/top.py'), side: 'R', start: 10, end: 12 })
  assert.equal(request.selectionLabel, 'src/top.py:10-12')
  assert.equal(panel.document.getElementById('chips').hidden, true)
})

test('text selected on the page becomes a chip only for the tab the panel shows', async t => {
  const panel = await loadPanel(t, withChat(reviewed()))
  panel.chrome.runtime.onMessage.fire({ type: 'selection', text: 'other tab' }, { tab: { id: 99 } })
  assert.equal(panel.document.getElementById('chips').hidden, true)
  panel.chrome.runtime.onMessage.fire({ type: 'selection', text: 'one\ntwo' }, { tab: { id: TAB.id } })
  assert.equal(panel.document.querySelector('.chip-label').textContent, 'Selected text, 2 lines')
  await panel.click('.chip-dismiss')
  assert.equal(panel.document.getElementById('chips').hidden, true)
})

test('media buttons appear for attachments and local files only', async t => {
  const panel = await loadPanel(t, withChat(reviewed()))
  const text =
    'Replaces `docs/hero.png`.\\n\\nSee https://example.com/a.png too.\\n\\nRecording: /tmp/run.mp4.\\n\\nhttps://github.com/user-attachments/assets/0f8fad5b-d9cb-469f-a165-70867728950e'
  const labels = JSON.parse(
    panel.evaluate(`JSON.stringify([...renderAnswer({ kind: 'text', text: "${text}", mode: 'ask' }, 0).querySelectorAll('.media-slot button')].map(button => button.textContent))`),
  )
  assert.deepEqual(labels, ['Show run.mp4', 'Show the attachment'])
})

test('a local video is read through the host and a missing file is reported', async t => {
  const chat = reviewed()
  chat.entries[1] = { kind: 'text', text: 'Recording: /tmp/run.mp4\n\nAnd /tmp/gone.png', engine: 'claude', mode: 'ask' }
  const panel = await loadPanel(t, withChat(chat))
  const [video, picture] = panel.document.querySelectorAll('.media-slot')
  await panel.click(video.querySelector('button'))
  const port = panel.calls.ports[0]
  assert.deepEqual(port.posted, [{ type: 'media', path: '/tmp/run.mp4' }])
  port.onMessage.fire({ type: 'media-chunk', data: 'AAAA' })
  port.onMessage.fire({ type: 'media-end', mime: 'video/mp4', size: 3 })
  await panel.settle()
  assert.equal(video.querySelector('video').getAttribute('src'), 'blob:test')
  await panel.click(picture.querySelector('button'))
  panel.calls.ports[1].onMessage.fire({ type: 'media-error', message: 'This is not a picture or video file on this computer' })
  await panel.settle()
  assert.equal(picture.textContent, 'This is not a picture or video file on this computer')
})

test('the setup card gives one command and names what is wrong with the host', async t => {
  const panel = await loadPanel(t, { tab: TAB, local: { host: { state: 'missing', reason: 'Specified native messaging host not found.' } } })
  const title = () => panel.document.getElementById('setup-title').textContent
  const setHost = async host => {
    await panel.chrome.storage.local.set({ host })
    await panel.settle()
  }
  assert.equal(panel.document.getElementById('setup').hidden, false)
  assert.equal(title(), 'One command in a terminal')
  assert.equal(panel.document.querySelector('#setup-steps code').textContent, panel.evaluate('SETUP_COMMAND'))
  assert.equal(panel.document.getElementById('review-button').hidden, true)
  await panel.click(panel.button('Copy', panel.document.getElementById('setup')))
  assert.deepEqual(panel.copied, [panel.evaluate('SETUP_COMMAND')])
  await panel.click('#setup-check')
  assert.equal(panel.sent('check-engines').length, 1)
  await setHost({ state: 'missing', reason: 'Access to the specified native messaging host is forbidden.' })
  assert.equal(title(), 'The local program does not know this extension')
  await setHost({ state: 'missing', reason: 'Native host has exited.' })
  assert.equal(title(), 'The local program does not start')
  assert.equal(panel.document.querySelectorAll('#setup-steps code').length, 1)
  await setHost({ state: 'ready', version: 3 })
  assert.equal(panel.document.getElementById('setup').hidden, true)
  assert.equal(panel.document.getElementById('review-button').hidden, false)
})

test('an outdated host that can update itself offers a button instead of the command', async t => {
  const panel = await loadPanel(t, { tab: TAB, local: { host: { state: 'outdated', version: 2 } } })
  assert.equal(panel.document.getElementById('setup-title').textContent, 'Update the local host')
  assert.equal(panel.document.getElementById('setup-steps').hidden, true)
  assert.equal(panel.document.getElementById('setup-update').hidden, false)
  await panel.click('#setup-update')
  assert.equal(panel.sent('update-host').length, 1)
  await panel.chrome.storage.local.set({ host: { state: 'outdated', version: 2, error: 'git pull failed' } })
  await panel.settle()
  assert.equal(panel.document.getElementById('setup-error').textContent, 'git pull failed')
  assert.equal(panel.document.getElementById('setup-steps').hidden, false)
})

test('an older host that cannot update itself gets the command', async t => {
  const panel = await loadPanel(t, { tab: TAB, local: { host: { state: 'outdated', version: 1 } } })
  assert.equal(panel.document.getElementById('setup-update').hidden, true)
  assert.equal(panel.document.getElementById('setup-steps').hidden, false)
})

test('the agent menu lists agents, explains a missing one and keeps the options', async t => {
  const panel = await loadPanel(t, withChat(reviewed()))
  const menu = panel.document.getElementById('agent-menu')
  await panel.click(menu.querySelector('.picker-button'))
  assert.deepEqual(
    [...menu.querySelectorAll('.menu-item')].map(item => item.textContent),
    ['ClaudeReady', 'CodexNot installed', 'CursorReady'],
  )
  await panel.click(menu.querySelectorAll('.menu-item')[1])
  assert.equal(menu.querySelector('.menu-fix code').textContent, 'npm install -g @openai/codex')
  assert.equal(panel.data.local.selection, undefined)
  const [worktree, notify] = menu.querySelectorAll('.menu-option input')
  worktree.checked = true
  worktree.dispatchEvent(new panel.window.Event('change'))
  await panel.settle()
  assert.deepEqual(panel.data.local.options, { worktree: true })
  assert.match(panel.document.getElementById('footnote').textContent, /isolated worktree/)
  notify.checked = true
  notify.dispatchEvent(new panel.window.Event('change'))
  await panel.settle()
  assert.deepEqual(panel.data.local.options, { worktree: true, notify: true })
  await panel.click(panel.button('Update the local host', menu))
  assert.equal(panel.sent('update-host').length, 1)
  await panel.click(menu.querySelectorAll('.menu-item')[2])
  assert.deepEqual(panel.data.local.selection, { engine: 'cursor', model: 'default' })
  assert.equal(menu.querySelector('.menu-popover').hidden, true)
})

test('notifications stay off when the browser permission is refused', async t => {
  const panel = await loadPanel(t, { ...withChat(reviewed()), grantsPermissions: false })
  const menu = panel.document.getElementById('agent-menu')
  await panel.click(menu.querySelector('.picker-button'))
  const notify = menu.querySelectorAll('.menu-option input')[1]
  notify.checked = true
  notify.dispatchEvent(new panel.window.Event('change'))
  await panel.settle()
  assert.deepEqual(panel.data.local.options, { notify: false })
})

test('after failing checks the author can fix them and a reviewer can post them', async t => {
  const answered = { hasReview: false, unlocked: ['ci'] }
  const mine = await loadPanel(t, withChat(reviewed({ ...answered, own: true, fixable: true })))
  assert.equal(actionButton(mine, 'Fix the failing checks').hidden, false)
  assert.equal(actionButton(mine, 'Post the CI findings').hidden, true)
  await mine.click(actionButton(mine, 'Fix the failing checks'))
  const [{ request }] = mine.sent('start')
  assert.deepEqual([request.mode, request.action], ['fix', true])
  assert.match(request.text, /this pull request caused/)
  const theirs = await loadPanel(t, withChat(reviewed(answered)))
  assert.equal(actionButton(theirs, 'Fix the failing checks').hidden, true)
  assert.equal(actionButton(theirs, 'Post the CI findings').hidden, false)
  const plain = await loadPanel(t, withChat(reviewed()))
  assert.equal(actionButton(plain, 'Post the CI findings').hidden, true)
})

test('a page signed in as another account than the GitHub CLI gets a warning', async t => {
  const local = { engines: ENGINES, host: { state: 'ready', version: 3 } }
  const answers = login => ({ ownership: () => ({ own: false, fixable: false, viewer: 'Octo' }), tabMessage: message => (message.type === 'page-login' ? login : undefined) })
  const other = await loadPanel(t, { tab: TAB, local, answers: answers('work-octo') })
  await other.settle()
  assert.equal(other.document.getElementById('account').hidden, false)
  assert.match(other.document.getElementById('account').textContent, /signed in as work-octo, the GitHub CLI as Octo/)
  const same = await loadPanel(t, { tab: TAB, local, answers: answers('octo') })
  await same.settle()
  assert.equal(same.document.getElementById('account').hidden, true)
  const unknown = await loadPanel(t, { tab: TAB, local, answers: answers(undefined) })
  await unknown.settle()
  assert.equal(unknown.document.getElementById('account').hidden, true)
})

test('the notice about the limit leaves the actions of a finished review in place', async t => {
  const chat = reviewed()
  chat.entries.push({ kind: 'notice', limit: true, text: '10 requests are already in progress on other pages.' })
  const panel = await loadPanel(t, withChat(chat))
  assert.equal(panel.document.getElementById('actions').hidden, false)
})

test('the agent menu offers ten requests at once and saves another choice', async t => {
  const panel = await loadPanel(t, withChat(reviewed()))
  const menu = panel.document.getElementById('agent-menu')
  await panel.click(menu.querySelector('.picker-button'))
  const parallel = menu.querySelector('.menu-option select')
  assert.equal(parallel.value, '10')
  parallel.value = '3'
  parallel.dispatchEvent(new panel.window.Event('change'))
  await panel.settle()
  assert.equal(panel.data.local.options.parallel, 3)
})

test('the model menu picks a listed model or a custom id and remembers it per agent', async t => {
  const panel = await loadPanel(t, withChat(reviewed()))
  const menu = panel.document.getElementById('model-menu')
  await panel.click(menu.querySelector('.picker-button'))
  await panel.click(panel.button('Opus', menu))
  assert.deepEqual(panel.data.local.selection, { engine: 'claude', model: 'opus' })
  assert.deepEqual(panel.data.local.lastModels, { claude: 'opus' })
  assert.equal(menu.querySelector('.picker-label').textContent, 'Opus')
  await panel.click(menu.querySelector('.picker-button'))
  const form = menu.querySelector('.menu-custom')
  form.querySelector('input').value = 'my-model-1'
  form.dispatchEvent(new panel.window.Event('submit', { cancelable: true }))
  await panel.settle()
  assert.deepEqual(panel.data.local.selection, { engine: 'claude', model: 'my-model-1' })
  assert.deepEqual(panel.data.local.recent.claude, ['my-model-1', 'opus'])
})

test('a long model list gets a search field', async t => {
  const models = Array.from({ length: 12 }, (unused, index) => ({ id: `model-${index}`, label: `Model ${index}` }))
  const engines = [{ ...ENGINES[0], models }]
  const panel = await loadPanel(t, withChat(reviewed(), { local: { engines } }))
  const menu = panel.document.getElementById('model-menu')
  await panel.click(menu.querySelector('.picker-button'))
  const search = menu.querySelector('.menu-search input')
  search.value = 'model 1'
  search.dispatchEvent(new panel.window.Event('input'))
  await panel.settle()
  assert.deepEqual([...menu.querySelectorAll('.menu-item')].map(item => item.textContent), ['Model 1', 'Model 10', 'Model 11'])
  assert.equal(menu.querySelector('.menu-count').textContent, '3 of 12')
})

test('outside a repository the panel lists the pull requests that wait for my review', async t => {
  const items = [{ repo: 'octo/api', number: 7, title: 'Retry payments', url: 'https://github.com/octo/api/pull/7', author: 'anna' }]
  const tab = { id: 5, url: 'https://github.com/notifications' }
  const panel = await loadPanel(t, { tab, local: { host: { state: 'ready', version: 3 } }, answers: { queue: () => ({ items }) } })
  assert.equal(panel.document.getElementById('empty-title').textContent, 'Nothing to look at here')
  assert.equal(panel.document.getElementById('input').disabled, true)
  assert.equal(panel.document.getElementById('queue').hidden, false)
  assert.equal(panel.document.querySelector('#queue-list li').textContent, 'octo/api#7Retry paymentsanna')
  await panel.click('#queue-list button')
  assert.deepEqual(panel.calls.tabUpdates, [[5, { url: 'https://github.com/octo/api/pull/7' }]])
})

test('runs on other pages show in a strip that leads to their tab', async t => {
  const activity = {
    'octo/other#2': { label: 'octo/other #2', url: 'https://github.com/octo/other/pull/2', state: 'running' },
    'octo/lost#3': { label: 'octo/lost #3', url: 'https://github.com/octo/lost/pull/3', state: 'done' },
    [KEY]: { label: 'octo/repo #1', url: PAGE, state: 'done' },
  }
  const panel = await loadPanel(t, withChat(reviewed(), { session: { activity, tabs: { 7: 'octo/other#2', 5: KEY } } }))
  const rows = [...panel.document.querySelectorAll('#activity .activity-item')]
  assert.deepEqual(rows.map(row => row.textContent), ['Runningocto/other #2Show', 'Finishedocto/lost #3Show'])
  await panel.click(rows[0])
  assert.deepEqual(panel.calls.tabUpdates, [[7, { active: true }]])
  await panel.click(rows[1])
  assert.deepEqual(panel.calls.tabCreates, [{ url: 'https://github.com/octo/lost/pull/3' }])
})

test('a finished answer is reported as seen once', async t => {
  const panel = await loadPanel(t, withChat(reviewed()))
  await panel.chrome.storage.local.set({ options: { notify: false } })
  await panel.settle()
  assert.deepEqual(panel.sent('seen'), [{ type: 'seen', key: KEY }])
})

test('switching to another page shows that page and its own chat', async t => {
  const panel = await loadPanel(t, withChat(reviewed()))
  await panel.showTab({ id: 6, url: 'https://github.com/octo/repo/issues/9' })
  assert.equal(panel.document.getElementById('pr-label').textContent, 'octo/repo #9')
  assert.equal(panel.document.getElementById('empty-title').textContent, 'Look into this issue?')
  assert.equal(panel.document.getElementById('transcript').children.length, 0)
  assert.equal(panel.visible(panel.button('Investigate this issue', panel.document.getElementById('starters'))), true)
  await panel.showTab(TAB)
  assert.equal(panel.document.querySelectorAll('.finding-actions').length, 2)
})

test('progress steps are grouped under their stage and folded when the answer comes', async t => {
  const chat = reviewed({ running: true, startedAt: Date.now() })
  chat.entries = [
    { kind: 'user', text: 'Review octo/repo #1' },
    { kind: 'step', text: 'Fetching pull request #1' },
    { kind: 'stage', text: 'Correctness' },
    { kind: 'step', text: 'Read src/stats.py', detail: 'cat src/stats.py' },
    { kind: 'step', text: 'Search for average' },
  ]
  const panel = await loadPanel(t, withChat(chat))
  const groups = [...panel.document.querySelectorAll('.steps')]
  assert.deepEqual(groups.map(group => group.querySelector('.steps-title').textContent), ['', 'Correctness'])
  assert.equal(groups[1].querySelector('.steps-latest').textContent, 'Search for average')
  assert.equal(groups[1].querySelector('.steps-count').textContent, '+1')
  assert.equal(groups[1].querySelector('.step').title, 'cat src/stats.py')
  assert.equal(panel.document.getElementById('working-label').textContent, 'Correctness…')
  chat.entries.push({ kind: 'text', text: 'Looks fine.', engine: 'claude', mode: 'review' })
  await panel.chrome.storage.session.set({ [`chat:${KEY}`]: chat })
  await panel.settle()
  assert.equal(groups[1].classList.contains('done'), true)
  assert.equal(panel.document.querySelector('.message.assistant .comment-header').textContent, 'Claude')
})

test('a growing answer is re-rendered in place', async t => {
  const chat = reviewed({ running: true })
  chat.entries = [{ kind: 'user', text: 'Review' }, { kind: 'text', text: 'First', engine: 'claude', mode: 'ask' }]
  const panel = await loadPanel(t, withChat(chat))
  chat.entries[1].text = 'First and **second**'
  await panel.chrome.storage.session.set({ [`chat:${KEY}`]: chat })
  await panel.settle()
  assert.equal(panel.document.querySelectorAll('.message.assistant').length, 1)
  assert.equal(panel.document.querySelector('.message.assistant strong').textContent, 'second')
})

test('when no clone is found the panel offers to point to one or to clone', async t => {
  const chat = reviewed({ running: true })
  chat.entries = [{ kind: 'user', text: 'Review' }, { kind: 'clone', repo: 'octo/repo', roots: ['~/code'] }]
  const panel = await loadPanel(t, withChat(chat))
  assert.equal(panel.document.getElementById('working').hidden, true)
  const form = panel.document.querySelector('.link-form')
  form.querySelector('input').value = ' ~/git/repo '
  form.dispatchEvent(new panel.window.Event('submit', { cancelable: true }))
  await panel.click(panel.button('Clone into ~/code/repo'))
  assert.deepEqual(panel.sent('link-repo'), [{ type: 'link-repo', key: KEY, path: '~/git/repo' }])
  assert.deepEqual(panel.sent('clone-repo'), [{ type: 'clone-repo', root: '~/code', key: KEY }])
})

test('several clones give a choice', async t => {
  const chat = reviewed({ running: true })
  const candidates = [{ path: '/code/repo', branch: 'main' }, { path: '/work/repo', branch: '' }]
  chat.entries = [{ kind: 'user', text: 'Review' }, { kind: 'choices', repo: 'octo/repo', candidates }]
  const panel = await loadPanel(t, withChat(chat))
  const choices = [...panel.document.querySelectorAll('#transcript .choices button')]
  assert.deepEqual(choices.map(choice => choice.textContent), ['/code/repo (main)', '/work/repo'])
  await panel.click(choices[1])
  assert.deepEqual(panel.sent('choose-folder'), [{ type: 'choose-folder', path: '/work/repo', key: KEY }])
  assert.equal(choices[0].disabled, true)
})

test('a usage limit offers to continue with another agent that can do the job', async t => {
  const engines = [ENGINES[0], { ...ENGINES[1], state: 'ready', available: true }, ENGINES[2]]
  const chat = reviewed()
  const request = { mode: 'ask', text: 'Post it', label: 'Post findings', action: true }
  chat.entries.push({ kind: 'limit', engine: 'claude', text: 'You hit your limit', resetsAt: 1900000000, window: 'five_hour', request })
  const panel = await loadPanel(t, withChat(chat, { local: { engines } }))
  const callout = panel.document.querySelector('.callout.limit')
  assert.equal(callout.querySelector('.callout-title').textContent, 'Claude usage limit reached')
  assert.match(callout.textContent, /The 5-hour limit resets at /)
  assert.deepEqual([...callout.querySelectorAll('button')].map(button => button.textContent), ['Continue with Codex'])
  await panel.click(callout.querySelector('button'))
  assert.equal(panel.data.local.selection.engine, 'codex')
  assert.equal(panel.sent('start')[0].request.label, 'Post findings')
})
