"use client";

import { useRef, useState } from "react";
import { ArrowLeft, ArrowUpRight, Download } from "lucide-react";
import type { Run } from "@/lib/types";
import { attentionFinding, attentionPairs, finite, label, measurements, numberText, percent, type Measure } from "@/lib/report-display";
import { parseProject } from "@/lib/project";
import { parseMeasurements } from "@/lib/measurements";
import { AgentWorkbench } from "./agent-workbench";
import { ExtractedClaims } from "./extracted-claims";
import { Formula, MathText } from "./math-text";
import { ComparisonTable, Figures, MeasurementView, NumberValue } from "./measurement-view";

const scopes = { component_check: "Component check", reduced_experiment: "Reduced experiment", reproduction: "Reproduction attempt" };
function duration(ms: number) {
  if (ms < 1000) return ms + " ms";
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? seconds + " s" : Math.floor(seconds / 60) + " min " + seconds % 60 + " s";
}

function AttentionChart({ pairs }: { pairs: ReturnType<typeof attentionPairs> }) {
  const [selected, setSelected] = useState<number>();
  const point = pairs.find(p => p.size === selected) ?? pairs[pairs.length-1];
  return <figure className="rv-chart">
    <figcaption>Average attention on the strongest match</figcaption>
    <p>A higher percentage means one choice gets more of the attention.</p>
    <div className="rv-key"><span>Without scaling</span><span>With scaling</span></div>
    <div className="rv-bar-scroll"><div className="rv-bars" style={{ minWidth: pairs.length * 32 + 40 }}>
      <div className="rv-axis">{[100,75,50,25,0].map(n => <span key={n}>{n}%</span>)}</div>
      <div className="rv-plot">
        {[100,75,50,25,0].map(n => <i key={n} style={{ bottom: n + "%" }} />)}
        {pairs.map(pair => <button key={pair.size} aria-pressed={point.size === pair.size}
          aria-label={pair.size + " dimensions, " + percent(pair.raw) + " without scaling, " + percent(pair.scaled) + " with scaling"}
          onClick={() => setSelected(pair.size)} onFocus={() => setSelected(pair.size)} onMouseEnter={() => setSelected(pair.size)}>
          <span style={{ height: pair.raw * 100 + "%" }} /><span style={{ height: pair.scaled * 100 + "%" }} />
          <b>{numberText(pair.size)}</b>
        </button>)}
      </div>
    </div></div>
    <div className="rv-axis-title">Vector size (dimensions)</div>
    <div className="rv-readout" aria-live="polite"><strong>{point.size} dimensions</strong>
      <span>{percent(point.raw)} without scaling</span><span>{percent(point.scaled)} with scaling</span>
    </div>
  </figure>;
}

function Overview({ run, items, showData, showMethod }: { run: Run; items: Measure[]; showData: () => void; showMethod: () => void }) {
  const result = run.result!;
  const comparisons = result.comparisons ?? [];
  const matched = comparisons.filter(c => c.outcome === "matched").length;
  const pairs = attentionPairs(items);
  const size = pairs.at(-1)?.size ?? items.find(m => m.key === "d_max")?.value;
  const finding = attentionFinding(items, pairs);
  const gradient = items.find(m => m.key === "analytic_gradient_max_abs_error")?.value;
  const numbers = items.filter(m => finite(m.value) && !/elapsed|runtime|seed|duration/i.test(m.key));
  const first = numbers[0];
  const detail = comparisons.length ? "Each match falls within the allowed tolerance for that measurement."
    : run.mode === "example" ? result.summary : finding?.detail;
  const heading = comparisons.length ? matched + " of " + comparisons.length + (comparisons.length === 1 ? " measurement" : " measurements") + " matched the paper."
    : finding?.title || (run.mode === "example" ? "What the pilot found" : first
      ? label(first.key) + " was " + numberText(first.value as number) + "." : "The experiment recorded " + items.length + (items.length === 1 ? " measurement." : " measurements."));
  return <section className="rv-section">
    <h2 className="rv-answer"><MathText text={heading} /></h2>
    {detail && <p className="rv-lead"><MathText text={detail} /></p>}
    {comparisons.length > 0 && <ComparisonTable result={result} />}
    {pairs.length > 0 && <AttentionChart pairs={pairs} />}
    {finding && <div className="rv-equation">
      <Formula tex={String.raw`\frac{q\cdot k}{\sqrt{d_k}}`} />
      <p><strong>What scaling does</strong>Each match score is divided by the square root of the number of dimensions.{finite(size) && size > 0 && <> At {numberText(size)} dimensions, that means dividing by {numberText(Math.sqrt(size))}.</>}</p>
    </div>}
    {!comparisons.length && !pairs.length && numbers.length > 0 && <Figures items={numbers.slice(0,4)} />}
    <div className="rv-scope">
      <h3>How far this result goes</h3>
      {!comparisons.length && <p>No published benchmark was verified in this run.</p>}
      {finding && /synthetic|random (?:gaussian )?vectors/i.test(run.plan?.dataset ?? "")
        ? <p>This test used synthetic vectors. It cannot tell us whether a full model translates better.</p>
        : result.limitations[0] && <p><MathText text={result.limitations[0]} /></p>}
      {finite(gradient) && gradient > 0 && <p><strong>Gradient check.</strong> The largest difference between the calculated and numerical gradients was <NumberValue value={gradient} />. Review this discrepancy before relying on the gradient results.</p>}
    </div>
    <div className="rv-next">
      <button className="rv-link" onClick={showData}>See all measurements <ArrowUpRight size={15} /></button>
      {!!run.claims.length && <button className="rv-link" onClick={showMethod}>View {run.claims.length} {run.claims.length === 1 ? "claim" : "claims"} and sources <ArrowUpRight size={15} /></button>}
    </div>
  </section>;
}

