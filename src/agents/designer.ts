// designer.ts — The Designer agent, heart of the Wilson system.
// Phase 1: analyzes the brief, mood words and reference screenshots,
//          then generates a thorough design interview (8-12 questions).
// Phase 2: after the user's answers, produces 2-3 design proposals
//          expressed as concrete design tokens.

import { callClaude, parseJsonResponse, MODELS } from "../core/claudeApi.js";
import type { CapturedSite } from "../core/screenshot.js";
import type { DesignProposal, HtmlReference, ReferenceAnalysis, TokenUsage } from "../core/types.js";

const SYSTEM_PROMPT = `You are the Designer agent in Wilson, a multi-agent
system that generates modern websites. You are a senior web designer with
deep knowledge of current design trends, typography, color theory and UX.
You always respond with valid JSON only — no markdown fences, no prose
outside the JSON object.`;

// A single interview question. "why" is shown to the user so they
// understand what the question influences.
export interface DesignQuestion {
  id: string;        // short key, e.g. "audience"
  question: string;  // the question itself, in English
  why: string;       // one sentence: what this affects in the design
}

interface QuestionsResponse {
  analysis: string;            // what the Designer saw in the references
  questions: DesignQuestion[];
}

interface ProposalsResponse {
  proposals: DesignProposal[];
}

// ---------- Reference lock-in helpers ----------

// Describes the reference's extracted analysis and the user's per-category
// keep/new decisions as explicit prompt instructions. Empty string when
// there's no reference, so it's safe to splice into any prompt.
function referenceContextBlock(ref: HtmlReference | null | undefined): string {
  if (!ref) return "";
  const { analysis, choices } = ref;
  const paletteText =
    analysis.palette.map((c) => `${c.hex} (${c.role}): ${c.description}`).join("\n") || "(none extracted)";

  return `

DESIGN REFERENCE — a local HTML file was analyzed as a design reference:
${analysis.summary}

Extracted palette:
${paletteText}

Extracted typography: heading = "${analysis.typography.headingFont}", body = "${analysis.typography.bodyFont}". ${analysis.typography.notes}

Recurring motifs: ${analysis.motifs.join(", ") || "(none found)"}

Logo: ${analysis.logo.found ? analysis.logo.description : "none found"}

THE USER'S DECISIONS on what to keep from this reference vs. design fresh:
- Colors: ${choices.colors === "keep" ? "KEEP — you MUST use exactly the extracted palette above, do not invent different hex values" : "design new — ignore the extracted palette, come up with your own"}
- Typography: ${choices.typography === "keep" ? `KEEP — you MUST use exactly heading="${analysis.typography.headingFont}", body="${analysis.typography.bodyFont}"` : "design new — ignore the extracted fonts, choose your own"}
- Logo: ${choices.logo === "keep" ? "KEEP — the existing logo asset will be reused as-is, do not design a new logotype or wordmark" : "design new — propose a fresh logo/wordmark direction"}
- Motifs: ${choices.motifs === "keep" ? "KEEP — incorporate the recurring motifs listed above into the design" : "design new — do not feel bound by the reference's visual motifs"}`;
}

// Finds the reference color for a design-token role by matching against the
// analyzer's assigned roles, exact match first, then substring fallback.
function pickRole(palette: ReferenceAnalysis["palette"], keywords: string[]): string | undefined {
  for (const kw of keywords) {
    const hit = palette.find((c) => c.role.toLowerCase().replace(/[\s_-]/g, "") === kw);
    if (hit) return hit.hex;
  }
  for (const kw of keywords) {
    const hit = palette.find((c) => c.role.toLowerCase().includes(kw));
    if (hit) return hit.hex;
  }
  return undefined;
}

// Hard-guards a proposal's colors onto the reference's exact extracted
// palette, same pattern as the protected-modules guard: never trust the
// model to reproduce exact values verbatim, force them in code instead.
function applyKeptColors(proposal: DesignProposal, palette: ReferenceAnalysis["palette"]): DesignProposal {
  return {
    ...proposal,
    colors: {
      background: pickRole(palette, ["background", "bg"]) ?? proposal.colors.background,
      surface: pickRole(palette, ["surface", "card"]) ?? proposal.colors.surface,
      primary: pickRole(palette, ["primary", "brand"]) ?? proposal.colors.primary,
      accent: pickRole(palette, ["accent", "highlight"]) ?? proposal.colors.accent,
      text: pickRole(palette, ["text", "foreground"]) ?? proposal.colors.text,
      textMuted: pickRole(palette, ["textmuted", "muted", "secondary"]) ?? proposal.colors.textMuted,
    },
  };
}

function applyKeptTypography(
  proposal: DesignProposal,
  typography: ReferenceAnalysis["typography"]
): DesignProposal {
  return {
    ...proposal,
    typography: { ...proposal.typography, headingFont: typography.headingFont, bodyFont: typography.bodyFont },
  };
}

// Applies the user's "keep" decisions to every generated proposal. No-op
// per field when the decision is "new" or there's no reference at all.
function applyReferenceLockIn(proposals: DesignProposal[], ref: HtmlReference | null | undefined): DesignProposal[] {
  if (!ref) return proposals;
  return proposals.map((p) => {
    let next = p;
    if (ref.choices.colors === "keep") next = applyKeptColors(next, ref.analysis.palette);
    if (ref.choices.typography === "keep") next = applyKeptTypography(next, ref.analysis.typography);
    return next;
  });
}

// ---------- Phase 1: generate the design interview ----------

