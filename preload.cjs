const { contextBridge, ipcRenderer } = require('electron')

const mrId = ({ projectId, iid }) => ({ projectId, iid })

contextBridge.exposeInMainWorld('api', {
  // settings never include the token itself, only whether one is saved
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: patch => ipcRenderer.invoke('settings:save', patch),
  onSettings: fn => ipcRenderer.on('settings', (_e, s) => fn(s)),
  onOpenSettings: fn => ipcRenderer.on('settings:open', () => fn()),
  refresh: () => ipcRenderer.invoke('refresh'),
  details: mr => ipcRenderer.invoke('mr:details', mrId(mr)),
  changes: mr => ipcRenderer.invoke('mr:changes', mrId(mr)),
  comment: (mr, c) => ipcRenderer.invoke('mr:comment', mrId(mr), c),
  note: (mr, body) => ipcRenderer.invoke('mr:note', mrId(mr), body),
  reply: (mr, id, body) => ipcRenderer.invoke('mr:reply', mrId(mr), id, body),
  resolve: (mr, id, resolved) => ipcRenderer.invoke('mr:resolve', mrId(mr), id, resolved),
  move: (id, status) => ipcRenderer.invoke('mr:move', id, status),
  approveMr: mr => ipcRenderer.invoke('mr:approve', mrId(mr)),
  // kind is 'review' (the code review) or 'explain' (the plain-English explanation)
  getChats: () => ipcRenderer.invoke('chat:get'),
  startChat: (mr, kind, provider) => ipcRenderer.invoke('chat:start', mrId(mr), kind, provider),
  cancelChat: (mr, kind) => ipcRenderer.invoke('chat:cancel', mrId(mr), kind),
  askChat: (mr, kind, question) => ipcRenderer.invoke('chat:ask', mrId(mr), kind, question),
  postReview: mr => ipcRenderer.invoke('review:post', mrId(mr)),
  onChats: fn => ipcRenderer.on('chats', (_e, c) => fn(c)),
  onState: fn => ipcRenderer.on('state', (_e, s) => fn(s)),
  getNotifications: () => ipcRenderer.invoke('notifications:get'),
  clearNotifications: id => ipcRenderer.invoke('notifications:clear', id),
  onNotifications: fn => ipcRenderer.on('notifications', (_e, n) => fn(n)),
  onSelect: fn => ipcRenderer.on('select', (_e, id) => fn(id)),
})
