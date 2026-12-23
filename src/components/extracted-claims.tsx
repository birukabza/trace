import type { Run } from "@/lib/types";
import { MathText, readableExcerpt } from "./math-text";

export function ExtractedClaims({ run }: { run: Pick<Run, "claims" | "plan" | "mode"> }) {
  if (!run.claims.length) return null;
  return <section className="extracted-claims" aria-label="Claims and evidence">
    <h2>{run.mode === "example" ? "Example claim" : `${run.claims.length} ${run.claims.length === 1 ? "claim" : "claims"} extracted`}</h2>
    {run.claims.map(claim => <article className="source-claim" key={claim.id}>
      <span>{claim.id === run.plan?.claimId ? "Selected for this experiment" : claim.feasible ? "Testable" : "Outside this run’s scope"}</span>
      <p><MathText text={claim.text} /></p>
      <details>
        <summary>{claim.evidenceQuote ? "Source and reasoning" : "Reasoning"}</summary>
        {claim.evidenceQuote && <blockquote><MathText text={readableExcerpt(claim.evidenceQuote)} /><cite>{claim.sourceLocation}</cite></blockquote>}
        <p><MathText text={claim.reason} /></p>
      </details>
    </article>)}
  </section>;
}