export async function generateQuestions(params: {
  brief: string;
  moodWords: string[];
  sites: CapturedSite[];
  htmlReference?: HtmlReference | null;
}): Promise<{ analysis: string; questions: DesignQuestion[]; usage: TokenUsage }> {
  const { brief, moodWords, sites, htmlReference } = params;

  const prompt = `PROJECT BRIEF:
${brief}

MOOD/CHARACTER KEYWORDS FROM THE USER:
${moodWords.join(", ") || "(none given)"}

REFERENCE SITES (screenshots attached, in order):
${sites.map((s, i) => `${i + 1}. ${s.url}`).join("\n") || "(none given)"}
${referenceContextBlock(htmlReference)}

Your task:
1. Briefly analyze the reference screenshots: what design language, mood and
   patterns do they share? What might the user be drawn to in them?
2. Generate a thorough design interview that covers the ENTIRE concept.
   Ask about everything you genuinely need to design this site well:
   - purpose and primary goal of the site
   - target audience and what impression they should leave with
   - feeling and mood (probe deeper than the given keywords)
   - brand character/personality (e.g. serious vs playful, warm vs technical)
   - content priorities and hierarchy
   - concrete style preferences (dark/light, density, motion, imagery)
   - anti-preferences: what the user absolutely does NOT want
   - anything specific you noticed in the references worth confirming
3. Generate as many questions as you actually need — typically 8 to 12.
   Every question must be specific and answerable in one or two sentences.
   Do not ask about things already clearly answered by the brief.
   If a DESIGN REFERENCE section is present above, do NOT ask about any
   aspect marked KEEP (e.g. don't ask about color preferences if colors are
   KEEP) — that decision is already locked in. You may still ask about
   aspects marked "design new".

Respond with ONLY this JSON structure:
{
  "analysis": "2-4 sentences about the reference sites and keywords",
  "questions": [
    { "id": "short_key", "question": "...", "why": "..." }
  ]
}`;

  const response = await callClaude({
    model: MODELS.strong,
    system: SYSTEM_PROMPT,
    prompt,
    images: sites.map((s) => s.image),
    maxTokens: 4096,
  });

  const parsed = parseJsonResponse<QuestionsResponse>(response.text);
  return { ...parsed, usage: response.usage };
}

// ---------- Phase 2: generate design proposals ----------

export async function generateProposals(params: {
  brief: string;
  moodWords: string[];
  sites: CapturedSite[];
  analysis: string;
  answers: Record<string, string>; // question id -> user's answer
  previousProposals?: DesignProposal[]; // set on a refine round
  refinementFeedback?: string;          // the user's free-text feedback for this round
  htmlReference?: HtmlReference | null;
}): Promise<{ proposals: DesignProposal[]; usage: TokenUsage }> {
  const { brief, moodWords, sites, analysis, answers, previousProposals, refinementFeedback, htmlReference } = params;

  const answersText = Object.entries(answers)
    .map(([id, answer]) => `- ${id}: ${answer}`)
    .join("\n");

  const isRefine = Boolean(refinementFeedback);

  const refineSection = isRefine
    ? `
PREVIOUS ROUND — PROPOSALS THE USER SAW:
${JSON.stringify(previousProposals, null, 2)}

USER'S REFINEMENT FEEDBACK ON THOSE PROPOSALS:
"${refinementFeedback}"

This is a REFINEMENT round, not a fresh start. Read the feedback carefully:
keep whatever it implies worked, change what it says didn't. The new
proposals should feel like a genuine iteration grounded in this feedback —
not an unrelated new set of ideas.
`
    : "";

  const prompt = `PROJECT BRIEF:
${brief}

MOOD/CHARACTER KEYWORDS:
${moodWords.join(", ") || "(none given)"}

YOUR EARLIER ANALYSIS OF THE REFERENCES:
${analysis}

THE USER'S ANSWERS TO YOUR DESIGN INTERVIEW:
${answersText}
${refineSection}${referenceContextBlock(htmlReference)}
REFERENCE SCREENSHOTS attached again for visual grounding.

Your task: create 2-3 distinct design proposals for this site.
Requirements:
- Each proposal must be a coherent, modern design direction — not a remix
  of the same idea. Make them genuinely different so the choice is real.
- Ground them in the user's answers, especially the anti-preferences.
- Colors as hex values with sufficient WCAG contrast (text vs background).
- Fonts must be freely available via Google Fonts.
- Follow current best practice: clear hierarchy, restrained palette,
  purposeful whitespace. No dated patterns.
- If a DESIGN REFERENCE section is present above, every proposal must
  honor its KEEP decisions: reuse the exact kept palette/typography values
  verbatim across all proposals (vary the ones marked "design new" freely
  across proposals), and incorporate kept motifs into every proposal.

Respond with ONLY this JSON structure:
{
  "proposals": [
    {
      "name": "short evocative name",
      "description": "3-4 sentences: the mood, character and rationale",
      "colors": {
        "background": "#...", "surface": "#...", "primary": "#...",
        "accent": "#...", "text": "#...", "textMuted": "#..."
      },
      "typography": {
        "headingFont": "...", "bodyFont": "...", "scale": "..."
      },
      "spacing": "...",
      "componentStyle": "..."
    }
  ]
}`;

  const response = await callClaude({
    model: MODELS.strong,
    system: SYSTEM_PROMPT,
    prompt,
    images: sites.map((s) => s.image),
    maxTokens: 4096,
  });

  const parsed = parseJsonResponse<ProposalsResponse>(response.text);
  const proposals = applyReferenceLockIn(parsed.proposals, htmlReference);
  return { proposals, usage: response.usage };
}