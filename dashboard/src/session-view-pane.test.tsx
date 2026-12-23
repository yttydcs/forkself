import { fireEvent, render, screen } from '@testing-library/react'
import { useContext } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { Conversation } from './conversation'
import { SessionEventsContext } from './session-events-context'
import { SessionViewPane } from './shell/SessionViewPane'
import type { SessionViewPaneProps } from './shell/SessionViewPane'

const renders = vi.hoisted(() => vi.fn())

vi.mock('./app-shell-helpers', () => ({
  SessionCatalogLoader: () => null,
  SessionLivePane: ({ children }: { children: (state: object) => ReactNode }) => children({}),
}))

function ChildActivity() {
  const events = useContext(SessionEventsContext)
  return <span>child events {events.child?.length ?? 0}</span>
}

vi.mock('./conversation', () => ({
  Conversation: (props: ComponentProps<typeof Conversation>) => {
    renders(props.session.id)
    return <>
      {props.leadingAction}{props.workspaceActions}
      <span>draft {props.draft}</span>
      <span>last event {props.events.at(-1)?.text}</span>
      <span>model {props.selectedModelId}</span>
      <button onClick={props.onReopen}>reopen</button>
      {props.session.id === 'parent' && <ChildActivity />}
    </>
  },
}))

function fixture() {
  return {
    api: {}, session: { id: 'parent', harnessId: 'codex', cwd: '/work', machineId: 'device', modelId: 'original' },
    machines: [], projects: [], allSessions: [], cloudSkills: [], workspacesById: {}, catalogCache: {},
    sessionDrafts: {}, sessionAttachments: {}, sessionModels: {},
    sessionNativeChoices: {}, sharedOpenState: {}, startingSessions: {}, sessionStartErrors: {}, answered: {},
    optimisticShared: {}, busyBySession: {}, sessionErrors: {}, eventsBySession: {}, eventHistoryReady: {}, eventErrors: {},
    buildReferenceOptions: () => [], canControlSession: () => true, reopenConversation: vi.fn(),
  } as unknown as SessionViewPaneProps
}

describe('split conversation panes', () => {
  it('defers hidden text updates until the tab is shown, without hiding a permission or history correction', () => {
    const base = fixture()
    const props = { ...base, session: { ...base.session, status: 'running' as const }, eventHistoryReady: { parent: true } }
    const initial = { sessionId: 'parent', eventId: 'e1', sequence: 1, type: 'user_message', text: 'start', createdAt: '' }
    const first = { ...initial, eventId: 'e2', sequence: 2, type: 'assistant_delta', text: 'first' }
    const second = { ...first, eventId: 'e3', sequence: 3, text: 'second' }
    const all = [initial, first, second]
    const pane = (parent: typeof all, hidden = true) => <SessionViewPane {...props} eventsBySession={{ parent }} hidden={hidden} />
    const { rerender } = render(pane([initial], false))
    renders.mockClear()
    rerender(pane([initial, first]))
    rerender(pane(all))
    expect(renders).not.toHaveBeenCalled()
    expect(screen.getByText('last event start')).toBeTruthy()
    rerender(pane(all, false))
    expect(screen.getByText('last event second')).toBeTruthy()
    rerender(pane([initial, first, { ...second, text: 'corrected' }]))
    expect(screen.getByText('last event corrected')).toBeTruthy()
    rerender(pane([...all, { ...initial, eventId: 'e4', sequence: 4, type: 'permission_request', text: 'authorize' }]))
    expect(screen.getByText('last event authorize')).toBeTruthy()
    rerender(pane([]))
    expect(screen.queryByText('last event authorize')).toBeNull()
  })

  it('keeps unrelated transcripts stable while child events, drafts and layout controls update', () => {
    const props = fixture()
    const child = { ...props.session, id: 'child' }
    const event = { sessionId: 'child', eventId: 'e1', sequence: 1, type: 'assistant_delta', text: 'Hi', createdAt: '' } as const
    const click = vi.fn()
    function split(current: SessionViewPaneProps, name: string) {
      return <>
        <SessionViewPane {...current} actions={<button onClick={() => click(name)}>{name}</button>} dragHandle={<span>drag {name}</span>} />
        <SessionViewPane {...current} session={child} />
      </>
    }
    const { rerender } = render(split(props, 'first'))
    renders.mockClear()
    const next = { ...props, sessionDrafts: { child: 'typing' } }
    rerender(split(next, 'new'))
    expect(renders.mock.calls).toEqual([['child']])
    expect(screen.getByText('draft typing')).toBeTruthy()
    expect(screen.getByText('drag new')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'new' }))
    expect(click).toHaveBeenCalledWith('new')

    renders.mockClear()
    rerender(split({ ...next, eventsBySession: { child: [event] } }, 'last'))
    expect(renders.mock.calls).toEqual([['child']])
    expect(screen.getByText('child events 1')).toBeTruthy()
  })

  it('keeps model choice and reopening tied to this session and its latest error', () => {
    const props = fixture()
    const session = { ...props.session, configState: 'confirmed' as const }
    const pane = { ...props, session, sessionModels: { parent: { id: 'selected', revision: 'confirmed:original:{}:0' } } }
    const { rerender } = render(<SessionViewPane {...pane} />)
    const error = { sessionId: session.id, eventId: 'err', sequence: 1, type: 'error', text: 'test', createdAt: '' } as const
    rerender(<SessionViewPane {...pane} eventsBySession={{ other: [{ ...error, sessionId: 'other' }] }} />)
    expect(screen.getByText('model selected')).toBeTruthy()
    fireEvent.click(screen.getByText('reopen'))
    expect(props.reopenConversation).toHaveBeenLastCalledWith(session, 'selected')
    const eventsBySession = { parent: [error] }
    rerender(<SessionViewPane {...pane} eventsBySession={eventsBySession} />)
    expect(screen.getByText('model original')).toBeTruthy()
    fireEvent.click(screen.getByText('reopen'))
    expect(props.reopenConversation).toHaveBeenLastCalledWith(session, 'original')
    rerender(<SessionViewPane {...pane} eventsBySession={eventsBySession}
      sessionModels={{ parent: { id: 'selected', revision: 'confirmed:original:{}:1' } }} />)
    expect(screen.getByText('model selected')).toBeTruthy()
  })
})
