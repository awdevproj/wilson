// wilson.ts — Orchestrator and entry point for the Wilson system.
// Phases: designer -> spec -> coder -> verifier.
// Each phase reads state.json, works, advances currentPhase, saves.

import * as readline from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { captureScreenshots } from "./core/screenshot.js";
import type { CapturedSite } from "./core/screenshot.js";
import { captureHtmlReference } from "./core/htmlReference.js";
import { generateQuestions, generateProposals } from "./agents/designer.js";
import { analyzeReference } from "./agents/referenceAnalyzer.js";
import { writePreviews, openPreviews } from "./agents/preview.js";
import { generateSpec } from "./agents/spec.js";
import {
  planFiles,
  copyReferenceAssetsIntoSite,
  generateFile,
  copyProtectedModulesIntoSite,
  copyI18nModulesIntoSite,
  contentFilePath,
  isMultilingual,
} from "./agents/coder.js";
import { runTypeCheck, fixFile } from "./agents/verifier.js";
import { planEdit, applyEditToFile } from "./agents/editor.js";
import { translateContentFile } from "./agents/translator.js";
import { readdir } from "node:fs/promises";
import type {
  DesignProposal,
  HtmlReference,
  I18nConfig,
  LocaleConfig,
  ProjectState,
  ProjectType,
  ReferenceAnalysis,
  ReferenceChoices,
  ReferenceDecision,
} from "./core/types.js";

const rl = readline.createInterface({ input: stdin, output: stdout });

async function ask(question: string): Promise<string> {
  const answer = await rl.question(`${question}\n> `);
  return answer.trim();
}

// Multi-line-safe input: rl.question() resolves on the FIRST newline, so a
// pasted multi-paragraph block leaves its remaining lines sitting in
// readline's queue — they get delivered to whichever rl.question() call is
// registered next, silently "eating" the following prompts' answers.
// This instead attaches its own 'line' listener and waits for a short idle
// gap after the last line before resolving. A normal single-line answer
// still submits on Enter (idle gap starts only after the first line, so a
// slow typist is never cut off mid-answer) — a fast-arriving pasted block
// is captured as one joined multi-line string.
async function askMultiline(question: string, idleMs = 200): Promise<string> {
  process.stdout.write(`${question}\n(multi-line paste supported)\n> `);
  return new Promise((resolve) => {
    const lines: string[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onLine = (line: string) => {
      lines.push(line);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        rl.off("line", onLine);
        resolve(lines.join("\n").trim());
      }, idleMs);
    };
    rl.on("line", onLine);
  });
}

function statePath(projectName: string): string {
  return `output/${projectName}/state.json`;
}

async function saveState(state: ProjectState): Promise<void> {
  await mkdir(`output/${state.projectName}`, { recursive: true });
  await writeFile(statePath(state.projectName), JSON.stringify(state, null, 2), "utf-8");
  console.log(`\nCheckpoint saved: ${statePath(state.projectName)} (phase: ${state.currentPhase})`);
}

async function loadState(projectName: string): Promise<ProjectState> {
  const raw = await readFile(statePath(projectName), "utf-8");
  const state = JSON.parse(raw) as ProjectState;
  // Backward compatibility: projects created before project types existed
  // were all marketing/portfolio sites.
  if (!state.projectType) {
    state.projectType = "site";
  }
  // Backward compatibility: projects created before i18n existed are
  // single-language English sites, with no [locale] segment.
  if (!state.i18n) {
    state.i18n = { primary: "en", locales: [{ code: "en", label: "English" }] };
  }
  // Backward compatibility: projects created before refine existed have no
  // stored analysis text — refine still works, just without that grounding.
  if (state.designAnalysis === undefined) {
    state.designAnalysis = "";
  }
  // Backward compatibility: projects created before HTML reference intake existed.
  if (state.htmlReference === undefined) {
    state.htmlReference = null;
  }
  return state;
}

// ---------- Language configuration (shared by onboarding and "add a language") ----------

const LOCALE_CODE_RE = /^([a-zA-Z]{2,3})(-[a-zA-Z]{2,4})?$/;

