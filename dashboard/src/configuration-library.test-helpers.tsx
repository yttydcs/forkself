import type { ConfigurationKind } from './resource-contract'

// Parent state tests use the editor's public contract; editor behavior has its own real CodeMirror tests.
export function ConfigurationEditorFixture({ value, onChange, disabled, id, onSave, 'aria-label': label = '配置内容', 'aria-labelledby': labelledBy }: { kind: ConfigurationKind; value: string; onChange: (value: string) => void; disabled?: boolean; id?: string; onSave?: () => void; 'aria-label'?: string; 'aria-labelledby'?: string }) {
  return <div id={id} role="textbox" aria-label={label} aria-labelledby={labelledBy} aria-readonly={disabled} aria-multiline="true" contentEditable={!disabled} suppressContentEditableWarning onInput={event => { if (!disabled) onChange(event.currentTarget.textContent ?? '') }} onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); if (!disabled) onSave?.() } }}>{value}</div>
}
