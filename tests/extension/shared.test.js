const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadShared } = require('./harness')

const evaluate = loadShared()
const parsePage = url => JSON.parse(evaluate(`JSON.stringify(parsePage(${JSON.stringify(url)}))`))

test('a pull request page', () => {
  assert.deepEqual(parsePage('https://github.com/octo/repo/pull/12/changes#diff-abc'), {
    kind: 'pr',
    repo: 'octo/repo',
    number: 12,
    key: 'octo/repo#12',
    label: 'octo/repo #12',
  })
})

test('an issue page', () => {
  const page = parsePage('https://github.com/octo/repo/issues/7')
  assert.equal(page.kind, 'issue')
  assert.equal(page.number, 7)
})

test('any other repository page', () => {
  assert.deepEqual(parsePage('https://github.com/octo/repo/blob/main/a.py#L3-L9'), { kind: 'repo', repo: 'octo/repo', key: 'octo/repo', label: 'octo/repo' })
  assert.equal(parsePage('https://github.com/octo/repo').kind, 'repo')
})

test('pages that are not a repository', () => {
  for (const url of ['https://github.com/settings/profile', 'https://github.com/octo', 'https://example.com/octo/repo/pull/1', '', null]) {
    assert.equal(parsePage(url), null, String(url))
  }
})

test('durations', () => {
  assert.equal(evaluate('formatDuration(4200)'), '4s')
  assert.equal(evaluate('formatDuration(125000)'), '2m 05s')
})

test('media links: attachments and local files, not repository paths or other sites', () => {
  const found = text => JSON.parse(evaluate(`JSON.stringify(${JSON.stringify(text)}.match(MEDIA_PATTERN))`))
  assert.deepEqual(found('Recording saved to ~/Desktop/run.mp4'), ['~/Desktop/run.mp4'])
  assert.deepEqual(found('See /tmp/shots/after.png and /tmp/shots/before.png.'), ['/tmp/shots/after.png', '/tmp/shots/before.png'])
  assert.deepEqual(found('https://github.com/user-attachments/assets/0f8fad5b-d9cb-469f-a165-70867728950e'), [
    'https://github.com/user-attachments/assets/0f8fad5b-d9cb-469f-a165-70867728950e',
  ])
  for (const text of ['The PR replaces docs/hero.png and docs/demo.gif.', 'See https://example.com/shots/a.png', 'icons/icon128.png is larger', './docs/a.png', 'archive /tmp/a.png.bak']) {
    assert.equal(found(text), null, text)
  }
})
