export function BrandMark({
  size = 30,
  variant = 'badge',
  className = '',
}: {
  size?: number
  variant?: 'badge' | 'bare'
  className?: string
}) {
  const glyphSize = variant === 'badge' ? Math.round(size * 0.68) : size
  const svg = (
    <svg
      width={glyphSize}
      height={glyphSize}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M6.5 8.2H12.1L19.1 16L12.1 23.8H6.5L13.5 16L6.5 8.2Z"
        fill="currentColor"
      />
      <rect x="19" y="18.6" width="6.6" height="5.2" rx="1.4" fill="currentColor" />
      <rect x="20.6" y="8.2" width="5" height="5" rx="2.5" fill="currentColor" fillOpacity="0.48" />
    </svg>
  )

  if (variant === 'bare') {
    return (
      <span
        className={`brand-mark brand-mark-bare${className ? ` ${className}` : ''}`}
        style={{ width: size, height: size }}
        aria-hidden="true"
      >
        {svg}
      </span>
    )
  }

  return (
    <span
      className={`brand-mark brand-mark-badge${className ? ` ${className}` : ''}`}
      style={{ width: size, height: size, borderRadius: Math.max(6, Math.round(size * 0.27)) }}
      aria-hidden="true"
    >
      {svg}
    </span>
  )
}
