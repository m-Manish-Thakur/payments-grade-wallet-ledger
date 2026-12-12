import { LlmClient, RiskExplanation, RiskExplanationInput } from "./types";

export interface MockLlmOptions {
  plan?: unknown;
  explanation?: RiskExplanation;
}

const DEFAULT_PLAN = { type: 4, from: "2000-01-01", to: "2100-01-01" };
const DEFAULT_EXPLANATION: RiskExplanation = {
  explanation:
    "This transfer matched a configured risk rule. It is presented for a human decision before any money moves.",
  label: "review",
};

/** Deterministic, offline LLM used by tests and CI. */
export class MockLlmClient implements LlmClient {
  readonly name = "mock";
  private plan: unknown;
  private explanation: RiskExplanation;

  constructor(options: MockLlmOptions = {}) {
    this.plan = options.plan ?? DEFAULT_PLAN;
    this.explanation = options.explanation ?? DEFAULT_EXPLANATION;
  }

  setPlan(plan: unknown): void {
    this.plan = plan;
  }

  setExplanation(explanation: RiskExplanation): void {
    this.explanation = explanation;
  }

  async parseStatementQuestion(_question: string): Promise<unknown> {
    return this.plan;
  }

  async explainRisk(_input: RiskExplanationInput): Promise<RiskExplanation> {
    return this.explanation;
  }
}