// Loose BCP-47-ish validation — no whitelist, so any language can be added
// later without a code change. Normalizes casing: "en-us" -> "en-US".
function normalizeLocaleCode(raw: string): string | null {
  const m = raw.trim().match(LOCALE_CODE_RE);
  if (!m) return null;
  const lang = m[1]!.toLowerCase();
  const region = m[2] ? "-" + m[2].slice(1).toUpperCase() : "";
  return `${lang}${region}`;
}

// Autonym (the language's name for itself, e.g. "sv" -> "svenska") via the
// platform's own locale data — works for any valid code without a static
// name table, so newly added languages get a real label for free.
function localeLabel(code: string): string {
  try {
    const name = new Intl.DisplayNames([code], { type: "language" }).of(code);
    if (name && name.toLowerCase() !== code.toLowerCase()) {
      return name.charAt(0).toUpperCase() + name.slice(1);
    }
  } catch {
    // Unsupported/unrecognized code — fall through to the raw code.
  }
  return code.toUpperCase();
}

async function askLanguages(): Promise<I18nConfig> {
  let primary: string | null = null;
  while (primary === null) {
    const raw = await ask("Primary language of the site? (language code, e.g. en, sv):");
    primary = normalizeLocaleCode(raw);
    if (primary === null) {
      console.log(`Invalid language code: "${raw}". Use a 2-3 letter code, optionally with a region, e.g. "en" or "en-US".`);
    }
  }

  const extraRaw = await ask(
    "Additional languages? (comma-separated codes, e.g. sv, de — empty for a single-language site, more can be added later):"
  );
  const extras: string[] = [];
  for (const part of extraRaw.split(",").map((s) => s.trim()).filter(Boolean)) {
    const code = normalizeLocaleCode(part);
    if (code === null) {
      console.log(`Skipping invalid language code: "${part}".`);
      continue;
    }
    if (code === primary || extras.includes(code)) continue;
    extras.push(code);
  }

  const locales: LocaleConfig[] = [
    { code: primary, label: localeLabel(primary) },
    ...extras.map((code) => ({ code, label: localeLabel(code) })),
  ];

  if (locales.length > 1) {
    console.log(`[Designer] Languages: ${locales.map((l) => `${l.label} (${l.code})`).join(", ")}\n`);
  }

  return { primary, locales };
}

// ---------- Design reference (local HTML file) ----------

// 24-bit color background swatch, falls back to just the hex text on
// terminals that ignore truecolor escapes — never breaks output either way.
function hexSwatch(hex: string): string {
  const m = hex.replace("#", "");
  if (m.length !== 6) return "";
  const r = Number.parseInt(m.slice(0, 2), 16);
  const g = Number.parseInt(m.slice(2, 4), 16);
  const b = Number.parseInt(m.slice(4, 6), 16);
  if ([r, g, b].some(Number.isNaN)) return "";
  return `\x1b[48;2;${r};${g};${b}m  \x1b[0m`;
}

function printReferenceAnalysis(analysis: ReferenceAnalysis): void {
  console.log("\n[Reference] Design analysis:");
  console.log(`  ${analysis.summary}\n`);

  console.log("  Palette:");
  for (const c of analysis.palette) {
    console.log(`    ${hexSwatch(c.hex)} ${c.hex}  ${c.role} — ${c.description}`);
  }

  console.log(`\n  Typography: heading = ${analysis.typography.headingFont}, body = ${analysis.typography.bodyFont}`);
  console.log(`    ${analysis.typography.notes}`);

  console.log("\n  Recurring motifs:");
  for (const m of analysis.motifs) console.log(`    - ${m}`);

  console.log(`\n  Logo: ${analysis.logo.found ? analysis.logo.description : "not clearly detected"}`);
  if (analysis.images.length > 0) {
    console.log("  Local image assets found:");
    for (const img of analysis.images) {
      console.log(`    - ${img.path}${img.likelyLogo ? "  (likely logo)" : ""}`);
    }
  }
  console.log("");
}

