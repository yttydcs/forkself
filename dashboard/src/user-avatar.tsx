import { useEffect, useState } from 'react'
import { UserRound } from 'lucide-react'
import type { User } from './types'

const SAFE_AVATAR_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/

export function isSafeAvatarUrl(value?: string): value is string {
  return Boolean(value && SAFE_AVATAR_RE.test(value))
}

export function UserAvatar({
  user,
  size = 24,
  iconSize,
  strokeWidth = 1.6,
  shape = 'circle',
  className = '',
}: {
  user?: Pick<User, 'name' | 'avatar'>
  size?: number
  iconSize?: number
  strokeWidth?: number
  shape?: 'circle' | 'rounded'
  className?: string
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const avatar = isSafeAvatarUrl(user?.avatar) ? user.avatar : undefined
  const showImage = Boolean(avatar && failedSrc !== avatar)

  useEffect(() => {
    if (failedSrc && failedSrc !== avatar) setFailedSrc(null)
  }, [avatar, failedSrc])

  if (!showImage) {
    return <UserRound size={iconSize ?? size} strokeWidth={strokeWidth} aria-hidden="true" />
  }

  return (
    <span
      className={`user-avatar user-avatar-${shape}${className ? ` ${className}` : ''}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <img
        src={avatar}
        alt=""
        draggable={false}
        onError={() => setFailedSrc(avatar ?? null)}
      />
    </span>
  )
}
