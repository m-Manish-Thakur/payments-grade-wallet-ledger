export type RiskLabel = "likely_ok" | "review" | "likely_fraud";

export interface RiskExplanationInput {
  ruleCode: string;
  ruleDescription: string;
  transferType: string;
  amount: string;
  note: string | null;
  recentTransfers: Array<{
    id: string;
    type: string;
    amount: string;
    direction: string | null;
    createdAt: string;
    note: string | null;
  }>;
}

export interface RiskExplanation {
  explanation: string;
  label: RiskLabel;
}

/**
 * One small interface for the LLM. The rules always make the decision; the
 * LLM only explains flags and turns a question into a structured plan.
 */
export interface LlmClient {
  readonly name: string;
  /** Must return a parsed JSON object; the caller validates it. */
  parseStatementQuestion(question: string): Promise<unknown>;
  explainRisk(input: RiskExplanationInput): Promise<RiskExplanation>;
}