function Method({ run }: { run: Run }) {
  const plan = run.plan;
  const limits = run.result?.limitations ?? plan?.limitations ?? [];
  const steps = plan?.method.split(/\s+(?=\(\d+\)\s)/).filter(Boolean) ?? [];
  return <section className="rv-section rv-reading">
    <ExtractedClaims run={run} />
    {plan && <>
      <h2>Hypothesis</h2><p><MathText text={plan.hypothesis} /></p>
      <h2>How the experiment was designed</h2>
      {steps.map((step,i) => <p key={i}><MathText text={step} /></p>)}
      <h2>Data</h2><p><MathText text={plan.dataset} /></p>
      {run.datasets?.selected.filter(file => file.link).map(file => <p key={file.url}>
        <a href={file.pageUrl} target="_blank" rel="noreferrer">{file.title}</a> · {file.source}
        {file.bytes ? " · " + numberText(file.bytes) + " bytes" : ""}
      </p>)}
      {run.datasets?.unavailable.map(item => <p key={item.dataset}>Unavailable · {item.dataset} · {item.reason}</p>)}
    </>}
    {limits.length > 0 && <><h2>Limitations</h2><ul>{limits.map((value,i) => <li key={i}><MathText text={value} /></li>)}</ul></>}
  </section>;
}

function Execution({ run }: { run: Run }) {
  const code = run.attempts.at(-1)?.code ?? run.plan?.pythonCode;
  const files = code ? parseProject(code).length : 0;
  const time = run.attempts.reduce((sum, attempt) => sum + attempt.durationMs, 0);
  return <section className="rv-section">
    <h2>Code and output</h2>
    <p className="rv-muted">{run.attempts.length} {run.attempts.length === 1 ? "attempt" : "attempts"} · {files} {files === 1 ? "file" : "files"} · {duration(time)} in the sandbox</p>
    {code && <AgentWorkbench key={run.id} run={run} />}
    {run.repairs?.map(repair => <p key={repair.at}><strong>After attempt {repair.afterAttempt}</strong> {repair.summary}</p>)}
    {run.events.length > 0 && <details className="rv-group"><summary>Activity log</summary>
      <ol className="rv-log">{run.events.map(event => <li key={event.id}><time>{new Date(event.at).toLocaleTimeString()}</time><span>{event.message}</span></li>)}</ol>
    </details>}
  </section>;
}

export function ResultView({ run, onBack, onRetry, busy }: { run: Run; onBack: () => void; onRetry: () => void; busy: boolean }) {
  const [section, setSection] = useState("Summary");
  const nav = useRef<HTMLElement>(null);
  function jumpTo(name: string) {
    setSection(name);
    const control = nav.current?.querySelector<HTMLButtonElement>('[data-section="' + name + '"]');
    control?.focus({ preventScroll: true });
    nav.current?.scrollIntoView({ block: "start" });
  }
  const latest = run.attempts.at(-1);
  const invalid = run.mode === "live" && run.status === "completed" && latest?.exitCode === 0 && !parseMeasurements(latest.stdout);
  const failed = ["failed","blocked"].includes(run.status);
  const complete = Boolean(run.result) && !invalid && !failed;
  const question = run.plan?.summary || run.plan?.title;
  const items = measurements(run);
  const tabs = ["Summary", ...(complete ? ["Measurements"] : []), ...(run.plan || run.claims.length ? ["Method"] : []), "Code"];
  const time = new Date(run.updatedAt).getTime() - new Date(run.createdAt).getTime();
  const error = invalid ? "The program finished without usable measurements. Retry to repair its output."
    : /createos.*(invalid api key|401)/i.test(run.error ?? "") ? "CreateOS rejected the sandbox key. Ask the site owner to update it before retrying."
    : run.error || "This experiment stopped before a result was available.";
  return <article className="rv">
    <div className="rv-tools">
      <button className="rv-link" onClick={onBack}><ArrowLeft size={16} /> New research</button>
      <a className="rv-link" href={run.sourceUrl} target="_blank" rel="noreferrer">Read paper <ArrowUpRight size={15} /></a>
      <a className="rv-download" href={"/api/runs/"+encodeURIComponent(run.id)+"/report"} download><Download size={15} /> Download report</a>
    </div>
    <header>
      <h1>{run.paper?.title || run.title}</h1>
      <div className="rv-meta"><span>{run.mode === "example" ? "Recorded example" : complete ? "Experiment complete" : run.status === "blocked" ? "Experiment blocked" : "Experiment stopped"}</span>
        {run.plan && <span>{scopes[run.plan.scope]}</span>}
        {time >= 0 && <span>{duration(time)} total</span>}
      </div>
      {question && <p className="rv-question"><MathText text={question} /></p>}
    </header>
    <nav ref={nav} aria-label="Report sections">{tabs.map(name => <button key={name} data-section={name} aria-current={section===name ? "page" : undefined} onClick={() => setSection(name)}>{name}</button>)}</nav>
    {section === "Summary" && (complete ? <Overview run={run} items={items} showData={() => jumpTo("Measurements")} showMethod={() => jumpTo("Method")} /> :
      <section className="rv-section"><h2>What happened</h2><p>{error}</p>
        {run.mode === "live" && <button className="rv-download" onClick={onRetry} disabled={busy}>{invalid ? "Repair output" : "Try again"}</button>}
        <ExtractedClaims run={run} />
      </section>)}
    {section === "Measurements" && complete && <MeasurementView items={items} result={run.result!} />}
    {section === "Method" && <Method run={run} />}
    {section === "Code" && <Execution run={run} />}
  </article>;
}