async function askReferenceChoice(label: string, hint: string): Promise<ReferenceDecision> {
  for (;;) {
    const answer = (
      await ask(`${label} — keep from the reference, or let Wilson design new? (k/n) [${hint}]`)
    ).toLowerCase();
    if (answer === "k") return "keep";
    if (answer === "n") return "new";
    console.log(`Invalid choice: "${answer}". Answer k (keep) or n (new).`);
  }
}

async function askReferenceChoices(analysis: ReferenceAnalysis): Promise<ReferenceChoices> {
  console.log(
    "For each, keep from the reference or let Wilson design new — mix freely, e.g. keep logo + colors, new structure:\n"
  );
  const colors = await askReferenceChoice("Color palette", `${analysis.palette.length} colors found`);
  const logo = await askReferenceChoice(
    "Logo",
    analysis.logo.found ? "found" : "not clearly detected"
  );
  const typography = await askReferenceChoice(
    "Typography",
    `${analysis.typography.headingFont} / ${analysis.typography.bodyFont}`
  );
  const motifs = await askReferenceChoice("Recurring motifs & layout", `${analysis.motifs.length} motifs found`);
  return { colors, logo, typography, motifs };
}

// Asks for an optional local HTML reference file, analyzes it and asks the
// keep/redesign questions. Returns null if no file was given or it wasn't
// found.
async function captureLocalReference(): Promise<HtmlReference | null> {
  const raw = await ask("Local HTML reference file (path, or empty):");
  if (!raw) return null;

  if (!existsSync(raw)) {
    console.log(`[Reference] File not found: "${raw}" — skipping.`);
    return null;
  }

  console.log("\n[Reference] Analyzing local HTML reference...");
  const capture = await captureHtmlReference(raw);
  const { analysis } = await analyzeReference(capture);
  printReferenceAnalysis(analysis);
  const choices = await askReferenceChoices(analysis);

  return { filePath: resolve(raw), analysis, choices };
}

// Builds the images list the Designer sees: screenshots of the reference
// URLs plus (if present) a fresh screenshot of the local HTML reference.
// Re-screenshotting the local file is cheap (headless, local, near-instant)
// and keeps this the single source of truth for "sites" — used both at
// initial creation and when rebuilding on resume (screenshots aren't
// persisted in state.json).
async function buildInitialSites(
  referenceUrls: string[],
  htmlReference: HtmlReference | null
): Promise<CapturedSite[]> {
  const sites = referenceUrls.length > 0 ? await captureScreenshots(referenceUrls) : [];
  if (htmlReference) {
    try {
      const capture = await captureHtmlReference(htmlReference.filePath);
      sites.push({ url: `local reference: ${htmlReference.filePath}`, image: capture.image });
    } catch (err) {
      console.log(
        `[Reference] Could not re-capture the local reference screenshot: ${err instanceof Error ? err.message : err}`
      );
    }
  }
  return sites;
}

// ---------- Design choice (shared by Designer phase and resume) ----------

function logProposals(proposals: DesignProposal[]): void {
  for (const [i, p] of proposals.entries()) {
    console.log(`=== Proposal ${i + 1}: ${p.name} ===`);
    console.log(p.description);
    console.log("");
  }
}

