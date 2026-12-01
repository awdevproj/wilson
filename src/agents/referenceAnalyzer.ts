// referenceAnalyzer.ts — Turns a mechanically-extracted HTML reference
// capture (core/htmlReference.ts) into a design analysis: which color plays
// which role, which font is heading vs body, recurring visual motifs, and
// whether there's a logo. The mechanical pass gives exact values (real hex
// codes, real font-family strings); this step makes the judgment calls a
// human designer would — role assignment, motif naming — grounded in the
// screenshot.

import { callClaudeJson, MODELS } from "../core/claudeApi.js";
import type { HtmlReferenceCapture } from "../core/htmlReference.js";
import type { ReferenceAnalysis, TokenUsage } from "../core/types.js";

const SYSTEM_PROMPT = `You are the Reference Analyzer in Wilson, a multi-agent
system that generates modern websites. You are a senior web designer
looking at a reference page to extract its design language precisely. You
always respond with valid JSON only — no markdown fences, no prose outside
the JSON object.`;

export async function analyzeReference(
  capture: HtmlReferenceCapture
): Promise<{ analysis: ReferenceAnalysis; usage: TokenUsage }> {
  const imagesText =
    capture.images
      .map(
        (img, i) =>
          `${i + 1}. ${img.path}${img.likelyLogo ? " (near header/nav, or named like a logo)" : ""}${img.alt ? ` — alt: "${img.alt}"` : ""}`
      )
      .join("\n") || "(no local <img> assets found)";

  const prompt = `SCREENSHOT of the reference page is attached.

MECHANICALLY EXTRACTED DATA (exact, read from computed styles — trust these
values, do not invent different ones):

Colors found on the page (most frequent first, as hex):
${capture.colors.join(", ") || "(none found)"}

Font families found (body/headings/buttons/links):
${capture.fonts.join(", ") || "(none found)"}

Local image assets found:
${imagesText}

Your task: analyze this reference design and describe it precisely.
- palette: for EACH color in the list above (do not invent new hex values,
  only use the ones given — you may omit ones that are clearly noise, e.g.
  a single stray pixel color), assign a role (e.g. "background", "surface",
  "primary", "accent", "text", "text-muted", "border") based on how it's
  actually used in the screenshot, plus a short description.
- typography: identify which found font family is the heading font and
  which is the body font (use your best visual read from the screenshot if
  the extracted list is ambiguous or empty), plus a short note on the type
  character (e.g. "bold geometric sans for headings").
- motifs: 3-6 short phrases naming recurring visual patterns visible in the
  screenshot (e.g. "pill-shaped buttons", "diagonal section dividers",
  "thick drop shadows on cards", "generous whitespace").
- logo: whether the screenshot shows a clear logo/wordmark near the top of
  the page, and a short description of it. If one of the local image
  assets above is flagged as near header/nav, that is very likely the logo
  — say so explicitly in the description if so.
- summary: 2-3 sentences on the overall design language.

Respond with ONLY this JSON structure:
{
  "palette": [ { "hex": "#...", "role": "...", "description": "..." } ],
  "typography": { "headingFont": "...", "bodyFont": "...", "notes": "..." },
  "motifs": ["...", "..."],
  "logo": { "found": true, "description": "..." },
  "summary": "..."
}`;

  const response = await callClaudeJson<Omit<ReferenceAnalysis, "images">>({
    model: MODELS.strong,
    system: SYSTEM_PROMPT,
    prompt,
    images: [capture.image],
    maxTokens: 4096,
  });

  const analysis: ReferenceAnalysis = { ...response.data, images: capture.images };
  return { analysis, usage: response.usage };
}
