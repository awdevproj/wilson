// spec.ts — The Spec agent.
// Takes the brief, interview answers and the chosen design proposal,
// and produces a complete site specification: sitemap, pages, sections
// and a concrete content outline the Coder can build from.

import { callClaudeJson, MODELS } from "../core/claudeApi.js";
import type { ProjectState, SiteSpec, TokenUsage } from "../core/types.js";

const SYSTEM_PROMPT = `You are the Spec agent in Wilson, a multi-agent system
that generates modern websites. You are a senior information architect and
content strategist. You turn a project brief and a chosen design direction
into a precise, buildable site specification. You always respond with valid
JSON only — no markdown fences, no prose outside the JSON object.`;

export async function generateSpec(
  state: ProjectState
): Promise<{ siteSpec: SiteSpec; usage: TokenUsage }> {
  if (!state.chosenProposal) {
    throw new Error("Cannot run Spec: no design proposal has been chosen.");
  }

  const answersText = Object.entries(state.designAnswers)
    .map(([id, answer]) => `- ${id}: ${answer}`)
    .join("\n");

  const prompt = `PROJECT BRIEF:
${state.brief}

MOOD/CHARACTER KEYWORDS:
${state.moodWords.join(", ") || "(none)"}

DESIGN INTERVIEW ANSWERS:
${answersText}

CHOSEN DESIGN DIRECTION:
${JSON.stringify(state.chosenProposal, null, 2)}

Your task: produce a complete site specification for a MULTI-PAGE site.

Requirements:
- Structure: a start page plus a dedicated page per case/project under
  /cases/<slug>, and any other pages the brief calls for (e.g. /about,
  /contact — only if genuinely motivated; fewer, stronger pages beat many
  thin ones).
- Every page gets a clear purpose and a list of sections. Every section
  gets a concrete contentOutline: actual content directions, not vague
  placeholders. Write outlines specific enough that a developer could
  build the page without asking questions.
- Case pages must follow a consistent structure: problem, architecture,
  technical choices, results, lessons learned.
- The content must be truthful to the brief — do not invent projects,
  metrics or claims that are not supported by the brief and answers.
- Navigation: list routes in menu order. Keep it short.
- Write all content directions in English.

Respond with ONLY this JSON structure:
{
  "siteName": "...",
  "tagline": "...",
  "pages": [
    {
      "route": "/",
      "title": "...",
      "purpose": "...",
      "sections": [
        { "id": "...", "title": "...", "purpose": "...", "contentOutline": "..." }
      ]
    }
  ],
  "navigation": ["/", "/cases/...", "..."],
  "seoDescription": "..."
}`;

  const { data: siteSpec, usage } = await callClaudeJson<SiteSpec>({
    model: MODELS.spec,
    system: SYSTEM_PROMPT,
    prompt,
    maxTokens: 8192,
  });

  return { siteSpec, usage };
}