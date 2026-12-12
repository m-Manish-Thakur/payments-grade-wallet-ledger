// Must run before any application module imports (which parse env).
process.env.NODE_ENV = "test";
process.env.LOG_LEVEL = "silent";
process.env.LLM_PROVIDER = "mock";
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://wallet:wallet@localhost:5432/wallet_test";
