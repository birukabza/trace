import katex from "katex";
import { Fragment } from "react";

// Only KaTeX-generated markup reaches the HTML sink. Untrusted text, including
// expressions KaTeX rejects, stays in React text nodes.
export function Formula({ tex }: { tex: string }) {
  if (tex.length > 600) return <>{tex}</>;
  try {
    const html = katex.renderToString(tex, { trust: false, throwOnError: true, strict: "error", maxExpand: 120, maxSize: 8 });
    return <span className="rv-math" dangerouslySetInnerHTML={{ __html: html }} />;
  } catch { return <>{tex}</>; }
}

const expressions = /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\(.+?\\\)|\$(?!\s)[^$\n]+\$|\|\|[A-Za-z]\|\|_[A-Za-z]|\b(?:1|q\.[kK])\/sqrt\(d_k\)|\b(?:sqrt|softmax|diag|Var|O)\((?:[^()\n]|\([^()\n]*\)){1,140}\)|\bN\(0,\s*(?:1|I_d)\)|\bq\.[kK]\b|\bdLoss\/dq\b|\b(?:delta|sum)_[a-z](?:,t)?\b|\b[A-Za-z](?:[_^](?:\{[a-zA-Z0-9]+\}|[a-zA-Z0-9])){1,2}\b|[a-zA-Z][_^]\{[a-zA-Z0-9]+\}|\\(?:frac\{[^{}]+\}\{[^{}]+\}|sqrt\{[^{}]+\}|alpha|beta|gamma|sigma|theta|lambda|mu|pi|epsilon)/g;

function math(token: string) {
  if (token.startsWith("$$") || token.startsWith("\\(") || token.startsWith("\\[")) return token.slice(2, -2);
  if (token.startsWith("$")) return token.slice(1, -1);
  if (token === "dLoss/dq") return "\\partial L/\\partial q";
  if (token === "1/sqrt(d_k)") return "\\frac{1}{\\sqrt{d_k}}";
  if (/^q\.[kK]\/sqrt/.test(token)) return "\\frac{q\\cdot " + token[2] + "}{\\sqrt{d_k}}";
  return token.replace("O(sqrt(d_k))", "O(\\sqrt{d_k})").replace(/q\.([kK])/g, "q\\cdot $1")
    .replace(/sqrt\((.+)\)$/, "\\sqrt{$1}")
    .replace(/\b(softmax|diag|Var)\(/g, "\\operatorname{$1}(")
    .replace(/delta_i,t/g, "\\delta_{i,t}").replace(/\bsum_/g,"\\sum_")
    .replace(/\|\|([A-Za-z])\|\|/g,"\\lVert $1\\rVert").replaceAll("*", "\\,");
}

// arXiv's HTML math can contain both the visible tokens and a TeX annotation.
// Keep the exact saved text intact and collapse the duplicated tokens for reading.
export function readableExcerpt(text: string) {
  return text.replace(/\b([A-Za-z])\s+([A-Za-z0-9])\s+\1_\{\2\}/g, "$1_{$2}")
    .replace(/\b([qk])\s+\1\b/g, "$1")
    .replace(/\b(\d+)\s+\1\s+\1\s+(?=[A-Z])/g, "$1 ")
    .replace(/\s+([,.;])/g, "$1");
}

export function MathText({ text }: { text: string }) {
  const parts = [];
  let pos = 0;
  for (const match of text.matchAll(expressions)) {
    if (parts.length >= 160) break;
    const token = match[0];
    parts.push(<Fragment key={match.index}>{text.slice(pos, match.index)}<Formula tex={math(token)} /></Fragment>);
    pos = match.index + token.length;
  }
  return <>{parts}{text.slice(pos)}</>;
}
