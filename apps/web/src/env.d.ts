// Declared so they can be read with dot access, which Next.js needs to inline NEXT_PUBLIC_ values.
declare namespace NodeJS {
  interface ProcessEnv {
    /** Local gateway that `next dev` forwards /v1 to. */
    readonly BLOOMONN_DEV_GATEWAY?: string;
    /** Browser tests. */
    readonly CI?: string;
    readonly CAPTURE_TYPEFACES?: string;
    readonly E2E_BASE_URL?: string;
    readonly E2E_CONSOLE_URL?: string;
    readonly MAILPIT_URL?: string;
    readonly PLAYWRIGHT_CHROMIUM_PATH?: string;
  }
}
