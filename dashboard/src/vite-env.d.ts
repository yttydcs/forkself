/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_CONTROLLER_URL?: string
  readonly VITE_APP_VERSION?: string
  readonly VITE_APP_CHANNEL?: string
  readonly VITE_APP_COMMIT?: string
}
interface ImportMeta { readonly env: ImportMetaEnv }
