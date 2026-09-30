/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base URL of the local LENS API. Defaults to http://127.0.0.1:4010. */
  readonly VITE_LENS_API_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
