import { parseMeasurements } from "./measurements";
import type { Run } from "./types";

export type Measure = { key: string; value: unknown; reported?: string; incomplete?: boolean };
export const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
export const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

// Saved observations are short previews. The final metrics line retains complete
// arrays, even for older investigations where a preview ended halfway through JSON.
export function measurements(run: Run): Measure[] {
  const saved = run.result?.metrics ?? [];
  const last = run.attempts.at(-1);
  const full = run.mode === "live" && last?.exitCode === 0 ? parseMeasurements(last.stdout) : undefined;
  if (full) return Object.entries(full).map(([key, value]) => ({
    key, value, reported: saved.find(item => item.name === key)?.reported,
  }));
  return saved.map(({ name: key, observed, reported }) => {
    try { return { key, value: JSON.parse(observed), reported }; }
    catch { return { key, value: observed, reported, incomplete: /^\s*[\[{]/.test(observed) }; }
  });
}

const labels: Record<string, string> = {
  d_k: "Key dimensions", d_max: "Largest key size", n_keys: "Number of keys",
  analytic_gradient_max_abs_error: "Largest gradient check error",
  mean_max_softmax_prob: "Average top weight", mean_softmax_entropy_nats: "Attention entropy (nats)",
  mean_softmax_jacobian_fro: "Softmax sensitivity (Frobenius norm)",
  mean_norm_grad_q: "Average query gradient norm", mean_target_loss: "Average target loss",
  saturation_table: "Attention concentration", logit_variance_table: "Spread of attention scores",
  sgd_table: "Training with gradient descent", target_argmax_rate: "Target ranked first",
  timing_dot_vs_additive: "Attention speed", speedup_additive_over_dot: "Additive time ÷ dot product time",
  dot_attention_us: "Dot product (µs)", additive_attention_us: "Additive (µs)",
  empirical_variance_of_dot_product: "Measured variance", theoretical_variance_d_k: "Expected variance",
  sampled_std_over_sqrt_d_k: "Measured ÷ expected standard deviation",
  entropy_ratio_scaled_over_unscaled_at_d_max: "Entropy with scaling ÷ without, at largest size",
  jacobian_norm_ratio_scaled_over_unscaled_at_d_max: "Sensitivity with scaling ÷ without, at largest size",
  elapsed_seconds: "Program time (s)", scaled: "Scaling applied",
};
const acronyms = new Set("kl mse rmse mae auc roc ci sd std id iid cpu gpu sgd pca svd ode pde fft nll elbo rl mle bleu mnist".split(" "));
export function label(key: string) {
  const text = key.trim().replaceAll("_", " ").replace(/\s+/g, " ");
  const known = text.toLowerCase().replaceAll(" ", "_");
  if (Object.hasOwn(labels, known)) return labels[known];
  const words = text.split(" ").map(word => acronyms.has(word.toLowerCase()) ? word.toUpperCase() : word).join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function numberText(n: number) {
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", { maximumSignificantDigits: Number.isInteger(n) ? 17 : 5 });
}
export function percent(n: number) {
  return n.toLocaleString("en-US", { style: "percent", maximumFractionDigits: 1 });
}

type Pair = { size: number; scaled: number; raw: number };
// Only compare measurements on the same dimension with an unambiguous pair.
export function attentionPairs(metrics: Measure[]): Pair[] {
  for (const { value } of metrics) {
    if (!Array.isArray(value)) continue;
    const groups = new Map<number, { scaled: number[]; raw: number[] }>();
    for (const row of value) {
      if (!record(row)) continue;
      const size = row.d_k ?? row.dk;
      const peak = row.mean_max_softmax_prob ?? row.mean_max_prob ?? row.mean_max_weight;
      if (!finite(size) || size <= 0 || !finite(peak) || peak < 0 || peak > 1 || typeof row.scaled !== "boolean") continue;
      const pair = groups.get(size) ?? { scaled: [], raw: [] };
      pair[row.scaled ? "scaled" : "raw"].push(peak);
      groups.set(size, pair);
    }
    const pairs = [...groups].flatMap(([size, pair]) => pair.scaled.length === 1 && pair.raw.length === 1
      ? [{ size, scaled: pair.scaled[0], raw: pair.raw[0] }] : []);
    if (pairs.length) return pairs.sort((a,b) => a.size - b.size);
  }
  return [];
}

export function attentionFinding(metrics: Measure[], pairs: Pair[]) {
  const last = pairs.at(-1);
  if (last) {
    const direction = percent(last.scaled) === percent(last.raw) ? "was about the same" : last.scaled < last.raw ? "fell" : "rose";
    return { title: direction === "fell" ? "Scaling made attention less concentrated." : direction === "rose"
      ? "Scaling made attention more concentrated." : "Scaling made little difference to the top weight.",
      detail: `At ${numberText(last.size)} dimensions, the strongest match received ${percent(last.raw)} of the attention on average without scaling and ${percent(last.scaled)} with scaling.` };
  }
  const ratio = metrics.find(m => m.key === "entropy_ratio_scaled_over_unscaled_at_d_max")?.value;
  const size = metrics.find(m => m.key === "d_max")?.value;
  if (finite(ratio) && ratio > 0 && finite(size)) return {
    title: ratio > 1 ? "Scaling spread attention across more choices." : ratio < 1 ? "Scaling reduced the spread of attention." : "Attention had the same entropy with and without scaling.",
    detail: `At ${numberText(size)} dimensions, attention entropy with scaling was ${numberText(ratio)} times the value without scaling. Higher entropy means the weights are more evenly spread.`
  };
}
