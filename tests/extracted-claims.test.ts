import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ExtractedClaims } from "../src/components/extracted-claims";
import type { Claim } from "../src/lib/types";

const claim: Claim = {
  id: "scaling", text: "Scaling controls variance.", feasible: true,
  reason: "Can be tested on synthetic data.", sourceLocation: "Section 3.2",
  evidenceQuote: "Quoted source <excerpt>",
};

test("claims and quotations remain visible without a plan or execution result", () => {
  const html = renderToStaticMarkup(createElement(ExtractedClaims, { run: {
    mode: "live",
    claims: [claim, { ...claim, id: "translation", text: "Translation score", feasible: false }],
  } }));
  assert.match(html, /2 claims extracted/);
  assert.match(html, /Scaling controls variance/);
  assert.match(html, /Translation score/);
  assert.match(html, /Quoted source &lt;excerpt&gt;/);
  assert.match(html, /Section 3.2/);
  assert.doesNotMatch(html, /Selected for this experiment/);
});

test("no claims are displayed before extraction", () => {
  assert.equal(renderToStaticMarkup(createElement(ExtractedClaims, { run: { mode: "live", claims: [] } })), "");
});
