// preview.ts — renders each design proposal as a standalone HTML "style tile"
// so the user can choose a design visually instead of reading token lists.
// No API calls: previews are templated deterministically from the proposal
// tokens, so all proposals render in an identical layout and only the
// design itself differs.

import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { exec } from "node:child_process";
import type { DesignProposal } from "../core/types.js";

function googleFontsHref(p: DesignProposal): string {
  const families = [p.typography.headingFont, p.typography.bodyFont]
    .map((f) => f.trim())
    .filter((f, i, all) => all.indexOf(f) === i)
    .map((f) => `family=${f.replaceAll(" ", "+")}:wght@400;600;700`)
    .join("&");
  return `https://fonts.googleapis.com/css2?${families}&display=swap`;
}

function renderPreviewHtml(p: DesignProposal, index: number, total: number): string {
  const c = p.colors;
  const t = p.typography;
  const swatches = Object.entries(c)
    .map(
      ([name, hex]) =>
        `<div class="swatch"><div class="chip" style="background:${hex}"></div><span>${name}<br>${hex}</span></div>`
    )
    .join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Proposal ${index}/${total}: ${p.name}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="${googleFontsHref(p)}" rel="stylesheet">
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    background: ${c.background};
    color: ${c.text};
    font-family: "${t.bodyFont}", sans-serif;
    line-height: 1.6;
  }
  h1, h2, h3 { font-family: "${t.headingFont}", sans-serif; line-height: 1.2; }
  .wrap { max-width: 720px; margin: 0 auto; padding: 24px 20px 64px; }
  .meta {
    background: ${c.surface};
    border-radius: 12px;
    padding: 16px 20px;
    margin-bottom: 32px;
  }
  .meta strong { color: ${c.primary}; }
  .meta p { color: ${c.textMuted}; font-size: 0.9rem; margin-top: 6px; }
  .hero { padding: 48px 0; }
  .hero h1 { font-size: clamp(2rem, 6vw, 3.2rem); margin-bottom: 12px; }
  .hero .accent { color: ${c.accent}; }
  .hero p { color: ${c.textMuted}; max-width: 48ch; margin-bottom: 24px; }
  .btn {
    display: inline-block;
    padding: 12px 28px;
    border-radius: 8px;
    font-weight: 600;
    text-decoration: none;
    margin-right: 12px;
    margin-bottom: 12px;
  }
  .btn-primary { background: ${c.primary}; color: ${c.background}; }
  .btn-ghost { border: 2px solid ${c.primary}; color: ${c.primary}; }
  .cards { display: grid; grid-template-columns: 1fr; gap: 16px; margin: 40px 0; }
  @media (min-width: 560px) { .cards { grid-template-columns: 1fr 1fr; } }
  .card {
    background: ${c.surface};
    border-radius: 12px;
    padding: 24px;
  }
  .card h3 { margin-bottom: 8px; }
  .card p { color: ${c.textMuted}; font-size: 0.95rem; }
  .card .tag { color: ${c.accent}; font-size: 0.8rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.08em; }
  .swatches { display: flex; flex-wrap: wrap; gap: 16px; margin: 32px 0; }
  .swatch { font-size: 0.75rem; color: ${c.textMuted}; text-align: center; }
  .chip { width: 64px; height: 44px; border-radius: 8px; border: 1px solid ${c.textMuted}33; margin-bottom: 6px; }
  .facts { color: ${c.textMuted}; font-size: 0.85rem; border-top: 1px solid ${c.textMuted}33; padding-top: 16px; }
</style>
</head>
<body>
<div class="wrap">
  <div class="meta">
    <strong>Proposal ${index} of ${total}: ${p.name}</strong>
    <p>${p.description}</p>
  </div>

  <section class="hero">
    <h1>A headline in ${t.headingFont}, <span class="accent">with an accent</span></h1>
    <p>Body text set in ${t.bodyFont}. This paragraph shows reading comfort, muted text color and line length — the everyday feel of the design.</p>
    <a class="btn btn-primary" href="#">Primary action</a>
    <a class="btn btn-ghost" href="#">Secondary</a>
  </section>

  <div class="cards">
    <div class="card">
      <div class="tag">Card</div>
      <h3>Surface and hierarchy</h3>
      <p>Cards sit on the surface color. Heading, body and muted text show the type scale in practice.</p>
    </div>
    <div class="card">
      <div class="tag">Card</div>
      <h3>Second example</h3>
      <p>Two cards side by side on wider screens, stacked on mobile — the grid is mobile-first.</p>
    </div>
  </div>

  <div class="swatches">${swatches}</div>

  <div class="facts">
    Spacing: ${p.spacing} &nbsp;•&nbsp; Components: ${p.componentStyle} &nbsp;•&nbsp; Type scale: ${t.scale}
  </div>
</div>
</body>
</html>`;
}

export async function writePreviews(
  projectName: string,
  proposals: DesignProposal[]
): Promise<string[]> {
  const dir = join("output", projectName, "previews");
  await mkdir(dir, { recursive: true });

  const paths: string[] = [];
  for (const [i, p] of proposals.entries()) {
    const filePath = join(dir, `design-${i + 1}.html`);
    await writeFile(filePath, renderPreviewHtml(p, i + 1, proposals.length), "utf-8");
    paths.push(filePath);
  }
  return paths;
}

export function openPreviews(paths: string[]): void {
  for (const p of paths) {
    const abs = resolve(p);
    if (process.platform === "win32") {
      exec(`start "" "${abs}"`);
    } else if (process.platform === "darwin") {
      exec(`open "${abs}"`);
    } else {
      exec(`xdg-open "${abs}"`);
    }
  }
}