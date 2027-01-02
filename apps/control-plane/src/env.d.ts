declare namespace NodeJS {
  interface ProcessEnv {
    /** Local gateway that `next dev` forwards /v1 to. */
    readonly BLOOMONN_DEV_GATEWAY?: string;
  }
}
