// coder.ts — The Coder agent.
// Generates the Next.js project file by file from the site spec, the chosen
// design proposal and the steering rules (base + project-type profile).
// Two steps:
//   1. plan: decide the full file list for the project (JSON response)
//   2. generate: produce each file. The response uses a raw marker format,
//      NOT JSON — embedding whole code files in JSON strings makes quote
//      escaping fail on large files.
// Protected modules: hand-written files in output/<project>/modules/ are
// copied into the site verbatim and exposed to the model as import-only
// dependencies — never planned, never generated, never rewritten.

import { readFile, readdir, mkdir, copyFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { callClaude, callClaudeJson, MODELS } from "../core/claudeApi.js";
import type {
  GeneratedFile,
  I18nConfig,
  ProjectState,
  ProjectType,
  ProtectedModule,
  TokenUsage,
} from "../core/types.js";

// Whether a project has more than one configured language.
export function isMultilingual(i18n: I18nConfig): boolean {
  return i18n.locales.length > 1;
}

// Path to the file holding the site's content, relative to the site root.
// Monolingual projects keep the original lib/content.ts convention;
// multilingual projects use content/<primaryCode>.ts (see steering/i18n.md).
export function contentFilePath(state: ProjectState): string {
  return isMultilingual(state.i18n)
    ? `content/${state.i18n.primary}.ts`
    : "lib/content.ts";
}

const SYSTEM_PROMPT = `You are the Coder agent in Wilson, a multi-agent system
that generates modern websites and web applications. You are a senior
Next.js/TypeScript developer. You write clean, production-grade code that
follows the steering rules exactly.`;

export interface FilePlan {
  files: { path: string; purpose: string }[];
}

export async function loadSteering(projectType: ProjectType, i18n?: I18nConfig): Promise<string> {
  const base = await readFile("src/steering/base.md", "utf-8");
  const profile = await readFile(`src/steering/${projectType}.md`, "utf-8");
  if (!i18n || !isMultilingual(i18n)) {
    return `${base}\n\n${profile}`;
  }
  const i18nSteering = await readFile("src/steering/i18n.md", "utf-8");
  const languages = i18n.locales
    .map((l) => `${l.code} (${l.label})${l.code === i18n.primary ? " — primary" : ""}`)
    .join(", ");
  return `${base}\n\n${profile}\n\n${i18nSteering}\n\nLANGUAGES: ${languages}`;
}

// ---------- Protected modules ----------

function modulesDir(state: ProjectState): string {
  return join("output", state.projectName, "modules");
}

async function listFilesRecursive(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath ?? "", e.name));
}

// Extract top-level export lines so the model sees the module's API
// without needing (or being tempted to rewrite) its implementation.
function extractExports(content: string): string {
  const lines = content
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("export "))
    .map((l) => l.replace(/\s*\{\s*$/, "").replace(/\s*=\s*$/, ""));
  return lines.join(" ; ") || "(no top-level exports found)";
}

