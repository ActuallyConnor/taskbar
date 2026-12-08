import { app, BrowserWindow, ipcMain, Menu, Notification, safeStorage, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { applyMoves, approve, changes, comment, details, fetchBoard, findLine, note, reply, resolve } from './gitlab.js'
import { ask, chatCardId, chatKey, explainPrompt, parseComments, postPrompt, queue, reviewPrompt } from './reviewer.js'
import { forPage, merge, reviewer, withDefaults } from './settings.js'
import { execFileSync } from 'node:child_process'

// keep the data folder named after the package, so the rename does not lose the saved token and reviews
app.setPath('userData', app.getPath('userData'))
app.setName('Task Bar')

// opened from Finder, the app gets a short PATH and cannot find claude, codex or glab; use the login shell's PATH
if (app.isPackaged) {
  try { process.env.PATH = execFileSync(process.env.SHELL || '/bin/zsh', ['-ilc', 'printf %s "$PATH"'], { encoding: 'utf8', timeout: 5000 }) } catch {}
}

const POLL_MS = 2 * 60 * 1000
const ALERT = new Set(['Needs re-review', 'Has feedback'])

// ponytail: dev = vite dev server inside main process, so one command runs everything
const dev = !app.isPackaged && !process.argv.includes('--prod')
let devUrl
if (dev) {
  const { createServer } = await import('vite')
  const server = await (await createServer()).listen()
  devUrl = server.resolvedUrls.local[0]
}

const configPath = () => path.join(app.getPath('userData'), 'config.json')

// All of the settings, with the token decrypted. See settings.js for the defaults.
function loadSettings() {
  let saved
  try { saved = JSON.parse(fs.readFileSync(configPath(), 'utf8')) } catch { saved = null }
  let token = ''
  try { if (saved?.token) token = safeStorage.decryptString(Buffer.from(saved.token, 'base64')) } catch {}
  return withDefaults({ ...saved, token })
}

// Just the GitLab credentials, or null when the app has no token yet.
function loadConfig() {
  const { host, token } = loadSettings()
  return token ? { host, token } : null
}

// Saves the page's changes. An empty token means "keep the saved one"; see settings.js.
function saveSettings(patch) {
  const next = merge(loadSettings(), patch)
  const token = safeStorage.encryptString(next.token).toString('base64')
  fs.writeFileSync(configPath(), JSON.stringify({ ...next, token }), { mode: 0o600 })
  return next
}

let win
let state = {}

// AI chats about an MR, keyed by chatKey (card id + kind). They live here (not in the page) so they keep running when
// the page reloads, and are saved to disk so they come back after a restart. The CLIs keep their own sessions, so
// follow-ups still work. ponytail: the file keeps the name reviews.json so reviews saved by older versions are not lost.
const chatsPath = () => path.join(app.getPath('userData'), 'reviews.json')
function loadChats() {
  try {
    const saved = JSON.parse(fs.readFileSync(chatsPath(), 'utf8'))
    return new Map(Object.entries(saved).map(([key, r]) => [
      key.includes(':') ? key : chatKey(key, 'review'), // chats saved before explanations existed were all reviews
      // a turn that was running when the app quit is gone; say so instead of spinning forever
      { ...r, busy: false, queued: false, error: r.busy ? 'Stopped when the app quit. Try again.' : r.error },
    ]))
  } catch {
    return new Map()
  }
}
const chats = loadChats()
function sendChats() {
  fs.writeFileSync(chatsPath(), JSON.stringify(Object.fromEntries(chats)), { mode: 0o600 })
  win?.webContents.send('chats', Object.fromEntries(chats))
}
// Past notifications, newest first, saved to disk so the list survives a restart.
const notificationsPath = () => path.join(app.getPath('userData'), 'notifications.json')
let notifications = (() => { try { return JSON.parse(fs.readFileSync(notificationsPath(), 'utf8')) } catch { return [] } })()
function sendNotifications() {
  fs.writeFileSync(notificationsPath(), JSON.stringify(notifications), { mode: 0o600 })
  win?.webContents.send('notifications', notifications)
}

// Cards you dragged to another column, keyed by card id: { status, updatedAt }. See applyMoves.
const movesPath = () => path.join(app.getPath('userData'), 'moves.json')
const moves = (() => { try { return new Map(Object.entries(JSON.parse(fs.readFileSync(movesPath(), 'utf8'))).map(([id, m]) => [Number(id), m])) } catch { return new Map() } })()
const saveMoves = () => fs.writeFileSync(movesPath(), JSON.stringify(Object.fromEntries(moves)), { mode: 0o600 })

const openMr = id => (win.show(), win.focus(), win.webContents.send('select', id))

function push(card, title) {
  const body = `${card.title}\n${card.ref}`
  // ponytail: keep the last 100; older ones drop off
  notifications = [{ id: crypto.randomUUID(), mrId: card.id, title, body, at: new Date().toISOString() }, ...notifications].slice(0, 100)
  sendNotifications()
  // silent is the macOS notification sound; "Audible notifications" in Settings turns it on
  const n = new Notification({ title, body, silent: !loadSettings().sound })
  n.on('click', () => openMr(card.id))
  n.show()
  app.dock?.bounce() // one jump in the Dock; macOS skips it when the app is already in front
}

// every card the page can open, so a merged MR can still be explained
const allCards = board => [...board.reviewing, ...board.mine, ...(board.merged ?? [])]

let seen = null // status of each card at the last load; null until first load so startup does not spam

function notify(board) {
  const cards = [...board.reviewing, ...board.mine]
  if (seen) {
    for (const c of cards) {
      const was = seen.get(c.id)
      if (ALERT.has(c.status) && !ALERT.has(was)) push(c, c.status)
      // a new MR to review: tell you, and (unless turned off) have the AI read it before you do
      else if (!was && board.reviewing.includes(c)) (push(c, 'Review requested'), autoReview(c))
    }
  }
  seen = new Map(cards.map(c => [c.id, c.status]))
  app.setBadgeCount(cards.filter(c => ALERT.has(c.status)).length)
}

async function load() {
  const config = loadConfig()
  if (!config) return (state = { needsConfig: true })
  try {
    const board = await fetchBoard(config)
    const stale = applyMoves([...board.reviewing, ...board.mine], moves)
    // also forget moves for MRs that left the board
    const ids = new Set([...board.reviewing, ...board.mine].map(c => c.id))
    const left = [...moves.keys()].filter(id => !ids.has(id))
    if (stale.length || left.length) ([...stale, ...left].forEach(id => moves.delete(id)), saveMoves())
    notify(board)
    // drop chats for MRs that left the board (closed, or merged so long ago they fell off the Merged tab)
    const onBoard = new Set(allCards(board).map(c => c.id))
    const gone = [...chats.keys()].filter(k => !onBoard.has(chatCardId(k)) && !chats.get(k).busy)
    if (gone.length) (gone.forEach(k => chats.delete(k)), sendChats())
    state = { board, fetchedAt: new Date().toISOString() }
  } catch (e) {
    // a token is saved, so this is a failed load, not a missing setup: the page must not stay on Settings
    state = { ...state, needsConfig: false, error: e.message }
  }
  return state
}

const openExternalHandler = ({ url }) => {
  if (url.startsWith('https://')) shell.openExternal(url)
  return { action: 'deny' }
}

const mrId = ({ projectId, iid }) => {
  if (!Number.isInteger(projectId) || !Number.isInteger(iid)) throw new Error('Bad MR id')
  return [projectId, iid]
}

let inflight
const refresh = () => (inflight ??= load().finally(() => (inflight = null))).then(s => (win?.webContents.send('state', s), s))

const sendSettings = () => win?.webContents.send('settings', forPage(loadSettings()))

ipcMain.handle('settings:get', () => forPage(loadSettings()))
ipcMain.handle('settings:save', (_e, patch) => {
  const before = loadConfig()
  saveSettings(patch)
  sendSettings()
  const after = loadConfig()
  // a new token or host means a different board; do not notify for everything on it
  if (before?.host !== after.host || before?.token !== after.token) seen = null
  // turning automatic reviews off stops the ones that have not started
  if (!loadSettings().auto) autoQueue.keys().forEach(cancel)
  return refresh()
})
ipcMain.handle('refresh', refresh)
ipcMain.handle('mr:details', (_e, mr) => details(loadConfig(), ...mrId(mr)))
ipcMain.handle('mr:changes', (_e, mr) => changes(loadConfig(), ...mrId(mr)))
const text = s => { if (typeof s !== 'string' || !s.trim()) throw new Error('Comment is empty'); return s }
const discussion = id => { if (!/^[0-9a-f]+$/.test(id)) throw new Error('Bad thread id'); return id }
const line = n => { if (n !== undefined && !Number.isInteger(n)) throw new Error('Bad line'); return n }
const row = r => {
  if (!['add', 'del', 'ctx'].includes(r?.type)) throw new Error('Bad line')
  return { type: r.type, old: line(r.old), new: line(r.new), pos: r.pos && [line(r.pos[0]), line(r.pos[1])] }
}
ipcMain.handle('mr:comment', (_e, mr, c) => comment(loadConfig(), ...mrId(mr), {
  refs: c.refs, oldPath: String(c.oldPath), newPath: String(c.newPath), start: row(c.start), end: row(c.end), body: text(c.body),
}))
ipcMain.handle('mr:note', (_e, mr, body) => note(loadConfig(), ...mrId(mr), text(body)))
ipcMain.handle('mr:reply', (_e, mr, id, body) => reply(loadConfig(), ...mrId(mr), discussion(id), text(body)))
ipcMain.handle('mr:resolve', (_e, mr, id, resolved) => resolve(loadConfig(), ...mrId(mr), discussion(id), resolved))
const MOVABLE = new Set(['To review', 'Needs re-review', 'Waiting on author', 'Approved', 'Draft', 'In review', 'Has feedback', 'Ready to merge'])
ipcMain.handle('mr:move', (_e, id, status) => {
  if (!MOVABLE.has(status)) throw new Error('Bad column')
  const card = state.board && [...state.board.reviewing, ...state.board.mine].find(c => c.id === id)
  if (!card) throw new Error('MR is not on the board')
  moves.set(id, { status, updatedAt: card.updatedAt })
  saveMoves()
  card.status = status
  seen?.set(id, status) // a manual move is not news; do not notify for it
  app.setBadgeCount([...state.board.reviewing, ...state.board.mine].filter(c => ALERT.has(c.status)).length)
  win?.webContents.send('state', state)
})
ipcMain.handle('mr:approve', async (_e, mr) => {
  await approve(loadConfig(), ...mrId(mr))
  return refresh()
})


const cardFor = mr => {
  const [projectId, iid] = mrId(mr)
  const c = state.board && allCards(state.board).find(c => c.projectId === projectId && c.iid === iid)
  if (!c) throw new Error('MR not on the board')
  return c
}

const running = new Map() // chatKey → AbortController of the turn in flight (kept out of chats: it cannot go over IPC)

// the first prompt of each kind of chat, and what its notification says when the turn ends
const START = { review: reviewPrompt, explain: explainPrompt }
const DONE = { review: ['AI review finished', 'AI review failed'], explain: ['Explanation ready', 'Explanation failed'] }

// after (optional) turns the AI's reply into the text shown in the chat. Resolves when the turn has finished.
function turn(card, kind, prompt, after) {
  const key = chatKey(card.id, kind)
  const r = chats.get(key)
  const ctl = new AbortController()
  running.set(key, ctl)
  r.busy = true
  r.queued = false // an automatic review stops waiting the moment its turn starts
  r.error = null
  sendChats()
  return ask(r.provider, prompt, r.session, ctl.signal)
    .then(async ({ session, text }) => {
      r.session = session
      r.messages.push({ role: 'assistant', text: after ? await after(text) : text })
    })
    .catch(e => { r.error = ctl.signal.aborted ? 'Cancelled.' : e.message })
    .finally(() => {
      running.delete(key)
      r.busy = false
      sendChats()
      if (!ctl.signal.aborted) push(card, DONE[kind][r.error ? 1 : 0])
    })
}

// Automatic reviews: an MR that arrives for you is reviewed with the preferred tool, so the findings are waiting when
// you open it. "Review new MRs automatically" in Settings turns this off. Only MRs that turn up while the app is
// running are reviewed, so a restart does not review the whole board at once.
const autoQueue = queue(card => {
  const key = chatKey(card.id, 'review')
  // turned off while this one waited: forget it, so the card does not spin for a review that will not happen
  if (!loadSettings().auto) return (chats.delete(key), sendChats())
  return turn(card, 'review', START.review(card.url))
})

function autoReview(card) {
  const settings = loadSettings()
  if (!settings.auto) return
  const provider = reviewer(settings)
  if (!provider) return // both tools turned off in Settings
  const key = chatKey(card.id, 'review')
  if (chats.has(key)) return // reviewed already, or being reviewed right now
  // busy from the moment it joins the queue, so the card spins and the AI review buttons stay disabled
  chats.set(key, { provider, auto: true, messages: [], busy: true, queued: true })
  autoQueue.add(key, card)
  sendChats()
}

// Stops a turn part way through, or takes the MR out of the queue when its automatic review has not started yet.
function cancel(key) {
  const ctl = running.get(key)
  if (ctl) return ctl.abort()
  if (autoQueue.drop(key)) (chats.delete(key), sendChats())
}

ipcMain.handle('notifications:get', () => notifications)
ipcMain.handle('notifications:clear', (_e, id) => {
  notifications = typeof id === 'string' ? notifications.filter(n => n.id !== id) : []
  sendNotifications()
})

const chatKind = k => { if (!['review', 'explain'].includes(k)) throw new Error('Bad chat'); return k }
const NAME = { claude: 'Claude', codex: 'Codex' }
const chatProvider = p => {
  if (!NAME[p]) throw new Error('Bad provider')
  if (!loadSettings()[p]) throw new Error(`${NAME[p]} is turned off in Settings`)
  return p
}

ipcMain.handle('chat:get', () => Object.fromEntries(chats))
ipcMain.handle('chat:start', (_e, mr, kind, provider) => {
  const c = cardFor(mr)
  const key = chatKey(c.id, chatKind(kind))
  if (chats.get(key)?.busy) return
  chats.set(key, { provider: chatProvider(provider), messages: [], busy: false })
  turn(c, kind, START[kind](c.url))
})
ipcMain.handle('chat:cancel', (_e, mr, kind) => cancel(chatKey(cardFor(mr).id, chatKind(kind))))
ipcMain.handle('chat:ask', (_e, mr, kind, question) => {
  const c = cardFor(mr)
  const r = chats.get(chatKey(c.id, chatKind(kind)))
  if (!r || r.busy || !r.session || !question?.trim()) return
  r.messages.push({ role: 'user', text: question.trim() })
  turn(c, kind, question.trim())
})

// Ask the AI for its findings as JSON, then post each one as an inline comment on its diff line.
// Findings on lines that are not in the diff are listed in the chat, not posted as general comments.
async function postComments(card, text) {
  const list = parseComments(text)
  const config = loadConfig()
  const { refs, files } = await changes(config, card.projectId, card.iid)
  const posted = [], skipped = []
  for (const c of list) {
    const at = findLine(files, c)
    const where = `\`${c.path}:${c.line}\``
    if (!at) { skipped.push(`${where} (line is not in the diff)`); continue }
    try {
      await comment(config, card.projectId, card.iid, { refs, oldPath: at.file.oldPath, newPath: at.file.newPath, start: at.row, end: at.row, body: c.body })
      posted.push(where)
    } catch (e) { skipped.push(`${where} (${e.message})`) }
  }
  return [
    `Posted ${posted.length} inline comment${posted.length === 1 ? '' : 's'}.`,
    ...posted.map(p => `- ${p}`),
    ...(skipped.length ? ['', `Not posted (${skipped.length}):`, ...skipped.map(s => `- ${s}`)] : []),
  ].join('\n')
}
ipcMain.handle('review:post', (_e, mr) => {
  const c = cardFor(mr)
  const r = chats.get(chatKey(c.id, 'review'))
  if (!r || r.busy || !r.session) return
  r.messages.push({ role: 'user', text: 'Post review' })
  turn(c, 'review', postPrompt, text => postComments(c, text))
})

const icon = path.join(import.meta.dirname, 'icon.png')

const openSettings = () => (win.show(), win.focus(), win.webContents.send('settings:open'))

// The default menu has no Settings item, so build our own. Everything else is the stock menu, so
// Cmd+C, Cmd+R and the window commands keep working.
const settingsItem = { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: openSettings }
const mac = process.platform === 'darwin'
const menu = () => Menu.buildFromTemplate([
  ...(mac ? [{ label: app.name, submenu: [
    { role: 'about' },
    { type: 'separator' },
    settingsItem,
    { type: 'separator' },
    { role: 'services' },
    { type: 'separator' },
    { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
    { type: 'separator' },
    { role: 'quit' },
  ] }] : [{ label: '&File', submenu: [settingsItem, { type: 'separator' }, { role: 'quit' }] }]),
  { role: 'editMenu' },
  { role: 'viewMenu' },
  { role: 'windowMenu' },
])

app.whenReady().then(() => {
  app.dock?.setIcon(icon) // macOS ignores the window icon; set the Dock icon instead
  Menu.setApplicationMenu(menu())
  win = new BrowserWindow({
    width: 1300,
    height: 800,
    icon,
    webPreferences: { preload: path.join(import.meta.dirname, 'preload.cjs') },
  })
  win.maximize() // fill the screen (not macOS full screen mode); the size above is the size when you un-maximize
  win.webContents.setWindowOpenHandler(openExternalHandler)
  win.webContents.on('will-navigate', (e, url) => {
    // a link click in a comment must never replace the app; send it to the browser instead
    e.preventDefault()
    openExternalHandler({ url })
  })
  dev ? win.loadURL(devUrl) : win.loadFile('dist/index.html')
  setInterval(refresh, POLL_MS)
})

app.on('window-all-closed', () => app.quit())
