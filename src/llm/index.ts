import { env } from "../config/env";
import { MockLlmClient } from "./mock";
import { OpenAiLlmClient } from "./openai";
import { LlmClient } from "./types";

function buildClient(): LlmClient {
  if (env.LLM_PROVIDER === "openai" && env.OPENAI_API_KEY) {
    return new OpenAiLlmClient({
      apiKey: env.OPENAI_API_KEY,
      baseUrl: env.OPENAI_BASE_URL,
      model: env.OPENAI_MODEL,
    });
  }
  return new MockLlmClient();
}

let client: LlmClient = buildClient();

export function getLlm(): LlmClient {
  return client;
}

/** Test seam: swap in a mock without touching the rest of the app. */
export function setLlm(next: LlmClient): void {
  client = next;
}

export type { LlmClient, RiskExplanation, RiskExplanationInput, RiskLabel } from "./types";
export { MockLlmClient } from "./mock";
