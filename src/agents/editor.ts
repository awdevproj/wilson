// editor.ts — The Editor agent.
// Takes a free-text change request for a finished site and executes it:
//   1. plan: classify the change (content / page / new_page) and decide
//      which files are affected
//   2. apply: rewrite each affected file (or create a new page) with the
//      full current file content and content.ts as grounding
// The Verifier runs after every edit session (handled by the orchestrator).
// Protected modules (lib/modules/**) are hand-written and untouchable.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { callClaude, callClaudeJson, parseJsonResponse, MODELS } from "../core/claudeApi.js";
import { contentFilePath, isMultilingual, loadSteering } from "./coder.js";
import type { EditPlan, ProjectState, TokenUsage } from "../core/types.js";

const SYSTEM_PROMPT = `You are the Editor agent in Wilson, a multi-agent
system that generates and maintains modern websites and web applications.
You make precise, minimal changes to an existing Next.js project. You never
rewrite more than the request requires, and you keep the established design
system intact. You always respond with valid JSON only — no markdown fences,
no prose outside the JSON object.`;

function siteDir(state: ProjectState): string {
  return join("output", state.projectName, "site");
}

function isProtectedPath(filePath: string, state: ProjectState): boolean {
  const normalized = filePath.replaceAll("\\", "/");
  return (
    normalized.startsWith("lib/modules/") ||
    (isMultilingual(state.i18n) && normalized === "middleware.ts")
  );
}

// ---------- Step 1: plan the edit ----------

export async function planEdit(params: {
  state: ProjectState;
  request: string;
  fileList: string[];
}): Promise<{ plan: EditPlan; usage: TokenUsage }> {
  const { state, request, fileList } = params;
  const contentPath = contentFilePath(state);

  const prompt = `SITE SPEC (current):
${JSON.stringify(state.siteSpec, null, 2)}

EXISTING FILES IN THE PROJECT:
${fileList.join("\n")}

USER'S CHANGE REQUEST:
"${request}"

Classify the change and plan it:
- "content": only text/data changes -> modify ${contentPath} only.
- "page": layout/structure changes to existing page(s)/component(s).
- "new_page": a brand new route -> plan the new page file, and include
  ${contentPath} plus navigation components in filesToModify so the new
  page gets content and becomes reachable.
Rules:
- filesToModify must only contain paths from the existing file list.
- Files under lib/modules/ are PROTECTED hand-written modules: they must
  NEVER appear in filesToModify. If the request requires changing their
  logic, set summary to explain that this needs a manual change instead.
- Keep the plan minimal — touch as few files as possible.
- specUpdate = true when pages/sections/navigation change.

Respond with ONLY this JSON structure:
{
  "kind": "content" | "page" | "new_page",
  "summary": "...",
  "filesToModify": ["..."],
  "newPage": { "route": "/...", "title": "..." } or null,
  "specUpdate": true or false
}`;

  const response = await callClaude({
    model: MODELS.strong,
    system: SYSTEM_PROMPT,
    prompt,
    maxTokens: 2048,
  });

  const plan = parseJsonResponse<EditPlan>(response.text);
  // Hard guard: protected modules never enter the modify list.
  plan.filesToModify = plan.filesToModify.filter((f) => !isProtectedPath(f, state));
  return { plan, usage: response.usage };
}

// ---------- Step 2: apply the edit to one file ----------

export async function applyEditToFile(params: {
  state: ProjectState;
  request: string;
  plan: EditPlan;
  filePath: string;
  isNewFile: boolean;
}): Promise<{ usage: TokenUsage }> {
  const { state, request, plan, filePath, isNewFile } = params;

  if (isProtectedPath(filePath, state)) {
    throw new Error(
      `Refusing to edit protected module: ${filePath}. Protected modules are hand-written.`
    );
  }

  const dir = siteDir(state);

  const currentContent = isNewFile
    ? "(new file — does not exist yet)"
    : await readFile(join(dir, filePath), "utf-8");

  const contentPath = contentFilePath(state);
  const contentTs = filePath === contentPath
    ? ""
    : await readFile(join(dir, ...contentPath.split("/")), "utf-8").catch(() => "");

  const steering = await loadSteering(state.projectType, state.i18n);

  const prompt = `STEERING RULES:
${steering}

DESIGN TOKENS (chosen proposal):
${JSON.stringify(state.chosenProposal, null, 2)}

${contentTs ? `FULL CONTENT FILE (${contentPath}) — source of truth for types and data:
---
${contentTs}
---` : ""}

USER'S CHANGE REQUEST:
"${request}"

EDIT PLAN: ${plan.summary}

FILE TO ${isNewFile ? "CREATE" : "MODIFY"}: ${filePath}
${isNewFile ? "" : `CURRENT CONTENT:
---
${currentContent}
---`}

Your task: return the complete ${isNewFile ? "new" : "updated"} file.
Rules:
- Make ONLY the changes the request requires — preserve everything else.
- Match the existing design system, component usage and code style.
- Never reimplement logic that lives in lib/modules/ — import it.
- The result must pass strict TypeScript checking.

Respond with ONLY this JSON structure:
{ "content": "the full file content" }`;

  const { data: parsed, usage } = await callClaudeJson<{ content: string }>({
    model: MODELS.fast,
    system: SYSTEM_PROMPT,
    prompt,
    maxTokens: 16384,
  });

  const target = join(dir, filePath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, parsed.content, "utf-8");
  return { usage };
}