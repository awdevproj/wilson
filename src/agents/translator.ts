// translator.ts — The Translator step of the Coder phase.
// Multilingual projects generate content once, in the primary language,
// then run this translation pass once per additional language: take the
// primary content/<primary>.ts file and produce content/<code>.ts with the
// exact same TypeScript shape (type, keys, structure) but every
// user-facing string value translated. Uses the raw marker protocol, same
// reasoning as the Coder/Verifier: a whole code file inside a JSON string
// breaks on quote escaping.

import { callClaude, MODELS } from "../core/claudeApi.js";
import type { GeneratedFile, LocaleConfig, TokenUsage } from "../core/types.js";

const SYSTEM_PROMPT = `You are the Translator step in Wilson, a multi-agent
system that generates modern websites and web applications. You translate
website content between languages with the fluency and idiom of a native
professional copywriter — never a literal word-for-word translation. You
preserve code structure exactly and only ever change natural-language
string values meant for site visitors.`;

const FILE_MARKER = "===FILE===";
const END_MARKER = "===END===";

function parseMarkerResponse(text: string): string {
  const fileIdx = text.indexOf(FILE_MARKER);
  if (fileIdx === -1) {
    throw new Error("Response is missing the ===FILE=== marker.");
  }
  let content = text.slice(fileIdx + FILE_MARKER.length);
  const endIdx = content.lastIndexOf(END_MARKER);
  if (endIdx === -1) {
    throw new Error("Response is missing the ===END=== marker (likely truncated).");
  }
  content = content.slice(0, endIdx);
  content = content.replace(/^\r?\n/, "").replace(/^```[a-z]*\r?\n/, "").replace(/\r?\n```\s*$/, "");
  if (content.trim().length === 0) {
    throw new Error("Empty file content between markers.");
  }
  return content;
}

export async function translateContentFile(params: {
  primaryContentTs: string;
  primaryLocale: LocaleConfig;
  targetLocale: LocaleConfig;
}): Promise<{ file: GeneratedFile; usage: TokenUsage }> {
  const { primaryContentTs, primaryLocale, targetLocale } = params;

  const basePrompt = `SOURCE FILE (content/${primaryLocale.code}.ts, language: ${primaryLocale.label}):
---
${primaryContentTs}
---

Your task: produce content/${targetLocale.code}.ts — the same file translated
into ${targetLocale.label} (locale code "${targetLocale.code}").

Rules:
- Keep the TypeScript structure IDENTICAL: same exported type/interface
  (re-exported or imported from the source shape, your choice, as long as
  it type-checks against the same shape), same object keys, same nesting,
  same array lengths and ordering.
- Translate ONLY natural-language string values meant for site visitors
  (headings, body copy, labels, alt text, metadata titles/descriptions).
- Do NOT translate: route slugs/URLs, ids, keys, image paths, code
  identifiers, or anything that is not visitor-facing prose.
- Translate with natural, idiomatic ${targetLocale.label} — adapt phrasing
  as a native copywriter would, do not translate word-for-word.
- The file must be complete and valid — no TODOs, no placeholders, no
  omitted fields.

RESPONSE FORMAT — exactly this, nothing else. Do NOT use JSON. Do NOT use
markdown fences. Write the file content RAW between the markers:
${FILE_MARKER}
<the complete raw file content>
${END_MARKER}`;

  const attempts = 3;
  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
  let lastError = "";

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const prompt =
      attempt === 1
        ? basePrompt
        : `${basePrompt}

IMPORTANT — RETRY ${attempt - 1}: Your previous response could not be used.
Problem: ${lastError}
Respond again following the marker format EXACTLY: ${FILE_MARKER}, the raw
complete file, ${END_MARKER}.`;

    let response = await callClaude({
      model: MODELS.fast,
      system: SYSTEM_PROMPT,
      prompt,
      maxTokens: 16384,
    });
    usage.inputTokens += response.usage.inputTokens;
    usage.outputTokens += response.usage.outputTokens;
    let full = response.text;

    let continuations = 0;
    while (response.stopReason === "max_tokens" && continuations < 4) {
      continuations++;
      console.log(`\n[translator] Output hit the token cap — continuing (part ${continuations + 1})...`);
      response = await callClaude({
        model: MODELS.fast,
        system: SYSTEM_PROMPT,
        prompt: `${prompt}

You have already written the beginning of this response. Here is the TAIL
of what you wrote so far (for exact positioning):
---
${full.slice(-2000)}
---
Continue the response from EXACTLY that point. Do not repeat any earlier
text, do not restart the file, do not add any preamble. When the file is
complete, end with ${END_MARKER}.`,
        maxTokens: 16384,
      });
      usage.inputTokens += response.usage.inputTokens;
      usage.outputTokens += response.usage.outputTokens;
      full += response.text;
    }

    try {
      const content = parseMarkerResponse(full);
      return {
        file: { path: `content/${targetLocale.code}.ts`, content },
        usage,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastError = `${msg} [stopReason=${response.stopReason}]`;
      console.log(`\n[translator] Bad response (attempt ${attempt}/${attempts}): ${lastError}`);
    }
  }
  throw new Error(`translateContentFile failed for ${targetLocale.code} after ${attempts} attempts: ${lastError}`);
}
