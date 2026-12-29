const HOST_NAME = 'com.pr_sidekick.host'
const REQUIRED_HOST_VERSION = 3
const SELF_UPDATING_HOST_VERSION = 2
const SETUP_COMMAND = 'curl -fsSL https://raw.githubusercontent.com/pabragin/pr-sidekick/main/setup.sh | bash'
const HOST_READY = 'ready'
const HOST_MISSING = 'missing'
const HOST_OUTDATED = 'outdated'
const PAGE_URL_PATTERN = /^https:\/\/github\.com\/([^/?#]+)\/([^/?#]+)(?:\/(pull|issues)\/(\d+))?/
const PULL_REQUEST = 'pr'
const ISSUE = 'issue'
const REPOSITORY = 'repo'
const NOT_OWNERS = [
  'about', 'apps', 'codespaces', 'collections', 'copilot', 'customer-stories', 'dashboard', 'discussions', 'enterprise', 'events',
  'explore', 'features', 'issues', 'login', 'marketplace', 'new', 'notifications', 'organizations', 'orgs', 'pricing', 'pulls',
  'search', 'security', 'sessions', 'settings', 'signup', 'site', 'sponsors', 'team', 'topics', 'trending', 'users',
]
const INVESTIGATE_LABEL = 'Investigate this issue'
const INVESTIGATE_PROMPT =
  'Investigate this issue in the code. Say whether it is a real problem, where it comes from (cite `path:line`), what a fix would change, and what is still unclear. Do not change anything yet.'
const DEFAULT_SELECTION = { engine: 'claude', model: 'default' }
const DEFAULT_PARALLEL_RUNS = 10
const PARALLEL_RUN_CHOICES = [1, 2, 3, 5, 10, 20]
const READ_ACCESS = 'read'
const FULL_ACCESS = 'full'
const MS_PER_SECOND = 1000
const SECONDS_PER_MINUTE = 60
const PERCENT = 100
const LIMIT_WINDOW_LABELS = { five_hour: '5-hour', seven_day: 'weekly' }

function parsePage(url) {
  const match = (url || '').match(PAGE_URL_PATTERN)
  if (!match || NOT_OWNERS.includes(match[1])) return null
  const repo = `${match[1]}/${match[2]}`
  if (!match[4]) return { kind: REPOSITORY, repo, key: repo, label: repo }
  const kind = match[3] === 'pull' ? PULL_REQUEST : ISSUE
  return { kind, repo, number: Number(match[4]), key: `${repo}#${match[4]}`, label: `${repo} #${match[4]}` }
}

function formatDuration(milliseconds) {
  const seconds = Math.max(0, Math.round(milliseconds / MS_PER_SECOND))
  if (seconds < SECONDS_PER_MINUTE) return `${seconds}s`
  return `${Math.floor(seconds / SECONDS_PER_MINUTE)}m ${String(seconds % SECONDS_PER_MINUTE).padStart(2, '0')}s`
}

function formatReset(unixSeconds) {
  const reset = new Date(unixSeconds * MS_PER_SECOND)
  const time = reset.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (reset.toDateString() === new Date().toDateString()) return time
  return `${reset.toLocaleDateString([], { weekday: 'long' })}, ${time}`
}

function limitWindowLabel(window) {
  return LIMIT_WINDOW_LABELS[window] || 'usage'
}

function chatStorageKey(key) {
  return `chat:${key}`
}

const RUN_RUNNING = 'running'
const RUN_DONE = 'done'
const MAX_DISMISSED = 30
const MAX_DISMISSED_CHARS = 500

function dismissedStorageKey(repo) {
  return `dismissed:${repo.toLowerCase()}`
}

const MEDIA_PATTERN =
  /https:\/\/github\.com\/user-attachments\/assets\/[0-9a-f-]{36}|https:\/\/(?:private-)?user-images\.githubusercontent\.com\/[\w./%-]+|(?<![\w./:~-])(?:~|\/)[^\s`'"<>()|]*\.(?:mp4|webm|mov|png|jpe?g|gif|webp)(?!\w|\.\w)/gi

function folderStorageKey(repo) {
  return `folder:${repo}`
}
