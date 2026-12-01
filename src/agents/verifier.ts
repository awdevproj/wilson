// verifier.ts — The Verifier agent.
// Runs TypeScript checking on the generated site, groups errors per file,
// and asks the model to fix each broken file. Fix responses use the raw
// marker protocol (like the Coder) — whole code files inside JSON strings
// break on quote escaping. lib/content.ts is included as grounding when it
// exists (site profile); webapp projects have no content.ts.

import { exec } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { callClaude, MODELS } from "../core/claudeApi.js";
import type { TokenUsage } from "../core/types.js";

const execAsync = promisify(exec);

const SYSTEM_PROMPT = `You are the Verifier agent in Wilson, a multi-agent
system that generates modern websites and web applications. You fix
TypeScript errors in generated Next.js code. You adapt the BROKEN FILE to
match the real definitions it imports — never invent fields or APIs that do
not exist in the grounding files.`;

const FILE_MARKER = "===FILE===";
const END_MARKER = "===END===";

export interface VerifyResult {
  success: boolean;
  errorCount: number;
  errorsByFile: Map<string, string[]>;
}

// Ensure dependencies exist in the generated site before type checking.
// Without node_modules, tsc reports hundreds of phantom errors (missing
// React/Next types) and the fix loop burns rounds on errors that are not real.
async function ensureDependencies(siteDir: string): Promise<void> {
  if (existsSync(join(siteDir, "node_modules"))) return;
  console.log("[Verifier] node_modules missing — running npm install...");
  await execAsync("npm install", {
    cwd: siteDir,
    maxBuffer: 50 * 1024 * 1024,
    timeout: 600_000,
  });
  console.log("[Verifier] npm install done.");
}

// Run tsc in the generated site and parse errors grouped by file.
export async function runTypeCheck(siteDir: string): Promise<VerifyResult> {
  await ensureDependencies(siteDir);
  try {
    await execAsync("npx tsc --noEmit", { cwd: siteDir, maxBuffer: 10 * 1024 * 1024 });
    return { success: true, errorCount: 0, errorsByFile: new Map() };
  } catch (err) {
    const output = (err as { stdout?: string }).stdout ?? "";
    const errorsByFile = new Map<string, string[]>();
    let errorCount = 0;

    for (const line of output.split(/\r?\n/)) {
      // Format: path/file.tsx(12,5): error TS2339: message
      const match = line.match(/^(.+?\.tsx?)\((\d+),(\d+)\): error (TS\d+: .+)$/);
      if (match) {
        const [, file, lineNo, , message] = match;
        if (!errorsByFile.has(file)) errorsByFile.set(file, []);
        errorsByFile.get(file)!.push(`Line ${lineNo}: ${message}`);
        errorCount++;
      }
    }
    return { success: false, errorCount, errorsByFile };
  }
}

function parseFixResponse(text: string): string {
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

// Ask the model to fix one broken file against its real imported definitions.
export async function fixFile(params: {
  siteDir: string;
  filePath: string;
  errors: string[];
  contentPath?: string; // relative to siteDir — "lib/content.ts" or "content/<locale>.ts"
}): Promise<{ usage: TokenUsage }> {
  const { siteDir, filePath, errors, contentPath = "lib/content.ts" } = params;

  const brokenContent = await readFile(join(siteDir, filePath), "utf-8");

  // Grounding 1: the content file, when it exists (site profile).
  const contentTs = await readFile(join(siteDir, ...contentPath.split("/")), "utf-8")
    .catch(() => "");

  // Grounding 2: source of locally imported components (@/components/...),
  // so the model can see their real prop types. Without this, fixes that
  // involve component props are blind guesses (proven by ProjectCard loop).
  const componentImports = [...brokenContent.matchAll(/from ["']@\/components\/([\w-]+)["']/g)]
    .map((m) => m[1]);
  let componentsSection = "";
  for (const name of componentImports) {
    try {
      const source = await readFile(join(siteDir, "components", `${name}.tsx`), "utf-8");
      componentsSection += `\n--- components/${name}.tsx ---\n${source}\n`;
    } catch {
      // Component file missing — skip; the type error itself will surface it.
    }
  }

  // Grounding 3: source of locally imported lib files (@/lib/...), including
  // protected modules — shown so signatures are exact. The instruction to
  // never rewrite protected modules is enforced by the orchestrator (they
  // are skipped in the fix loop) and repeated in the prompt.
  const libImports = [...brokenContent.matchAll(/from ["']@\/lib\/([\w/-]+)["']/g)]
    .map((m) => m[1]);
  let libSection = "";
  for (const name of libImports) {
    for (const candidate of [`${name}.ts`, `${name}.tsx`]) {
      try {
        const source = await readFile(join(siteDir, "lib", candidate), "utf-8");
        libSection += `\n--- lib/${candidate} ---\n${source}\n`;
        break;
      } catch {
        // try next extension
      }
    }
  }

  const basePrompt = `${contentTs ? `THE CONTENT FILE (${contentPath}) — source of truth for content types:
---
${contentTs}
---
` : ""}${componentsSection ? `IMPORTED COMPONENTS — their real props/interfaces:
${componentsSection}
` : ""}${libSection ? `IMPORTED LIB FILES — their real exports and signatures (files under
lib/modules/ are hand-written protected modules: adapt the broken file to
THEIR API, never the other way around):
${libSection}
` : ""}
BROKEN FILE (${filePath}):
---
${brokenContent}
---

TYPESCRIPT ERRORS IN THIS FILE:
${errors.join("\n")}

Your task: return the complete corrected file.
Rules:
- Adapt the broken file to the real definitions shown above. NEVER invent
  fields, props or functions that do not exist in the grounding files.
- If the file expects data with no equivalent in the definitions,
  substitute a sensible literal or restructure minimally.
- Keep the visual structure, styling and imports otherwise intact.
- The result must pass strict TypeScript checking.

RESPONSE FORMAT — exactly this, nothing else. Do NOT use JSON. Do NOT use
markdown fences. Write the file content RAW between the markers:
${FILE_MARKER}
<the complete corrected file content>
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
      maxTokens: 32768,
    });
    usage.inputTokens += response.usage.inputTokens;
    usage.outputTokens += response.usage.outputTokens;
    let full = response.text;

    // Continuation on token-cap truncation, same pattern as the Coder.
    let continuations = 0;
    while (response.stopReason === "max_tokens" && continuations < 4) {
      continuations++;
      console.log(`\n[Verifier] Output hit the token cap — continuing (part ${continuations + 1})...`);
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
        maxTokens: 32768,
      });
      usage.inputTokens += response.usage.inputTokens;
      usage.outputTokens += response.usage.outputTokens;
      full += response.text;
    }

    try {
      const content = parseFixResponse(full);
      await writeFile(join(siteDir, filePath), content, "utf-8");
      return { usage };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastError = `${msg} [stopReason=${response.stopReason}]`;
      console.log(`\n[Verifier] Bad response (attempt ${attempt}/${attempts}): ${lastError}`);
    }
  }
  throw new Error(`fixFile failed for ${filePath} after ${attempts} attempts: ${lastError}`);
}