// Choose a proposal, or refine (r) to get a new set grounded in free-text
// feedback and optionally more references, looping until one is chosen (or,
// if allowed, deferred with 0). Shared by initial creation and resume.
async function runProposalChoiceLoop(params: {
  projectName: string;
  brief: string;
  moodWords: string[];
  designAnswers: Record<string, string>;
  designAnalysis: string;
  referenceUrls: string[];
  sites: CapturedSite[];
  htmlReference: HtmlReference | null;
  proposals: DesignProposal[];
  allowDecideLater: boolean;
}): Promise<{ chosenProposal: DesignProposal | null; proposals: DesignProposal[]; referenceUrls: string[] }> {
  const { projectName, brief, moodWords, designAnswers, designAnalysis, htmlReference, allowDecideLater } = params;
  let proposals = params.proposals;
  let referenceUrls = params.referenceUrls;
  let sites = params.sites;

  for (;;) {
    console.log("[Designer] Writing visual previews...");
    const previewPaths = await writePreviews(projectName, proposals);
    openPreviews(previewPaths);
    console.log(`[Designer] ${previewPaths.length} previews opened in your browser.\n`);

    const suffix = allowDecideLater ? ", 0 to decide later," : "";
    const choice = await ask(
      `Choose a proposal (1-${proposals.length})${suffix} or r to refine — see the browser previews:`
    );

    if (choice.toLowerCase() === "r") {
      const feedback = await askMultiline("What would you like to change about these proposals?");
      const newUrlsRaw = await ask("New reference URLs to add? (comma-separated, or empty):");
      const newUrls = newUrlsRaw ? newUrlsRaw.split(",").map((u) => u.trim()).filter(Boolean) : [];
      if (newUrls.length > 0) {
        console.log("[Designer] Capturing new reference sites...");
        const newSites = await captureScreenshots(newUrls);
        sites = [...sites, ...newSites];
        referenceUrls = [...referenceUrls, ...newUrls];
      }

      console.log("[Designer] Generating refined proposals...\n");
      const result = await generateProposals({
        brief,
        moodWords,
        sites,
        analysis: designAnalysis,
        answers: designAnswers,
        previousProposals: proposals,
        refinementFeedback: feedback,
        htmlReference,
      });
      proposals = result.proposals;
      logProposals(proposals);
      continue;
    }

    if (allowDecideLater && choice === "0") {
      return { chosenProposal: null, proposals, referenceUrls };
    }

    const n = Number.parseInt(choice, 10);
    const chosen = proposals[n - 1] ?? null;
    if (chosen === null) {
      console.log(`Invalid choice: "${choice}". Try again.`);
      continue;
    }
    return { chosenProposal: chosen, proposals, referenceUrls };
  }
}

// ---------- Phase: Designer ----------

async function runDesignerPhase(projectName: string): Promise<ProjectState> {
  let projectType: ProjectType | null = null;
  while (projectType === null) {
    const t = await ask("Project type? (1 = site: marketing/portfolio / 2 = webapp: data-driven app with login):");
    if (t === "1") projectType = "site";
    else if (t === "2") projectType = "webapp";
    else console.log(`Invalid choice: "${t}". Answer 1 or 2.`);
  }

  const i18n = await askLanguages();

  const brief = await askMultiline("Describe the project (purpose, content, who it is for):");
  const urlsRaw = await ask("Reference URLs (comma-separated, or empty):");
  const referenceUrls = urlsRaw ? urlsRaw.split(",").map((u) => u.trim()).filter(Boolean) : [];

  const htmlReference = await captureLocalReference();

  const moodRaw = await ask("Mood/character keywords (comma-separated, or empty):");
  const moodWords = moodRaw ? moodRaw.split(",").map((w) => w.trim()).filter(Boolean) : [];

  console.log("\n[Designer] Capturing reference sites...");
  const sites = await buildInitialSites(referenceUrls, htmlReference);
  console.log(`[Designer] ${sites.length} screenshot(s) captured.\n`);

  console.log("[Designer] Analyzing and preparing the design interview...\n");
  const interview = await generateQuestions({ brief, moodWords, sites, htmlReference });

  console.log(`--- Designer's analysis ---\n${interview.analysis}\n`);
  console.log(`--- Design interview (${interview.questions.length} questions) ---\n`);

  const designAnswers: Record<string, string> = {};
  for (const [i, q] of interview.questions.entries()) {
    console.log(`(${i + 1}/${interview.questions.length}) [${q.why}]`);
    designAnswers[q.id] = await ask(q.question);
    console.log("");
  }

  console.log("[Designer] Generating design proposals...\n");
  const result = await generateProposals({
    brief, moodWords, sites,
    analysis: interview.analysis,
    answers: designAnswers,
    htmlReference,
  });

  logProposals(result.proposals);

  const choice = await runProposalChoiceLoop({
    projectName,
    brief,
    moodWords,
    designAnswers,
    designAnalysis: interview.analysis,
    referenceUrls,
    sites,
    htmlReference,
    proposals: result.proposals,
    allowDecideLater: true,
  });

  return {
    projectName,
    projectType,
    i18n,
    createdAt: new Date().toISOString(),
    brief,
    referenceUrls: choice.referenceUrls,
    moodWords,
    designAnswers,
    designAnalysis: interview.analysis,
    htmlReference,
    proposals: choice.proposals,
    chosenProposal: choice.chosenProposal,
    siteSpec: null,
    currentPhase: choice.chosenProposal ? "spec" : "designer",
  };
}

