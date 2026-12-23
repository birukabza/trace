import type { Run } from "@/lib/types";
import { finite, label, numberText, record, type Measure } from "@/lib/report-display";
import { MathText } from "./math-text";

export function NumberValue({ value, name = "" }: { value: number; name?: string }) {
  if (!finite(value)) return <>—</>;
  const magnitude = Math.abs(value);
  const probability = /(?:^|_)(?:prob|probability|accuracy|argmax_rate|success_rate|error_rate|win_rate)$/i.test(name);
  if (probability && value >= 0 && value <= 1) {
    const digits = value > 0 && value < .001 || value < 1 && value > .999 ? 5 : 1;
    return <span title={String(value)}>{value.toLocaleString("en-US", { style: "percent", maximumFractionDigits: digits })}</span>;
  }
  if (magnitude > 0 && (magnitude < 0.0001 || magnitude >= 1e8)) {
    const [base, exponent] = value.toExponential(4).split("e");
    return <span title={String(value)}>{Number(base)} × 10<sup>{Number(exponent).toString().replace("-", "−")}</sup></span>;
  }
  return <span title={String(value)}>{numberText(value)}</span>;
}

function Cell({ value, name, depth = 0 }: { value: unknown; name: string; depth?: number }) {
  if (value == null) return <>—</>;
  if (typeof value === "number") return <NumberValue value={value} name={name} />;
  if (typeof value === "boolean") return <>{value ? "Yes" : "No"}</>;
  if (typeof value === "string") {
    if (/^\s*[\[{]/.test(value)) return <>See captured output</>;
    return <MathText text={value} />;
  }
  if (depth >= 4) return <>See captured output</>;
  const entries = Object.entries(value);
  if (!entries.length) return <>—</>;
  if (Array.isArray(value) && value.length <= 6 && value.every(finite))
    return <>{value.map(numberText).join(", ")}</>;
  return <details className="rv-nested"><summary>{entries.length} values</summary>
    {entries.slice(0, 50).map(([k,v]) => <div key={k}>{label(k)} · <Cell value={v} name={k} depth={depth+1} /></div>)}
    {entries.length > 50 && <p>First 50 shown. See the full output under Code.</p>}
  </details>;
}

function rowsFor(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.map((v,i) => record(v) ? v : { index: i + 1, value: v });
  if (!record(value)) return [];
  const entries = Object.entries(value);
  if (entries.every(([key]) => key.trim() && finite(Number(key)))) entries.sort(([a],[b]) => Number(a)-Number(b));
  return entries.map(([k,v]) => record(v) ? { setting: k, ...v } : { measurement: label(k), value: v });
}

function Table({ metric }: { metric: Measure }) {
  const rows = rowsFor(metric.value);
  if (!rows.length) return <p>No measurements recorded.</p>;
  const columns = [...new Set(rows.flatMap(row => Object.keys(row)))];
  return <>{columns.length > 3 && <span className="rv-swipe">Swipe the table to see more columns.</span>}
  <div className="rv-scroll" tabIndex={0} role="region" aria-label={label(metric.key)}>
    <table><thead><tr>{columns.map(name => <th key={name} scope="col">{label(name)}</th>)}</tr></thead>
      <tbody>{rows.map((row,i) => <tr key={i}>{columns.map(name => <td key={name}>
        <Cell value={Object.hasOwn(row, name) ? row[name] : null} name={name} />
      </td>)}</tr>)}</tbody>
    </table>
  </div></>;
}

export function ComparisonTable({ result }: { result: NonNullable<Run["result"]> }) {
  if (!result.comparisons?.length) return null;
  return <div className="rv-scroll" tabIndex={0} role="region" aria-label="Paper and experiment comparison">
    <table><thead><tr>{["Measurement", "Paper", "This run", "Difference", "Tolerance", "Result"].map(name => <th key={name} scope="col">{name}</th>)}</tr></thead>
      <tbody>{result.comparisons.map((item,i) => <tr key={i}><th scope="row" title={item.note}>{label(item.item)}</th>
        {[item.reported,item.measured,item.difference,item.tolerance].map((v,j) => <td key={j}>{j===3 && "± "}<NumberValue value={v} /></td>)}
        <td>{item.outcome === "matched" ? "Matched" : "Outside tolerance"}</td>
      </tr>)}</tbody></table>
  </div>;
}

export function Figures({ items }: { items: Measure[] }) {
  return <dl className="rv-values">{items.map(m => <div key={m.key}><dt>{label(m.key)}</dt>
    <dd><Cell value={m.value} name={m.key} />{m.reported && <small>Paper reported {m.reported}</small>}</dd></div>)}</dl>;
}

export function MeasurementView({ items, result }: { items: Measure[]; result: NonNullable<Run["result"]> }) {
  const simple = items.filter(m => !m.incomplete && !Array.isArray(m.value) && !record(m.value));
  const rest = items.filter(m => !simple.includes(m));
  return <section className="rv-section">
    <h2>Measurements</h2>
    <p className="rv-muted">Values are rounded for display. The Code tab includes the original output.</p>
    <ComparisonTable result={result} />
    {simple.length > 0 && <Figures items={simple} />}
    {rest.map((item,i) => <details className="rv-group" key={item.key} open={i === 0}>
      <summary>{label(item.key)}{Array.isArray(item.value) && <small>{item.value.length} {item.value.length === 1 ? "row" : "rows"}</small>}</summary>
      {item.incomplete ? <p>The saved preview is incomplete. Check the original output under Code.</p> : <Table metric={item} />}
    </details>)}
  </section>;
}
