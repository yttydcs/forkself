import type { ComponentProps } from 'react'
import { cva } from 'class-variance-authority'
import type { VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

const badgeVariants = cva(
  'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] font-medium leading-4 transition-colors',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary text-primary-foreground',
        secondary: 'border-border bg-surface-subtle text-muted-foreground',
        outline: 'border-border bg-surface text-foreground',
        pill: 'rounded-full border-transparent bg-accent text-foreground px-2',
        success: 'rounded-full border-transparent bg-success/12 text-success px-2',
        warning: 'rounded-full border-transparent bg-warning/15 text-warning px-2',
        destructive: 'rounded-full border-transparent bg-destructive/12 text-destructive px-2',
      },
    },
    defaultVariants: {
      variant: 'secondary',
    },
  },
)

export function Badge({
  className,
  variant,
  ...props
}: ComponentProps<'span'> & VariantProps<typeof badgeVariants>) {
  return (
    <span
      data-slot="badge"
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  )
}