// ---------- Phase: Spec ----------

async function runSpecPhase(state: ProjectState): Promise<ProjectState> {
  console.log("\n[Spec] Generating site specification...\n");
  const result = await generateSpec(state);
  const spec = result.siteSpec;

  console.log(`=== Site spec: ${spec.siteName} ===`);
  console.log(`Tagline: ${spec.tagline}`);
  console.log(`Navigation: ${spec.navigation.join("  |  ")}\n`);

  for (const page of spec.pages) {
    console.log(`--- ${page.route}  (${page.title}) ---`);
    console.log(`    ${page.purpose}`);
    for (const section of page.sections) {
      console.log(`    * ${section.title}: ${section.contentOutline.slice(0, 100)}...`);
    }
    console.log("");
  }

  const approve = await ask("Approve this spec? (y = continue to Coder / n = stay in spec phase):");

  return {
    ...state,
    siteSpec: spec,
    currentPhase: approve.toLowerCase() === "y" ? "coder" : "spec",
  };
}

// ---------- Phase: Coder ----------

interface CoderProgress {
  planFiles: { path: string; purpose: string }[];
  generated: { path: string; exports: string }[];
  translated: string[]; // locale codes already translated this run
}

function coderProgressPath(state: ProjectState): string {
  return join("output", state.projectName, "coder-progress.json");
}

