import { createContext, type ReactNode } from 'react'
import type { HtmlElementReader } from './html-elements'

export type PreviewSurface = {
  element: HTMLElement
  readElements?: HtmlElementReader
}

export const PreviewCaptureContext = createContext<{
  registerCapture: (surface: PreviewSurface | null) => void
  button: ReactNode
  reading: boolean
} | null>(null)
