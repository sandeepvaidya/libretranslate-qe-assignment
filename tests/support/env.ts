function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set. Run "pnpm lt:keys" to create API keys and write .env.`);
  }
  return value;
}

export const env = {
  get apiKey() {
    return required("LT_API_KEY");
  },
  get rateLimitedApiKey() {
    return required("LT_RATE_LIMITED_API_KEY");
  },
  get rateLimitedKeyLimit() {
    return Number(required("LT_RATE_LIMITED_KEY_LIMIT"));
  },
  batchLimit: Number(process.env.LT_BATCH_LIMIT ?? 5),
  startupTimeoutMs: Number(process.env.LT_STARTUP_TIMEOUT_MS ?? 900_000),
};
