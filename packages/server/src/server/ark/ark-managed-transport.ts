// Legacy environment names are scrubbed when launching native CLIs.
export const ARK_PROJECT_ENV = {
  port: "PASEO_ARK_PROJECT_PORT",
  lease: "PASEO_ARK_PROJECT_LEASE",
  token: "PASEO_ARK_PROJECT_TOKEN",
} as const;