async function runCoderPhase(state: ProjectState): Promise<ProjectState> {
  console.log("\n[Coder] Copying protected modules (if any)...");
  const protectedModules = [
    ...(await copyProtectedModulesIntoSite(state)),
    ...(await copyI18nModulesIntoSite(state)),
  ];
  if (protectedModules.length > 0) {
    console.log(`[Coder] ${protectedModules.length} protected module(s):`);
    for (const m of protectedModules) console.log(`  - ${m.path}`);
  } else {
    console.log("[Coder] No protected modules found.");
  }

  const referenceAssets = await copyReferenceAssetsIntoSite(state);
  if (referenceAssets.logoPublicPath) {
    console.log(`[Coder] Reusing kept reference logo: public${referenceAssets.logoPublicPath}`);
  }

  // Progress checkpoint: reuse the plan and already-generated files on
  // resume instead of re-planning and re-paying for finished work.
  const progressFile = coderProgressPath(state);
  let progress: CoderProgress;

  if (existsSync(progressFile)) {
    progress = JSON.parse(await readFile(progressFile, "utf-8")) as CoderProgress;
    progress.translated ??= []; // backward compat with progress files saved before translation existed
    console.log(`\n[Coder] Resuming: ${progress.generated.length}/${progress.planFiles.length} files already done.`);
  } else {
    console.log("\n[Coder] Planning file list...\n");
    const { plan } = await planFiles(state, protectedModules, referenceAssets);
    progress = { planFiles: plan.files, generated: [], translated: [] };
    await writeFile(progressFile, JSON.stringify(progress, null, 2), "utf-8");
  }

  console.log(`[Coder] ${progress.planFiles.length} files planned:`);
  for (const f of progress.planFiles) {
    const done = progress.generated.some((g) => g.path === f.path);
    console.log(`  ${done ? "✓" : "-"} ${f.path}`);
  }
  console.log("");

  const siteDir = join("output", state.projectName, "site");
  let totalIn = 0;
  let totalOut = 0;

  for (const [i, f] of progress.planFiles.entries()) {
    if (progress.generated.some((g) => g.path === f.path)) continue;

    const started = Date.now();
    process.stdout.write(`[Coder] (${i + 1}/${progress.planFiles.length}) ${f.path} ... `);

    const result = await generateFile({
      state,
      filePath: f.path,
      filePurpose: f.purpose,
      generatedSoFar: progress.generated,
      protectedModules,
      referenceAssets,
    });

    const target = join(siteDir, result.file.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, result.file.content, "utf-8");

    progress.generated.push({ path: f.path, exports: result.exports });
    await writeFile(progressFile, JSON.stringify(progress, null, 2), "utf-8");

    totalIn += result.usage.inputTokens;
    totalOut += result.usage.outputTokens;

    const seconds = ((Date.now() - started) / 1000).toFixed(0);
    console.log(`done (${seconds}s, ${result.usage.outputTokens} tokens out)`);
  }

  // Translation pass: primary-language content is done, now translate it
  // into every other configured language, one file per locale.
  let i18n = state.i18n;
  if (isMultilingual(i18n)) {
    const primaryLocale = i18n.locales.find((l) => l.code === i18n.primary)!;
    const extraLocales = i18n.locales.filter((l) => l.code !== i18n.primary);
    const primaryContentTs = await readFile(join(siteDir, ...contentFilePath(state).split("/")), "utf-8");

    console.log("");
    for (const [i, locale] of extraLocales.entries()) {
      if (progress.translated.includes(locale.code)) continue;

      const started = Date.now();
      process.stdout.write(`[Coder] Translating content -> ${locale.label} (${locale.code}) (${i + 1}/${extraLocales.length}) ... `);

      const result = await translateContentFile({ primaryContentTs, primaryLocale, targetLocale: locale });
      const target = join(siteDir, result.file.path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, result.file.content, "utf-8");

      progress.translated.push(locale.code);
      await writeFile(progressFile, JSON.stringify(progress, null, 2), "utf-8");

      totalIn += result.usage.inputTokens;
      totalOut += result.usage.outputTokens;

      const seconds = ((Date.now() - started) / 1000).toFixed(0);
      console.log(`done (${seconds}s, ${result.usage.outputTokens} tokens out)`);
    }

    i18n = {
      ...i18n,
      locales: i18n.locales.map((l) => (l.code === i18n.primary ? l : { ...l, stale: false })),
    };
  }

  await rm(progressFile, { force: true });
  console.log(`\n[Coder] Project written to ${siteDir}`);
  console.log(`[Coder] Total tokens this run: ${totalIn} in / ${totalOut} out`);

  return { ...state, i18n, currentPhase: "verifier" };
}
// ---------- Phase: Verifier ----------

async function runVerifierPhase(state: ProjectState): Promise<ProjectState> {
  const siteDir = join("output", state.projectName, "site");
  const MAX_ROUNDS = 3;

  for (let round = 1; round <= MAX_ROUNDS; round++) {
    console.log(`\n[Verifier] Round ${round}/${MAX_ROUNDS}: running type check...`);
    const result = await runTypeCheck(siteDir);

    if (result.success) {
      console.log("[Verifier] Type check passed. Project is clean.");
      return { ...state, currentPhase: "done" };
    }

    console.log(`[Verifier] ${result.errorCount} error(s) in ${result.errorsByFile.size} file(s).`);

    for (const [file, errors] of result.errorsByFile) {
      // Never let the Verifier "fix" a protected module (including the
      // system-provided root middleware.ts on multilingual projects).
      const normalized = file.replaceAll("\\", "/");
      if (
        normalized.startsWith("lib/modules/") ||
        (isMultilingual(state.i18n) && normalized === "middleware.ts")
      ) {
        console.log(`[Verifier] Skipping protected module ${file} — fix callers instead.`);
        continue;
      }
      process.stdout.write(`[Verifier] Fixing ${file} (${errors.length} errors) ... `);
      const started = Date.now();
      await fixFile({ siteDir, filePath: file, errors, contentPath: contentFilePath(state) });
      console.log(`done (${((Date.now() - started) / 1000).toFixed(0)}s)`);
    }
  }

  console.log(`\n[Verifier] Still failing after ${MAX_ROUNDS} rounds — manual review needed.`);
  return state; // stays in verifier phase
}

// ---------- Phase: Edit (for finished sites) ----------