// Copies output/<project>/modules/** into the site as lib/modules/** and
// returns their paths + API summaries. Call before planning/generation.
export async function copyProtectedModulesIntoSite(
  state: ProjectState
): Promise<ProtectedModule[]> {
  const src = modulesDir(state);
  if (!existsSync(src)) return [];

  const siteDir = join("output", state.projectName, "site");
  const modules: ProtectedModule[] = [];

  for (const abs of await listFilesRecursive(src)) {
    const rel = abs
      .replace(src, "")
      .replaceAll("\\", "/")
      .replace(/^\//, "");
    const sitePath = `lib/modules/${rel}`;
    const target = join(siteDir, sitePath);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(abs, target);
    const content = await readFile(abs, "utf-8");
    modules.push({ path: sitePath, exports: extractExports(content) });
  }
  return modules;
}

// ---------- System-shipped i18n modules ----------

// The locale list + loader is the one part of the i18n module set that is
// project-specific data. It's generated mechanically (no model call) from
// state.i18n so it's always exactly right and never needs the Coder to
// hand-write it.
function renderI18nConfigTs(i18n: I18nConfig): string {
  const localesLiteral = i18n.locales
    .map((l) => `  { code: ${JSON.stringify(l.code)}, label: ${JSON.stringify(l.label)} },`)
    .join("\n");
  const loadCases = i18n.locales
    .map((l) => `    case ${JSON.stringify(l.code)}: return (await import("@/content/${l.code}")).content;`)
    .join("\n");

  return `// config.ts — HAND-WRITTEN PROTECTED MODULE. Do not regenerate.
// Locale list and content loader, generated once from the project's
// language configuration.

export interface Locale {
  code: string;
  label: string;
}

export const LOCALES: Locale[] = [
${localesLiteral}
];

export const PRIMARY_LOCALE = ${JSON.stringify(i18n.primary)};

export type LocaleCode = (typeof LOCALES)[number]["code"];

export function isValidLocale(value: string): value is LocaleCode {
  return LOCALES.some((l) => l.code === value);
}

export function localeParams(): { locale: string }[] {
  return LOCALES.map((l) => ({ locale: l.code }));
}

// Loads content/<locale>.ts. Every locale content file exports the same
// \`content: SiteContent\` shape (see content/${i18n.primary}.ts).
export async function getContent(locale: string) {
  switch (locale) {
${loadCases}
    default: throw new Error(\`Unknown locale: \${locale}\`);
  }
}

// Builds the { [code]: href } map for Metadata.alternates.languages, plus
// x-default pointing at the primary locale. routeWithoutLocale must start
// with "/" (or be "" for the home page), and must NOT include a locale
// segment, e.g. "" or "/about".
export function localeAlternates(routeWithoutLocale: string): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const l of LOCALES) entries[l.code] = \`/\${l.code}\${routeWithoutLocale}\`;
  entries["x-default"] = \`/\${PRIMARY_LOCALE}\${routeWithoutLocale}\`;
  return entries;
}
`;
}

// Writes the i18n module set (config.ts + LocaleSwitcher + middleware) into
// a multilingual project and returns them as protected modules, same shape
// as user-authored ones, so the rest of the pipeline needs no new code path.
// No-op for monolingual projects. Call alongside copyProtectedModulesIntoSite,
// before planning/generation.
export async function copyI18nModulesIntoSite(
  state: ProjectState
): Promise<ProtectedModule[]> {
  if (!isMultilingual(state.i18n)) return [];

  const siteDir = join("output", state.projectName, "site");
  const libDir = join(siteDir, "lib", "modules", "i18n");
  await mkdir(libDir, { recursive: true });

  const configTs = renderI18nConfigTs(state.i18n);
  await writeFile(join(libDir, "config.ts"), configTs, "utf-8");

  await copyFile("src/modules/i18n/LocaleSwitcher.tsx", join(libDir, "LocaleSwitcher.tsx"));
  await copyFile("src/modules/i18n/middleware.ts", join(libDir, "middleware.ts"));
  await copyFile("src/modules/i18n/root-middleware.ts", join(siteDir, "middleware.ts"));

  return [
    { path: "lib/modules/i18n/config.ts", exports: extractExports(configTs) },
    {
      path: "lib/modules/i18n/LocaleSwitcher.tsx",
      exports: extractExports(await readFile("src/modules/i18n/LocaleSwitcher.tsx", "utf-8")),
    },
    {
      path: "lib/modules/i18n/middleware.ts",
      exports: extractExports(await readFile("src/modules/i18n/middleware.ts", "utf-8")),
    },
  ];
}

// ---------- Design reference assets (kept logo) ----------

export interface ReferenceAssets {
  logoPublicPath: string | null; // e.g. "/logo.svg", relative to the site's public/ dir
}

// Copies the kept reference logo image (if the user chose to keep the logo
// and the analyzer found a likely-logo <img> asset) into the site's
// public/ directory verbatim, same "never let the model regenerate it"
// principle as protected modules. No-op when there's no reference, the
// logo is marked "design new", or no image asset was found.
export async function copyReferenceAssetsIntoSite(state: ProjectState): Promise<ReferenceAssets> {
  const ref = state.htmlReference;
  if (!ref || ref.choices.logo !== "keep") return { logoPublicPath: null };

  const logoImage = ref.analysis.images.find((img) => img.likelyLogo) ?? ref.analysis.images[0];
  if (!logoImage || !existsSync(logoImage.path)) return { logoPublicPath: null };

  const siteDir = join("output", state.projectName, "site");
  const publicDir = join(siteDir, "public");
  await mkdir(publicDir, { recursive: true });

  const filename = basename(logoImage.path);
  await copyFile(logoImage.path, join(publicDir, filename));

  return { logoPublicPath: `/${filename}` };
}

// Prompt section describing the locked-in reference constraints (motifs to
// incorporate, logo asset to reuse) that both planFiles and generateFile
// need to respect.
function referenceConstraintsSection(state: ProjectState, assets: ReferenceAssets): string {
  const ref = state.htmlReference;
  if (!ref) return "";
  const parts: string[] = [];

  if (ref.choices.motifs === "keep" && ref.analysis.motifs.length > 0) {
    parts.push(
      `- Recurring visual motifs from the design reference (MUST incorporate these): ${ref.analysis.motifs.join(", ")}.`
    );
  }

  if (ref.choices.logo === "keep") {
    if (assets.logoPublicPath) {
      parts.push(
        `- A logo asset from the design reference is already in public${assets.logoPublicPath} — use it exactly as-is (e.g. an <Image>/<img> with src="${assets.logoPublicPath}") wherever the logo appears. Do NOT design or generate a new logo/wordmark.`
      );
    } else {
      parts.push(
        `- The design reference's logo image could not be reused as a file. Recreate it as a text/wordmark based on this description, do not invent a different design: "${ref.analysis.logo.description}".`
      );
    }
  }

  if (parts.length === 0) return "";
  return `\nDESIGN REFERENCE CONSTRAINTS (from the locked-in reference choices):\n${parts.join("\n")}\n`;
}

function protectedModulesSection(modules: ProtectedModule[]): string {
  if (modules.length === 0) return "";
  const list = modules
    .map((m) => `- ${m.path}\n    API: ${m.exports}`)
    .join("\n");
  return `\nPROTECTED MODULES (hand-written, already present in the project):
${list}
Rules for protected modules:
- NEVER include them in a file plan. NEVER generate or rewrite them.
- Import from them using the exact exported names shown above.
- All domain calculations they cover MUST go through them — do not
  reimplement their logic elsewhere.\n`;
}

// ---------- Step 1: plan the file list ----------

export async function planFiles(
  state: ProjectState,
  protectedModules: ProtectedModule[],
  referenceAssets: ReferenceAssets = { logoPublicPath: null }
): Promise<{ plan: FilePlan; usage: TokenUsage }> {
  if (!state.siteSpec || !state.chosenProposal) {
    throw new Error("Cannot run Coder: spec or design proposal missing.");
  }
  const steering = await loadSteering(state.projectType, state.i18n);
  const multilingual = isMultilingual(state.i18n);

  const prompt = `STEERING RULES:
${steering}

SITE SPEC:
${JSON.stringify(state.siteSpec, null, 2)}

DESIGN TOKENS (chosen proposal):
${JSON.stringify(state.chosenProposal, null, 2)}
${protectedModulesSection(protectedModules)}${referenceConstraintsSection(state, referenceAssets)}
Your task: plan the complete file list for this Next.js 15 project.
- Include every page route from the spec, layout, globals.css,
  shared components, and config files
  (package.json, tsconfig.json, next.config.ts, postcss.config.mjs).
- Follow the project layout rules of the active profile (site: content
  in ${contentFilePath(state)}; webapp: lib/supabase.ts, lib/types.ts,
  manifest, supabase-schema.sql, .env.local.example).${multilingual ? `
- This project is multilingual — follow the i18n addendum in the steering
  rules exactly: routes under app/[locale]/..., content only for the
  primary language (${state.i18n.primary}), no middleware.ts or
  lib/modules/i18n/* (already provided).` : ""}
- Order matters: config first, then globals.css, then lib files,
  then components, then layout, then pages. Files may only import from
  files earlier in the list (protected modules are always importable).
- Keep the component count sensible — reuse over proliferation.
- Keep every "purpose" to ONE short sentence without quote characters.

Respond with ONLY this JSON structure (no markdown fences, no prose):
{ "files": [ { "path": "package.json", "purpose": "..." } ] }`;

  const response = await callClaudeJson<FilePlan>({
    model: MODELS.fast,
    system: SYSTEM_PROMPT,
    prompt,
    maxTokens: 8192,
  });

  const plan = response.data;
  // Hard guard: even if the model ignores the rule, protected modules
  // never enter the plan. middleware.ts is also always system-provided for
  // multilingual projects (it re-exports the protected i18n middleware), and
  // non-primary content files are produced by the translation pass, not by
  // planning/generation.
  const extraContentPaths = multilingual
    ? state.i18n.locales
        .filter((l) => l.code !== state.i18n.primary)
        .map((l) => `content/${l.code}.ts`)
    : [];
  plan.files = plan.files.filter(
    (f) =>
      !protectedModules.some((m) => m.path === f.path) &&
      !(multilingual && f.path === "middleware.ts") &&
      !extraContentPaths.includes(f.path)
  );
  return { plan, usage: response.usage };
}

// ---------- Step 2: generate one file (raw marker protocol, no JSON) ----------

const EXPORTS_MARKER = "===EXPORTS===";
const FILE_MARKER = "===FILE===";
const END_MARKER = "===END===";

function parseMarkerResponse(text: string): { content: string; exports: string } {
  const exportsIdx = text.indexOf(EXPORTS_MARKER);
  const fileIdx = text.indexOf(FILE_MARKER);
  if (exportsIdx === -1 || fileIdx === -1 || fileIdx < exportsIdx) {
    throw new Error("Response is missing the ===EXPORTS===/===FILE=== markers.");
  }
  const exports = text
    .slice(exportsIdx + EXPORTS_MARKER.length, fileIdx)
    .trim();
  let content = text.slice(fileIdx + FILE_MARKER.length);
  const endIdx = content.lastIndexOf(END_MARKER);
  if (endIdx === -1) {
    throw new Error("Response is missing the ===END=== marker (likely truncated).");
  }
  content = content.slice(0, endIdx);
  // Strip one leading newline after the marker and any stray fences.
  content = content.replace(/^\r?\n/, "").replace(/^```[a-z]*\r?\n/, "").replace(/\r?\n```\s*$/, "");
  if (content.trim().length === 0) {
    throw new Error("Empty file content between markers.");
  }
  return { content, exports };
}

export async function generateFile(params: {
  state: ProjectState;
  filePath: string;
  filePurpose: string;
  generatedSoFar: { path: string; exports: string }[];
  protectedModules: ProtectedModule[];
  referenceAssets?: ReferenceAssets;
}): Promise<{ file: GeneratedFile; exports: string; usage: TokenUsage }> {
  const {
    state,
    filePath,
    filePurpose,
    generatedSoFar,
    protectedModules,
    referenceAssets = { logoPublicPath: null },
  } = params;
  const steering = await loadSteering(state.projectType, state.i18n);

  // If the content file has already been generated, include its FULL
  // content. One-line export summaries proved insufficient for a large
  // content file — pages drifted from the real types (181 type errors in
  // the first run). Path depends on i18n: lib/content.ts (monolingual) or
  // content/<primaryCode>.ts (multilingual, see steering/i18n.md).
  const contentPath = contentFilePath(state);
  let contentFileSection = "";
  const contentGenerated = generatedSoFar.some((f) => f.path === contentPath);
  if (contentGenerated && filePath !== contentPath) {
    const contentTs = await readFile(
      join("output", state.projectName, "site", ...contentPath.split("/")),
      "utf-8"
    );
    contentFileSection = `\nFULL CONTENT FILE (${contentPath}) — source of truth.
Use these EXACT types, field names and exports:
---
${contentTs}
---\n`;
  }

  const importable = [
    ...protectedModules.map((m) => ({ path: m.path, exports: m.exports })),
    ...generatedSoFar,
  ];
  const soFarText = importable
    .map((f) => `- ${f.path}: ${f.exports}`)
    .join("\n") || "(none yet)";

  const basePrompt = `STEERING RULES:
${steering}

SITE SPEC:
${JSON.stringify(state.siteSpec, null, 2)}

DESIGN TOKENS (chosen proposal):
${JSON.stringify(state.chosenProposal, null, 2)}
${protectedModulesSection(protectedModules)}${referenceConstraintsSection(state, referenceAssets)}
FILES ALREADY PRESENT (path: exports) — you may import ONLY from these:
${soFarText}
${contentFileSection}

Your task: generate the complete content of ONE file.
File path: ${filePath}
File purpose: ${filePurpose}

Rules:
- Follow the steering rules exactly, especially responsive design and
  design tokens.
- The file must be complete and valid — no TODOs, no placeholders.
- Imports must reference only files listed above (plus npm packages
  declared in package.json).

RESPONSE FORMAT — exactly this, nothing else. Do NOT use JSON. Do NOT
use markdown fences. Write the file content RAW between the markers:
${EXPORTS_MARKER}
<one line: what this file exports, names + brief signatures>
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
Respond again following the marker format EXACTLY: ${EXPORTS_MARKER}, one
exports line, ${FILE_MARKER}, the raw complete file, ${END_MARKER}.`;

    let response = await callClaude({
      model: MODELS.fast,
      system: SYSTEM_PROMPT,
      prompt,
      maxTokens: 32768,
    });
    usage.inputTokens += response.usage.inputTokens;
    usage.outputTokens += response.usage.outputTokens;
    let full = response.text;

    // Continuation: when output stops because it hit the token cap, ask the
    // model to continue from where it left off instead of restarting.
    let continuations = 0;
    while (response.stopReason === "max_tokens" && continuations < 4) {
      continuations++;
      console.log(`\n[coder] Output hit the token cap — continuing (part ${continuations + 1})...`);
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
      const parsed = parseMarkerResponse(full);
      return {
        file: { path: filePath, content: parsed.content },
        exports: parsed.exports,
        usage,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastError = `${msg} [stopReason=${response.stopReason}] [response tail: ...${full.slice(-160).replaceAll("\n", "\\n")}]`;
      console.log(`\n[coder] Bad response (attempt ${attempt}/${attempts}): ${lastError}`);
    }
  }
  throw new Error(`generateFile failed for ${filePath} after ${attempts} attempts: ${lastError}`);
}