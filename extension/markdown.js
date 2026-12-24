const markdown = window.markdownit({ html: false, linkify: false }).disable('image')
const SANITIZER_OPTIONS = { USE_PROFILES: { html: true }, FORBID_TAGS: ['img', 'style', 'form', 'input', 'button'] }
const FILE_REFERENCE = '((?:[\\w@.+-]+\\/)*[\\w@.+-]+\\.[A-Za-z][A-Za-z0-9]*|(?:[\\w@.+-]+\\/)+[\\w@.+-]+):(\\d+)(?:-(\\d+))?'
const CODE_REFERENCE_PATTERN = new RegExp(`^${FILE_REFERENCE}$`)
const TEXT_REFERENCE_PATTERN = new RegExp(`(?<![\\w/.-])${FILE_REFERENCE}(?![\\w-])`, 'g')

const TRUSTED_LINK_PATTERN = /^https:\/\/github\.com\//
const FINDING_MARKER_PATTERN = /^\s*\d+[.)]\s+/

markdown.core.ruler.push('finding_lines', state => {
  let ordered = false
  for (const token of state.tokens) {
    if (token.level === 0 && token.type === 'ordered_list_open') ordered = true
    else if (token.level === 0 && token.type === 'bullet_list_open') ordered = false
    else if (ordered && token.level === 1 && token.type === 'list_item_open' && token.map) {
      token.attrSet('data-lines', `${token.map[0]}-${token.map[1]}`)
    }
  }
})

function findingSource(text, item) {
  const [start, end] = item.dataset.lines.split('-').map(Number)
  const lines = text.split('\n').slice(start, end)
  const marker = (lines[0].match(FINDING_MARKER_PATTERN) || [''])[0]
  const indent = new RegExp(`^ {0,${marker.length}}`)
  return lines
    .map((line, index) => (index === 0 ? line.slice(marker.length) : line.replace(indent, '')))
    .join('\n')
    .trim()
}

function fileLink(match) {
  const link = document.createElement('a')
  link.className = 'file-link'
  link.href = '#'
  link.title = 'Show this line in the pull request'
  link.dataset.path = match[1]
  link.dataset.line = match[2]
  link.dataset.endLine = match[3] || match[2]
  return link
}

function linkCodeReferences(container) {
  for (const code of container.querySelectorAll('code')) {
    if (code.closest('pre, a')) continue
    const match = code.textContent.trim().match(CODE_REFERENCE_PATTERN)
    if (!match) continue
    const link = fileLink(match)
    code.replaceWith(link)
    link.append(code)
  }
}

function linkTextReferences(container) {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  const nodes = []
  while (walker.nextNode()) {
    if (!walker.currentNode.parentElement.closest('pre, code, a')) nodes.push(walker.currentNode)
  }
  for (const node of nodes) {
    const matches = [...node.textContent.matchAll(TEXT_REFERENCE_PATTERN)]
    if (!matches.length) continue
    const fragment = document.createDocumentFragment()
    let position = 0
    for (const match of matches) {
      fragment.append(node.textContent.slice(position, match.index))
      const link = fileLink(match)
      const code = document.createElement('code')
      code.textContent = match[0]
      link.append(code)
      fragment.append(link)
      position = match.index + match[0].length
    }
    fragment.append(node.textContent.slice(position))
    node.replaceWith(fragment)
  }
}

function renderMarkdown(text) {
  const container = document.createElement('div')
  container.className = 'markdown'
  container.innerHTML = DOMPurify.sanitize(markdown.render(text), SANITIZER_OPTIONS)
  for (const link of container.querySelectorAll('a')) {
    const address = link.getAttribute('href') || ''
    if (!TRUSTED_LINK_PATTERN.test(address)) {
      link.replaceWith(link.textContent === address ? address : `${link.textContent} (${address})`)
      continue
    }
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
  }
  linkCodeReferences(container)
  linkTextReferences(container)
  for (const table of container.querySelectorAll('table')) {
    const wrapper = document.createElement('div')
    wrapper.className = 'table-scroll'
    table.replaceWith(wrapper)
    wrapper.append(table)
  }
  return container
}
