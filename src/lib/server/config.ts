import { RESEARCH_LIMITS } from "../capabilities";
export const MODEL = process.env.RIVER_MODEL?.trim() || "deepseek-ai/DeepSeek-V4.1-Flash-1214";
export const SANDBOX_ID = process.env.CREATEOS_SANDBOX_ID || "sb-01m55qb3gva6rqykqgn42t091q";
export const SANDBOX_URL = "https://api-eu.sb.createos.sh";

export function riverKey(): string | undefined {
  return process.env.RIVER_API_KEY?.trim() || undefined;
}

export function createosKey(): string | undefined {
  return process.env.CREATEOS_SANDBOX_API_KEY || process.env.CREATEOS_PROJECT_API_KEY;
}

export function createosCredentialSource(): "stripe_projects" | "custom" {
  return process.env.CREATEOS_SANDBOX_API_KEY ? "custom" : "stripe_projects";
}

// Last known River billing state. Set when River reports exhausted credit and
// cleared by the next successful call, so a top-up recovers without a restart.
const riverState = globalThis as typeof globalThis & { traceRiverOutOfCredit?: boolean };
export function setRiverOutOfCredit(value: boolean) { riverState.traceRiverOutOfCredit = value; }
export function riverOutOfCredit() { return riverState.traceRiverOutOfCredit === true; }

export function configuration() {
  return { riverOutOfCredit: riverOutOfCredit(), riverConfigured: Boolean(riverKey()), sandboxConfigured: Boolean(createosKey()), model: MODEL, authentication: "supabase-email-password", executionLimitSeconds: RESEARCH_LIMITS.executionSeconds };
}