async function listSiteFiles(state: ProjectState): Promise<string[]> {
  const dir = join("output", state.projectName, "site");
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath ?? "", e.name)
      .replace(dir, "")
      .replaceAll("\\", "/")
      .replace(/^\//, ""))
    .filter((p) =>
      !p.startsWith("node_modules") &&
      !p.startsWith(".next") &&
      !p.startsWith(".git") &&
      (p.endsWith(".ts") || p.endsWith(".tsx") || p.endsWith(".css") || p.endsWith(".json"))
    );
}

async function runEditPhase(state: ProjectState): Promise<ProjectState> {
  const request = await ask("Describe the change you want (or 'q' to quit):");
  if (request.toLowerCase() === "q") return state;

  console.log("\n[Editor] Analyzing the request...");
  const fileList = await listSiteFiles(state);
  const { plan } = await planEdit({ state, request, fileList });

  console.log(`[Editor] Plan (${plan.kind}): ${plan.summary}`);
  if (plan.newPage) console.log(`[Editor] New page: ${plan.newPage.route} (${plan.newPage.title})`);
  console.log(`[Editor] Files to modify: ${plan.filesToModify.join(", ") || "(none)"}`);

  const approve = await ask("Proceed? (y/n):");
  if (approve.toLowerCase() !== "y") return state;

  const multilingual = isMultilingual(state.i18n);

  // New page first (so nav/content edits can reference it), then modifications.
  if (plan.kind === "new_page" && plan.newPage) {
    const newPagePath = multilingual
      ? `app/[locale]${plan.newPage.route}/page.tsx`
      : `app${plan.newPage.route}/page.tsx`;
    process.stdout.write(`[Editor] Creating ${newPagePath} ... `);
    await applyEditToFile({ state, request, plan, filePath: newPagePath, isNewFile: true });
    console.log("done");
  }

  for (const filePath of plan.filesToModify) {
    process.stdout.write(`[Editor] Updating ${filePath} ... `);
    await applyEditToFile({ state, request, plan, filePath, isNewFile: false });
    console.log("done");
  }

  // Content edits only touch the primary-language file (see
  // askLanguages/translateContentFile) — flag the other languages as
  // out of date instead of silently leaving them behind. Re-translate via
  // the "language management" menu.
  let i18n = state.i18n;
  if (multilingual && plan.filesToModify.includes(contentFilePath(state))) {
    i18n = {
      ...i18n,
      locales: i18n.locales.map((l) => (l.code === i18n.primary ? l : { ...l, stale: true })),
    };
    console.log(
      `[Editor] Content changed — ${i18n.locales.filter((l) => l.stale).map((l) => l.label).join(", ")} translation(s) now out of date. Use "l" from the main menu to re-translate.`
    );
  }

  console.log("\n[Editor] Edit applied. Running Verifier...");
  return runVerifierPhase({ ...state, i18n, currentPhase: "verifier" });
}

// ---------- Phase: Language management (multilingual projects, "done" state) ----------

async function translateStaleLocales(state: ProjectState): Promise<ProjectState> {
  const stale = state.i18n.locales.filter((l) => l.code !== state.i18n.primary && l.stale);
  if (stale.length === 0) {
    console.log("[Language] Nothing to translate — all languages are up to date.");
    return state;
  }

  const siteDir = join("output", state.projectName, "site");
  const primaryContentTs = await readFile(join(siteDir, ...contentFilePath(state).split("/")), "utf-8");
  const primaryLocale = state.i18n.locales.find((l) => l.code === state.i18n.primary)!;

  let locales = state.i18n.locales;
  for (const [i, locale] of stale.entries()) {
    const started = Date.now();
    process.stdout.write(`[Language] Translating -> ${locale.label} (${locale.code}) (${i + 1}/${stale.length}) ... `);

    const result = await translateContentFile({ primaryContentTs, primaryLocale, targetLocale: locale });
    const target = join(siteDir, result.file.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, result.file.content, "utf-8");

    locales = locales.map((l) => (l.code === locale.code ? { ...l, stale: false } : l));
    console.log(`done (${((Date.now() - started) / 1000).toFixed(0)}s)`);
  }

  console.log("\n[Language] Translation done. Running Verifier...");
  return runVerifierPhase({ ...state, i18n: { ...state.i18n, locales }, currentPhase: "verifier" });
}

