import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Run } from "../src/lib/types";
import { attentionPairs, attentionFinding, measurements, label } from "../src/lib/report-display";
import { MathText, readableExcerpt } from "../src/components/math-text";
import { MeasurementView, NumberValue } from "../src/components/measurement-view";

const rows = [true, false].map(scaled => ({
  d_k: 64, scaled, mean_max_softmax_prob: scaled ? 0.243898 : 0.837948,
}));
const metrics = { saturation_table: rows, time: 0 };
const run: Run = {
  id: "example", mode: "live", status: "completed", sourceUrl: "", title: "Example",
  createdAt: "", updatedAt: "", events: [], claims: [],
  attempts: [{ number: 1, code: "", exitCode: 0, durationMs: 150, stderr: "",
    stdout: "Progress\n" + JSON.stringify({ metrics }) }],
  result: { verdict: "partial", summary: "", limitations: [],
    metrics: [{ name: "saturation_table", observed: JSON.stringify(rows).slice(0,52) }] },
};

test("complete stdout replaces clipped saved JSON and supports paired findings", () => {
  const items = measurements(run);
  assert.deepEqual(items[0].value, rows);
  const pairs = attentionPairs(items);
  assert.deepEqual(pairs, [{ size: 64, scaled: .243898, raw: .837948 }]);
  assert.match(attentionFinding(items, pairs)!.detail, /83.8%.*24.4%/);
  const html = renderToStaticMarkup(createElement(MeasurementView, { items, result: run.result! }));
  assert.match(html, /<table>/);
  assert.match(html, /Average top weight/);
  assert.doesNotMatch(html, /mean_max_softmax_prob/);
  assert.match(html, />0<\/span>/);
});

test("a truncated observation without an original is flagged instead of printing broken JSON", () => {
  const items = measurements({ ...run, attempts: [] });
  assert.equal(items[0].incomplete, true);
  const html = renderToStaticMarkup(createElement(MeasurementView, { items, result: run.result! }));
  assert.match(html, /preview is incomplete/);
  assert.doesNotMatch(html, /mean_max_softmax_prob/);
});

test("incomplete, mismatched and repeated pairs cannot produce an attention finding", () => {
  for (const value of [[rows[0]], [rows[0], { ...rows[1], d_k: 32 }], [...rows,rows[0]], [rows[0],{...rows[1],mean_max_softmax_prob:1.1}]]) {
    assert.deepEqual(attentionPairs([{ key: "test", value }]), []);
  }
  assert.equal(attentionFinding([],[]), undefined);
});

test("small numbers, subscripts, fractions and unsafe formula text render safely", () => {
  assert.equal(label("d_k"), "Key dimensions");
  const small = renderToStaticMarkup(createElement(NumberValue, { value: 2.9e-5 }));
  assert.match(small, /2.9 × 10<sup>−5/);
  assert.equal(readableExcerpt("d k d_{k} for q q and k k"), "d_{k} for q and k");
  const html = renderToStaticMarkup(createElement(MathText, { text: "Compute q.k/sqrt(d_k) and $x^2$. <script>bad</script>" }));
  assert.match(html, /<mfrac>/);
  assert.match(html, /<msub>/);
  assert.match(html, /<msup>/);
  assert.doesNotMatch(html, /<script>/);
});
