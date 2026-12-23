import { createContext } from 'react'
import type { SessionEvent } from './types'

// Only delegation cards need another session's event stream.
export const SessionEventsContext = createContext<Readonly<Record<string, SessionEvent[]>>>({})
