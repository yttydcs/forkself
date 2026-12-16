import { describe, expect, it } from 'vitest'
import {
  WORKSPACE_DRAG_MIME,
  buildAccountViewScope,
  buildPopoutSessionUrl,
  openAccountWindowChannel,
  parseAndValidateWorkspaceDrag,
  parsePopoutLaunchParams,
  serializeWorkspaceDrag,
  validateWindowSyncMessage,
} from './workspace-window-sync'

describe('workspace drag validation and cross-window protocol boundaries', () => {
  it('accepts only matching version, instanceId, accountScope and well-formed drag sources', () => {
    const valid = serializeWorkspaceDrag({
      version: 1,
      instanceId: 'inst-1',
      accountScope: 'https://workspace.example::user-1',
      source: { kind: 'rail-session', sessionId: 'sess-1' },
    })
    expect(parseAndValidateWorkspaceDrag(valid, 'inst-1', 'https://workspace.example::user-1')).toEqual({
      ok: true,
      source: { kind: 'rail-session', sessionId: 'sess-1' },
    })
    expect(parseAndValidateWorkspaceDrag(valid, 'inst-other', 'https://workspace.example::user-1').ok).toBe(false)
    expect(parseAndValidateWorkspaceDrag(valid, 'inst-1', 'https://workspace.example::user-2').ok).toBe(false)
    expect(parseAndValidateWorkspaceDrag('{"version":2}', 'inst-1', 'https://workspace.example::user-1').ok).toBe(false)
    expect(parseAndValidateWorkspaceDrag('not-json', 'inst-1', 'https://workspace.example::user-1').ok).toBe(false)
    expect(WORKSPACE_DRAG_MIME).toBe('application/x-ai-builder-workspace-drag+json')
  })

  it('builds minimal popout URLs without hashes or sensitive parameters and rejects malformed popout queries', () => {
    const url = buildPopoutSessionUrl('https://workspace.example/?old=1#invite=secret', 'session-42', 'launch-99')
    expect(url).toBe('https://workspace.example/?popout=session&session=session-42&launch=launch-99')
    expect(parsePopoutLaunchParams('?popout=session&session=session-42&launch=launch-99')).toEqual({
      mode: 'session',
      sessionId: 'session-42',
      launchId: 'launch-99',
    })
    expect(parsePopoutLaunchParams('')).toEqual({ mode: 'none' })
    expect(parsePopoutLaunchParams('?popout=session')).toEqual({ mode: 'invalid' })
    expect(parsePopoutLaunchParams('?popout=other&session=session-42')).toEqual({ mode: 'invalid' })
    expect(parsePopoutLaunchParams('?popout=session&session=bad%20space')).toEqual({ mode: 'invalid' })
  })

  it('scopes cross-window channels to origin + userId, excludes legacy credentials, and rejects foreign/self sync messages', () => {
    expect(buildAccountViewScope('https://workspace.example', 'user-1', false)).toBe('https://workspace.example::user-1')
    expect(buildAccountViewScope('https://workspace.example', 'user-1', true)).toBeNull()
    expect(buildAccountViewScope('https://workspace.example', undefined, false)).toBeNull()

    const validReady = {
      version: 1,
      type: 'child-ready',
      origin: 'https://workspace.example',
      accountId: 'user-1',
      senderWindowId: 'win-child',
      launchId: 'launch-1',
      sessionId: 'sess-1',
      hasDirtyDraft: false,
    }
    expect(validateWindowSyncMessage(validReady, 'https://workspace.example', 'user-1', 'win-main')).toEqual(validReady)
    // Self messages and foreign account/origin messages are ignored
    expect(validateWindowSyncMessage(validReady, 'https://workspace.example', 'user-1', 'win-child')).toBeNull()
    expect(validateWindowSyncMessage(validReady, 'https://workspace.example', 'user-2', 'win-main')).toBeNull()
    expect(validateWindowSyncMessage(validReady, 'https://other.example', 'user-1', 'win-main')).toBeNull()

    // Degrades cleanly when BroadcastChannel is unavailable
    const originalBC = globalThis.BroadcastChannel
    try {
      // @ts-expect-error testing missing BroadcastChannel
      delete globalThis.BroadcastChannel
      const handle = openAccountWindowChannel('https://workspace.example', 'user-1', 'win-1', () => {})
      expect(handle.available).toBe(false)
      expect(handle.send(validReady as never)).toBe(false)
      handle.close()
    } finally {
      if (originalBC) globalThis.BroadcastChannel = originalBC
    }
  })
})
