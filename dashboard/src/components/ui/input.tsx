import type { ComponentProps } from 'react'
import { Search, X } from 'lucide-react'
import { cn } from '@/lib/utils'

export function Input({ className, type, ...props }: ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        'flex h-8 w-full min-w-0 rounded-md border border-border bg-surface px-2.5 py-1 text-[13px] text-foreground shadow-xs transition-[border-color,box-shadow] duration-150 outline-none placeholder:text-muted-foreground/70 hover:border-border-strong focus-visible:border-border-strong focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...props}
    />
  )
}

export function SearchInput({
  value,
  onChange,
  onClear,
  placeholder = '搜索…',
  ariaLabel,
  className,
  clearLabel = '清空搜索',
  size = 'sm',
}: {
  value: string
  onChange: (next: string) => void
  onClear?: () => void
  placeholder?: string
  ariaLabel: string
  className?: string
  clearLabel?: string
  size?: 'sm' | 'default'
}) {
  return (
    <label
      data-slot="search-input"
      className={cn(
        'group inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-surface text-muted-foreground shadow-xs transition-[border-color,box-shadow] duration-150 hover:border-border-strong focus-within:border-border-strong focus-within:ring-2 focus-within:ring-ring/35',
        size === 'sm' ? 'h-7 px-2 text-xs' : 'h-8 px-2.5 text-[13px]',
        className,
      )}
    >
      <Search className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
      <input
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="min-w-0 flex-1 border-0 bg-transparent text-foreground outline-none placeholder:text-muted-foreground/70"
      />
      {value ? (
        <button
          type="button"
          aria-label={clearLabel}
          onClick={() => {
            if (onClear) onClear()
            else onChange('')
          }}
          className="inline-flex size-4 shrink-0 items-center justify-center rounded border-0 bg-transparent text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          <X className="size-3" aria-hidden="true" />
        </button>
      ) : null}
    </label>
  )
}
