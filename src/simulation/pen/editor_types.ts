// The editor's own files, which the packer finds by path (`pack.ts`).
declare module 'tldraw-editor/*' {
  export const createTLStore: unknown
  export const defaultUserStore: unknown
  export const TAB_ID: string
  export const defaultUserPreferences: unknown
  export const getUserPreferences: unknown
  export const resolveThemes: unknown
  export const tlenv: unknown
}
