import type { Session } from './types'
import './case-person.css'

export function sessionName(session: Session, residents: ReadonlyMap<string, string>) {
  return (session.residentAgentId && residents.get(session.residentAgentId)) || session.title || session.harnessId
}

export function CaseAvatar({ name }: { name: string }) {
  const first = name.trim().codePointAt(0)
  const color = (first ?? 0) % 5
  return <span className={'cb-avatar cb-tone-' + color} aria-hidden="true">{first ? String.fromCodePoint(first) : ''}</span>
}

export function CasePerson({ name }: { name: string }) {
  return <span className="cs-person" title={name}>
    <CaseAvatar name={name} />
    <span>{name}</span>
  </span>
}
