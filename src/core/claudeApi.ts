// claudeApi.ts — Centralized Anthropic API client.
// All agents call the API through this module, never directly.
// The SDK reads ANTHROPIC_API_KEY from the environment automatically.

import Anthropic from "@anthropic-ai/sdk";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TokenUsage } from "./types.js";

// Model strategy: strong model for reasoning-heavy agents (Designer,
// referenceAnalyzer, Editor), fast model for high-volume generation
// (Coder, Verifier, Translator). Spec gets its own key so it can be moved
// independently of the other "strong" agents.
export const MODELS = {
  strong: "claude-opus-4-8",
  fast: "claude-sonnet-5",
  spec: "claude-fable-5",
} as const;

const client = new Anthropic({
  maxRetries: 3,      // built-in exponential backoff on 429/5xx
  timeout: 300_000,   // 5 min — code generation responses can be long
});

// An image passed to the model (screenshots from the Designer).
export interface ImageInput {
  mediaType: "image/png" | "image/jpeg";
  base64Data: string;
}

export interface ClaudeResponse {
  text: string;
  usage: TokenUsage;
  stopReason: string | null; // "end_turn" | "max_tokens" | ... — why output ended
}

// Single entry point for all model calls.
// Supports optional images for multimodal analysis (Designer agent).
export async function callClaude(params: {
  model: string;
  system: string;
  prompt: string;
  images?: ImageInput[];
  maxTokens?: number;
}): Promise<ClaudeResponse> {
  const { model, system, prompt, images = [], maxTokens = 8192 } = params;

  // Build content blocks: images first, then the text prompt.
  const content: Anthropic.ContentBlockParam[] = [
    ...images.map((img): Anthropic.ImageBlockParam => ({
      type: "image",
      source: {
        type: "base64",
        media_type: img.mediaType,
        data: img.base64Data,
      },
    })),
    { type: "text", text: prompt },
  ];

  const response = await client.messages.create({
    model,
    max_tokens: maxTokens,
    system,
    messages: [{ role: "user", content }],
  });

  // Concatenate all text blocks from the response.
  const text = response.content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("\n");

  return {
    text,
    usage: {
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
    },
    stopReason: response.stop_reason ?? null,
  };
}

// callClaude + JSON parsing with automatic retry. When the model returns
// invalid JSON (unescaped quotes, truncation, stray prose), we re-call it
// with the parse error attached so it can correct itself. Total usage is
// accumulated across attempts.
export async function callClaudeJson<T>(params: {
  model: string;
  system: string;
  prompt: string;
  images?: ImageInput[];
  maxTokens?: number;
  attempts?: number; // default 3
}): Promise<{ data: T; usage: TokenUsage }> {
  const attempts = params.attempts ?? 3;
  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
  let lastError = "";
  let lastResponseHead = "";

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const prompt =
      attempt === 1
        ? params.prompt
        : `${params.prompt}

IMPORTANT — RETRY ${attempt - 1}: Your previous response could not be parsed
as JSON. Parser error: ${lastError}
Beginning of your previous response: ${lastResponseHead}
Respond again with ONLY a valid JSON object. Escape every double quote
inside string values as \\" and every backslash as \\\\. No markdown
fences, no prose.`;

    let response = await callClaude({ ...params, prompt });
    usage.inputTokens += response.usage.inputTokens;
    usage.outputTokens += response.usage.outputTokens;
    let full = response.text;

    // Continuation: when the response was cut off by the token cap, ask the
    // model to continue from where it left off instead of restarting —
    // restarting from scratch just risks hitting the same cap again.
    let continuations = 0;
    while (response.stopReason === "max_tokens" && continuations < 4) {
      continuations++;
      console.log(`\n[api] Output hit the token cap — continuing (part ${continuations + 1})...`);
      response = await callClaude({
        ...params,
        prompt: `${prompt}

You have already written the beginning of this JSON response. Here is the
TAIL of what you wrote so far (for exact positioning):
---
${full.slice(-2000)}
---
Continue the JSON from EXACTLY that point. Do not repeat any earlier text,
do not restart the object, do not add any preamble or markdown fences.`,
      });
      usage.inputTokens += response.usage.inputTokens;
      usage.outputTokens += response.usage.outputTokens;
      full += response.text;
    }

    try {
      return { data: parseJsonResponse<T>(full), usage };
    } catch (err) {
      lastError = err instanceof Error ? err.message.slice(0, 300) : String(err);
      lastResponseHead = full.slice(0, 200);
      const logPath = await logRawResponse(full, lastError);
      console.log(`\n[api] Invalid JSON (attempt ${attempt}/${attempts}) — retrying... Raw response saved to ${logPath}`);
    }
  }
  throw new Error(`Model returned invalid JSON after ${attempts} attempts. Last error: ${lastError}`);
}

// Persist a raw model response that failed JSON parsing, so it can be
// inspected after the run instead of only living in a truncated console
// log line. Best-effort — a logging failure must not mask the real error.
async function logRawResponse(text: string, error: string): Promise<string> {
  const dir = join("output", "_logs", "json-errors");
  const path = join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}.log`);
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(path, `Parse error: ${error}\n\n--- raw response ---\n${text}`, "utf-8");
  } catch (err) {
    console.log(`\n[api] Could not write raw-response log: ${err instanceof Error ? err.message : err}`);
  }
  return path;
}

// Escape raw control characters (U+0000–U+001F) that appear INSIDE string
// literals. Models occasionally emit real newlines/tabs inside JSON strings,
// which JSON.parse rejects ("Bad control character in string literal").
// Only characters inside strings are touched — structural whitespace between
// tokens is left as-is.
function sanitizeControlChars(json: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (const ch of json) {
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = false;
        out += ch;
        continue;
      }
      const code = ch.charCodeAt(0);
      if (code < 0x20) {
        if (ch === "\n") out += "\\n";
        else if (ch === "\r") out += "\\r";
        else if (ch === "\t") out += "\\t";
        else out += "\\u" + code.toString(16).padStart(4, "0");
        continue;
      }
      out += ch;
    } else {
      if (ch === '"') inString = true;
      out += ch;
    }
  }
  return out;
}

// Extract a JSON object from a model response, tolerating markdown fences
// and raw control characters inside string literals.
export function parseJsonResponse<T>(text: string): T {
  const cleaned = text.replace(/```json|```/g, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1) {
    throw new Error(`No JSON object found in response:\n${cleaned.slice(0, 200)}`);
  }
  const candidate = cleaned.slice(start, end + 1);
  try {
    return JSON.parse(candidate) as T;
  } catch {
    return JSON.parse(sanitizeControlChars(candidate)) as T;
  }
}