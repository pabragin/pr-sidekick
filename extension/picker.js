const MODEL_SEARCH_THRESHOLD = 8
const MAX_RECENT_MODELS = 4
const COPIED_LABEL_MS = 1500
const STATE_LABELS = { ready: 'Ready', not_signed_in: 'Not signed in', not_installed: 'Not installed' }
const WORKTREE_HINT =
  'Reviews and questions run read-only: on a pull request in a separate checkout of its head, on issues and code pages in your clone. Posting to GitHub still runs in your clone.'

const menus = {
  agent: document.getElementById('agent-menu'),
  model: document.getElementById('model-menu'),
}
const pickerState = { open: null, expanded: null, query: '', active: 0 }

function menuParts(name) {
  return { button: menus[name].querySelector('.picker-button'), popover: menus[name].querySelector('.menu-popover') }
}

function closeMenus() {
  for (const name of Object.keys(menus)) {
    const { button, popover } = menuParts(name)
    popover.hidden = true
    popover.replaceChildren()
    button.setAttribute('aria-expanded', 'false')
  }
  pickerState.open = null
}

function openMenu(name) {
  closeMenus()
  pickerState.open = name
  pickerState.query = ''
  pickerState.active = 0
  const { button, popover } = menuParts(name)
  button.setAttribute('aria-expanded', 'true')
  popover.hidden = false
  renderOpenMenu()
}

function renderOpenMenu() {
  if (!pickerState.open) return
  const { popover } = menuParts(pickerState.open)
  popover.replaceChildren(...(pickerState.open === 'agent' ? agentMenuContent() : modelMenuContent()))
  const search = popover.querySelector('.menu-search input')
  if (search) {
    search.focus()
    search.setSelectionRange(search.value.length, search.value.length)
  }
}

function stateDot(ready) {
  return element('span', ready ? 'dot ok' : 'dot warn')
}

function fixSteps(engine) {
  const list = element('div', 'menu-fix')
  for (const step of engine.fix || []) {
    const row = element('div', 'fix-step')
    row.append(element('div', 'fix-text', step.text))
    if (step.command) {
      const command = element('div', 'fix-command')
      const copy = element('button', 'link', 'Copy')
      copy.type = 'button'
      copy.addEventListener('click', async event => {
        event.stopPropagation()
        await navigator.clipboard.writeText(step.command)
        copy.textContent = 'Copied'
        setTimeout(() => (copy.textContent = 'Copy'), COPIED_LABEL_MS)
      })
      command.append(element('code', '', step.command), copy)
      row.append(command)
    }
    list.append(row)
  }
  return list
}

function agentMenuContent() {
  const head = element('div', 'menu-head', 'Agent')
  const list = element('div', 'menu-list')
  for (const engine of view.engines) {
    const selected = engine.id === view.selection.engine
    const item = element('button', selected ? 'menu-item selected' : 'menu-item')
    item.type = 'button'
    const state = element('span', engine.available ? 'menu-state' : 'menu-state warn')
    state.append(stateDot(engine.available), STATE_LABELS[engine.state] || 'Not available')
    item.append(element('span', 'menu-check'), element('span', 'menu-label', engine.label), state)
    item.addEventListener('click', () => {
      if (engine.available) {
        selectEngine(engine.id)
        closeMenus()
        return
      }
      pickerState.expanded = pickerState.expanded === engine.id ? null : engine.id
      renderOpenMenu()
    })
    list.append(item)
    if (!engine.available && (pickerState.expanded === engine.id || selected)) list.append(fixSteps(engine))
  }
  const option = element('label', 'menu-option')
  const checkbox = element('input')
  checkbox.type = 'checkbox'
  checkbox.checked = Boolean(view.options.worktree)
  checkbox.addEventListener('change', () => setOption('worktree', checkbox.checked))
  const optionText = element('span', 'menu-label')
  optionText.append(element('span', '', 'Isolated worktree'), element('span', 'menu-sub', WORKTREE_HINT))
  option.append(checkbox, optionText)
  const notifyOption = element('label', 'menu-option')
  const notifyBox = element('input')
  notifyBox.type = 'checkbox'
  notifyBox.checked = Boolean(view.options.notify)
  notifyBox.addEventListener('change', () => setNotify(notifyBox.checked))
  const notifyText = element('span', 'menu-label')
  notifyText.append(element('span', '', 'Notify when done'), element('span', 'menu-sub', 'A system notification when a run ends while the panel shows another page.'))
  notifyOption.append(notifyBox, notifyText)
  const parallelOption = element('label', 'menu-option')
  const parallelSelect = element('select')
  for (const count of PARALLEL_RUN_CHOICES) parallelSelect.append(new Option(count, count))
  parallelSelect.value = view.options.parallel || DEFAULT_PARALLEL_RUNS
  parallelSelect.addEventListener('change', () => setOption('parallel', Number(parallelSelect.value)))
  const parallelText = element('span', 'menu-label')
  parallelText.append(element('span', '', 'Requests at once'), element('span', 'menu-sub', 'How many pages can have a request in progress at the same time.'))
  parallelOption.append(parallelSelect, parallelText)
  const foot = element('div', 'menu-foot')
  const recheck = element('button', 'link', 'Re-check')
  recheck.type = 'button'
  recheck.addEventListener('click', () => {
    recheck.textContent = 'Checking…'
    recheck.disabled = true
    recheckEngines()
  })
  foot.append(element('span', '', 'Agents installed on this computer'), recheck)
  const sections = [head, list, option, notifyOption, parallelOption, foot]
  if (view.pr && view.dismissed.length) {
    const kept = element('div', 'menu-foot')
    const forget = element('button', 'link', 'Forget them')
    forget.type = 'button'
    forget.addEventListener('click', () => {
      forgetDismissed()
      closeMenus()
    })
    kept.append(element('span', '', `Dismissed findings in this repository: ${view.dismissed.length}`), forget)
    sections.push(kept)
  }
  if (!canUpdateHost()) return sections
  const maintenance = element('div', 'menu-foot')
  const update = element('button', 'link', view.host.updating ? 'Updating…' : 'Update the local host')
  update.type = 'button'
  update.disabled = Boolean(view.host.updating)
  update.addEventListener('click', updateHost)
  maintenance.append(element('span', '', view.host.error || 'Gets the newest version from GitHub'), update)
  return [...sections, maintenance]
}