async function runLanguagePhase(state: ProjectState): Promise<ProjectState> {
  console.log("\nLanguages:");
  for (const l of state.i18n.locales) {
    const status = l.code === state.i18n.primary ? "primary" : l.stale ? "STALE — needs translation" : "up to date";
    console.log(`  - ${l.label} (${l.code}) [${status}]`);
  }

  const action = (await ask("(a = add a language / r = re-translate stale languages / b = back):")).toLowerCase();

  if (action === "a") {
    const raw = await ask("New language code (e.g. de, fr):");
    const code = normalizeLocaleCode(raw);
    if (code === null) {
      console.log(`Invalid language code: "${raw}".`);
      return state;
    }
    if (state.i18n.locales.some((l) => l.code === code)) {
      console.log(`"${code}" is already configured.`);
      return state;
    }
    const newLocale: LocaleConfig = { code, label: localeLabel(code), stale: true };
    const withNewLocale: ProjectState = {
      ...state,
      i18n: { ...state.i18n, locales: [...state.i18n.locales, newLocale] },
    };
    // Refresh lib/modules/i18n/config.ts (and the static switcher/middleware
    // copies) so the new locale is picked up before translating its content.
    await copyI18nModulesIntoSite(withNewLocale);
    return translateStaleLocales(withNewLocale);
  }

  if (action === "r") {
    return translateStaleLocales(state);
  }

  return state;
}

// ---------- Main ----------

async function main(): Promise<void> {
  console.log("\n=== WILSON — AI Website & Webapp Generator ===\n");

  const projectName = await ask("Project name:");
  let state: ProjectState;

  if (existsSync(statePath(projectName))) {
    state = await loadState(projectName);
    console.log(`\nResuming "${projectName}" (${state.projectType}) from phase: ${state.currentPhase}`);

    // Resume a project where the user chose "0 = decide later":
    // re-open the previews and ask again (refine still available too),
    // instead of dead-ending.
    if (state.currentPhase === "designer" && state.proposals.length > 0) {
      const choice = await runProposalChoiceLoop({
        projectName: state.projectName,
        brief: state.brief,
        moodWords: state.moodWords,
        designAnswers: state.designAnswers,
        designAnalysis: state.designAnalysis,
        referenceUrls: state.referenceUrls,
        sites: await buildInitialSites(state.referenceUrls, state.htmlReference),
        htmlReference: state.htmlReference,
        proposals: state.proposals,
        allowDecideLater: false,
      });
      state = {
        ...state,
        referenceUrls: choice.referenceUrls,
        proposals: choice.proposals,
        chosenProposal: choice.chosenProposal,
        currentPhase: "spec",
      };
      await saveState(state);
    }
  } else {
    console.log(`\nNew project: "${projectName}"`);
    state = await runDesignerPhase(projectName);
    await saveState(state);
  }

  if (state.currentPhase === "spec") {
    state = await runSpecPhase(state);
    await saveState(state);
  }

  if (state.currentPhase === "coder") {
    state = await runCoderPhase(state);
    await saveState(state);
  }

  if (state.currentPhase === "verifier") {
    state = await runVerifierPhase(state);
    await saveState(state);
  }

  while (state.currentPhase === "done") {
    console.log(`\nProject ready: output/${state.projectName}/site`);
    const multilingual = isMultilingual(state.i18n);
    const action = await ask(`What now? (e = edit${multilingual ? " / l = languages" : ""} / q = quit):`);
    if (action.toLowerCase() === "e") {
      state = await runEditPhase(state);
      await saveState(state);
    } else if (multilingual && action.toLowerCase() === "l") {
      state = await runLanguagePhase(state);
      await saveState(state);
    } else {
      break;
    }
  }

  rl.close();
}

main().catch((err) => {
  console.error("Wilson failed:", err);
  process.exit(1);
});