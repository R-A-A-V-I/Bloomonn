// Declared so it can be read with dot access, which Next.js needs to inline NEXT_PUBLIC_ values.
declare namespace NodeJS {
  interface ProcessEnv {
    /** Gateway origin for the desktop app; empty means same origin. */
    readonly NEXT_PUBLIC_API_ORIGIN?: string;
  }
}