function matchingModels(engine) {
  const query = pickerState.query.trim().toLowerCase()
  return engine.models.filter(model => `${model.label} ${model.id}`.toLowerCase().includes(query))
}

function pickModel(id) {
  selectModel(id)
  closeMenus()
}

function modelItem(model, index) {
  const selected = model.id === view.selection.model
  const classes = ['menu-item']
  if (selected) classes.push('selected')
  if (index === pickerState.active && pickerState.query) classes.push('active')
  const item = element('button', classes.join(' '))
  item.type = 'button'
  const label = element('span', 'menu-label')
  label.append(element('span', '', model.label))
  if (model.description) label.append(element('span', 'menu-sub', model.description))
  item.append(element('span', 'menu-check'), label)
  item.addEventListener('click', () => pickModel(model.id))
  return item
}

function modelSearch(engine, list) {
  const search = element('div', 'menu-search')
  const input = element('input')
  input.type = 'text'
  input.placeholder = 'Search models'
  input.spellcheck = false
  input.value = pickerState.query
  input.setAttribute('aria-label', 'Search models')
  input.addEventListener('input', () => {
    pickerState.query = input.value
    pickerState.active = 0
    renderOpenMenu()
  })
  input.addEventListener('keydown', event => {
    const matches = matchingModels(engine)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      pickerState.active = Math.min(Math.max(pickerState.active + step, 0), Math.max(matches.length - 1, 0))
      list.querySelectorAll('.menu-item').forEach((item, index) => item.classList.toggle('active', index === pickerState.active))
      const active = list.querySelector('.menu-item.active')
      if (active) active.scrollIntoView({ block: 'nearest' })
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (matches[pickerState.active]) pickModel(matches[pickerState.active].id)
      else if (input.value.trim()) pickModel(input.value.trim())
    }
  })
  search.append(input, element('span', 'menu-count', `${matchingModels(engine).length} of ${engine.models.length}`))
  return search
}

function recentModels(engine) {
  const known = new Set(engine.models.map(model => model.id))
  const recent = (view.recent[engine.id] || []).filter(id => id !== view.selection.model && known.has(id)).slice(0, MAX_RECENT_MODELS)
  if (!recent.length) return null
  const section = element('div', 'menu-recent')
  section.append(element('span', 'menu-title', 'Recently used'))
  for (const id of recent) {
    const pill = element('button', 'pill', id)
    pill.type = 'button'
    pill.addEventListener('click', () => pickModel(id))
    section.append(pill)
  }
  return section
}

function customModelForm(engine) {
  const known = engine.models.some(model => model.id === view.selection.model)
  const form = element('form', 'menu-custom')
  const input = element('input')
  input.type = 'text'
  input.placeholder = 'Custom model ID'
  input.spellcheck = false
  input.value = known ? '' : view.selection.model
  input.setAttribute('aria-label', 'Custom model ID')
  const use = element('button', 'btn btn-sm', 'Use')
  use.type = 'submit'
  form.append(input, use)
  form.addEventListener('submit', event => {
    event.preventDefault()
    if (input.value.trim()) pickModel(input.value.trim())
  })
  return form
}

function modelMenuContent() {
  const engine = currentEngine()
  const searchable = engine.models.length > MODEL_SEARCH_THRESHOLD
  const list = element('div', 'menu-list')
  const matches = matchingModels(engine)
  matches.forEach((model, index) => list.append(modelItem(model, index)))
  if (!matches.length) list.append(element('div', 'menu-empty', 'No model matches. Press Enter to use this ID.'))
  const content = [element('div', 'menu-head', `Model · ${engine.label}`)]
  if (searchable) content.push(modelSearch(engine, list))
  content.push(list)
  const recent = searchable ? recentModels(engine) : null
  if (recent) content.push(recent)
  if (!searchable) content.push(customModelForm(engine))
  return content
}

function modelLabel(engine, id) {
  const model = engine.models.find(candidate => candidate.id === id)
  return model ? model.label : id
}

function renderPicker() {
  const engine = currentEngine()
  const agent = menuParts('agent').button
  agent.replaceChildren(stateDot(engine.available), element('span', 'picker-label', engine.label), element('span', 'picker-caret'))
  const model = menuParts('model').button
  model.replaceChildren(element('span', 'picker-label', modelLabel(engine, view.selection.model)), element('span', 'picker-caret'))
  renderOpenMenu()
}

function setPickerDisabled(disabled) {
  for (const name of Object.keys(menus)) menuParts(name).button.disabled = disabled
  if (disabled) closeMenus()
}

for (const name of Object.keys(menus)) {
  menuParts(name).button.addEventListener('click', () => (pickerState.open === name ? closeMenus() : openMenu(name)))
}
document.addEventListener('mousedown', event => {
  if (pickerState.open && !menus[pickerState.open].contains(event.target)) closeMenus()
})
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && pickerState.open) closeMenus()
})
