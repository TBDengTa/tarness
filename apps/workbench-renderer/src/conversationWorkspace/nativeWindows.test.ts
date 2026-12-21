import { describe, expect, it, vi } from 'vitest'
import { ConversationWorkspaceStore } from './store'

const chat = { targetId: null, workspaceId: 'w1', sessionId: 'chat-a' }

describe('conversation workspace native windows', () => {
  it('moves the current conversation into an independent system window and keeps its document', () => {
    const store = new ConversationWorkspaceStore(null)
    store.setGeometry({ x: 0, y: 0, width: 1600, height: 1000 }, { x: 100, y: 80, width: 1400, height: 900 })
    const view = store.open(chat, 'current')
    const documentId = store.documentFor(view)!.id

    const id = store.openNative(documentId, { x: 120, y: 90, width: 800, height: 700 })
    expect(id).toBe(view)
    const record = store.manager.get(view)!
    expect(record.placement).toBe('native')
    expect(record.pin).toBe('window')
    expect(record.rect).toEqual({ x: 120, y: 90, width: 800, height: 700 })
    expect(store.getSnapshot().documents.find(doc => doc.id === documentId)?.ref).toEqual(chat)

    // A second request focuses the same window instead of duplicating the view.
    expect(store.openNative(documentId)).toBe(view)
    expect(store.getSnapshot().views.filter(item => item.documentId === documentId)).toHaveLength(1)
  })

  it('opens a new conversation directly in an independent system window', () => {
    const store = new ConversationWorkspaceStore(null)
    const owner = store.open(chat, 'current')
    const ownerDocument = store.documentFor(owner)!

    const id = store.openNewNative(ownerDocument, { x: 10, y: 20, width: 700, height: 600 })
    const record = store.manager.get(id)!
    expect(record.placement).toBe('native')
    expect(record.pin).toBe('window')
    const document = store.documentFor(id)!
    expect(document.ref).toMatchObject({ targetId: chat.targetId, workspaceId: chat.workspaceId, draftId: expect.any(String) })
    expect(document.ref.sessionId).toBeUndefined()
    expect(store.getSnapshot().views.find(view => view.id === owner)?.placement).toBe('main')
  })

  it('focuses an independent window through the conversation focus event', () => {
    const store = new ConversationWorkspaceStore(null)
    const view = store.open(chat, 'current')
    const documentId = store.documentFor(view)!.id
    store.openNative(documentId)

    const focus = vi.fn()
    window.addEventListener('omp:conversation-focus', focus)
    store.focus(view)
    expect(focus).toHaveBeenCalledTimes(1)
    window.removeEventListener('omp:conversation-focus', focus)
  })
})
