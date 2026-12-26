const env = process.env;

export const config = {
  port: Number(env.PORT ?? 3000),
  dbPath: env.DB_PATH ?? "twiggy.db",
  databaseUrl: env.DATABASE_URL ?? "",
  publicUrl: env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || "",
  /** Set behind a reverse proxy so rate limits use the real client address. */
  trustProxy: env.TRUST_PROXY === "true",
  enforceOpenHours: env.ENFORCE_OPEN_HOURS === "true",
  simStepMs: Number(env.SIM_STEP_SECONDS ?? 20) * 1000,
  evalTokenEnabled: env.EVAL_TOKEN_ENABLED !== "false",
  confirmationTtlMs: 5 * 60_000,
  /** Orders above this total need a second explicit confirmation. */
  highValueInr: 2000,
  llm: {
    baseUrl: (env.LLM_BASE_URL ?? "").replace(/\/$/, ""),
    apiKey: env.LLM_API_KEY ?? "",
    model: env.LLM_MODEL ?? "",
    /** Longest total wait for a rate-limited free tier before falling back to the rule planner. */
    maxWaitMs: Number(env.LLM_MAX_WAIT_SECONDS ?? 8) * 1000,
    priceIn: Number(env.LLM_PRICE_IN ?? 0),
    priceOut: Number(env.LLM_PRICE_OUT ?? 0),
  },
};

export const llmConfigured = () => Boolean(config.llm.baseUrl && config.llm.apiKey && config.llm.model);
