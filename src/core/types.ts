// types.ts — Shared types for the entire Wilson system.
// These interfaces define the contracts between agents.

// All agents in the pipeline. String union instead of enum — idiomatic in modern TS.
export type AgentId = "designer" | "spec" | "coder" | "verifier";

// What kind of project Wilson is building. Decides which steering
// profile is loaded on top of the shared base rules.
export type ProjectType = "site" | "webapp";

// ---------- i18n ----------

// One language the project is built in. "stale" is only meaningful for
// non-primary locales: true means the primary content changed since this
// locale was last translated.
export interface LocaleConfig {
  code: string;    // BCP-47-ish, e.g. "en", "sv", "en-US"
  label: string;    // display name, e.g. "English" — derived via Intl.DisplayNames
  stale?: boolean;  // non-primary only: needs re-translation
}

// A project's language configuration. locales always includes the primary
// locale. locales.length === 1 means the project is monolingual and behaves
// exactly as before (no [locale] segment, no i18n modules).
export interface I18nConfig {
  primary: string;          // locale code, must match one entry in locales
  locales: LocaleConfig[];
}

// Standard result returned by every agent — same contract across the system:
// {agentId, outputs, files, usage, fromCache}
export interface AgentResult {
  agentId: AgentId;
  outputs: Record<string, unknown>; // arbitrary structured output per agent
  files: GeneratedFile[];
  usage: TokenUsage;
  fromCache: boolean;
}

export interface GeneratedFile {
  path: string;    // relative path inside the generated project, e.g. "app/page.tsx"
  content: string;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

// A hand-written module that the Coder must import but never generate.
// Lives in output/<project>/modules/ and is copied into the site verbatim.
export interface ProtectedModule {
  path: string;     // path inside the generated project, e.g. "lib/modules/pricing-engine.ts"
  exports: string;  // extracted export lines, shown to the Coder as the module's API
}

// The Designer's deliverable: a design proposal expressed as design tokens.
export interface DesignProposal {
  name: string;             // e.g. "Nordic Tech"
  description: string;      // short rationale for mood and character
  colors: {
    background: string;
    surface: string;
    primary: string;
    accent: string;
    text: string;
    textMuted: string;
  };
  typography: {
    headingFont: string;
    bodyFont: string;
    scale: string;          // e.g. "1.25 (major third)"
  };
  spacing: string;          // e.g. "8px base unit, generous whitespace"
  componentStyle: string;   // e.g. "sharp corners, thin borders, subtle glow"
}

// ---------- Design reference (local HTML file analysis) ----------

export interface ReferenceColor {
  hex: string;
  role: string;         // e.g. "background", "primary", "accent", "text"
  description: string;  // short human description of where/how it's used
}

export interface ReferenceImage {
  path: string;         // absolute local path to the source asset file
  alt: string;
  likelyLogo: boolean;
}

// What the Designer found when it looked at the reference HTML file.
export interface ReferenceAnalysis {
  palette: ReferenceColor[];
  typography: { headingFont: string; bodyFont: string; notes: string };
  motifs: string[];              // recurring visual patterns, e.g. "pill-shaped buttons"
  logo: { found: boolean; description: string };
  images: ReferenceImage[];
  summary: string;
}

// Per-category decision: "keep" locks that dimension to the reference's
// actual values; "new" leaves it fully open to the Designer.
export type ReferenceDecision = "keep" | "new";

export interface ReferenceChoices {
  colors: ReferenceDecision;
  logo: ReferenceDecision;
  typography: ReferenceDecision;
  motifs: ReferenceDecision;
}

export interface HtmlReference {
  filePath: string;
  analysis: ReferenceAnalysis;
  choices: ReferenceChoices;
}

// Project state — persisted as a JSON checkpoint between phases.
export interface ProjectState {
  projectName: string;
  projectType: ProjectType;               // "site" or "webapp" — steering profile
  i18n: I18nConfig;                       // language configuration
  createdAt: string;
  brief: string;                          // the user's description of the site
  referenceUrls: string[];                // reference websites to analyze
  moodWords: string[];                    // mood/character keywords from the user
  designAnswers: Record<string, string>;  // answers to the Designer's questions
  designAnalysis: string;                 // Designer's analysis text from the interview phase (refine rounds reuse it)
  htmlReference: HtmlReference | null;    // optional local HTML design reference + keep/redesign choices
  proposals: DesignProposal[];            // 2-3 proposals from the Designer
  chosenProposal: DesignProposal | null;  // null until the user picks one
  siteSpec: SiteSpec | null;              // filled in by the Spec agent
  currentPhase: AgentId | "done";
}

// ---------- Spec agent types ----------

// A single section on a page, e.g. "hero", "case grid", "skills".
export interface SectionSpec {
  id: string;           // e.g. "hero"
  title: string;        // section heading or purpose
  purpose: string;      // what this section must communicate
  contentOutline: string; // concrete content plan: what text/elements go here
}

// One page of the site with its route.
export interface PageSpec {
  route: string;        // e.g. "/" or "/cases/example"
  title: string;        // page title (also used for <title>)
  purpose: string;      // the page's job in the visitor's journey
  sections: SectionSpec[];
}

// The Spec agent's full deliverable: the sitemap and content plan.
export interface SiteSpec {
  siteName: string;
  tagline: string;          // short positioning line used in hero/footer
  pages: PageSpec[];
  navigation: string[];     // routes in nav order
  seoDescription: string;   // meta description for the start page
}

// ---------- Editor agent types ----------

// The Editor's analysis of a requested change.
export interface EditPlan {
  kind: "content" | "page" | "new_page";
  summary: string;            // one line: what will be done
  filesToModify: string[];    // existing files that will be rewritten
  newPage: {                  // only set when kind === "new_page"
    route: string;
    title: string;
  } | null;
  specUpdate: boolean;        // whether siteSpec should be updated
}