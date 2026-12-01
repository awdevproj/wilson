// htmlReference.ts — Mechanical extraction from a local HTML design
// reference. Loads the file in a real browser (Playwright) so extraction
// sees actual computed styles (external stylesheets, CSS variables, inline
// styles — all resolved) rather than trying to statically parse HTML/CSS.
// Screenshot is for visual grounding (same idea as core/screenshot.ts);
// colors/fonts/images are pulled mechanically here so they're exact, and
// handed to the referenceAnalyzer agent for the judgment calls (roles,
// motifs, which image is the logo).

import { chromium } from "playwright";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ImageInput } from "./claudeApi.js";

export interface ExtractedImage {
  path: string; // absolute local filesystem path to the source asset
  alt: string;
  likelyLogo: boolean;
}

export interface HtmlReferenceCapture {
  image: ImageInput; // full-page screenshot, for visual grounding
  colors: string[];  // distinct hex values, most frequent first (top 10)
  fonts: string[];   // distinct font-family names found on body/headings/controls
  images: ExtractedImage[]; // local <img> assets, likely logos sorted first
}

interface RawExtraction {
  colors: string[];
  fonts: string[];
  images: { src: string; alt: string; likelyLogo: boolean }[];
}

export async function captureHtmlReference(filePath: string): Promise<HtmlReferenceCapture> {
  const absPath = resolve(filePath);
  if (!existsSync(absPath)) {
    throw new Error(`Reference HTML file not found: ${absPath}`);
  }

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(pathToFileURL(absPath).href, { waitUntil: "networkidle", timeout: 15_000 });
    await page.waitForTimeout(500); // late fonts/webfont swap

    const buffer = await page.screenshot({ type: "png", fullPage: false });

    // Passed as a raw source string (not a function reference) so esbuild/tsx
    // never gets a chance to instrument it with its __name helper — that
    // helper lives in the compiled module, not in the page, so a serialized
    // function referencing it throws "__name is not defined" in-browser.
    const extracted: RawExtraction = await page.evaluate(`(() => {
      function toHex(rgbStr) {
        const m = rgbStr.match(/rgba?\\(([\\d.]+),\\s*([\\d.]+),\\s*([\\d.]+)(?:,\\s*([\\d.]+))?\\)/);
        if (!m) return null;
        const [, r, g, b, a] = m;
        if (a !== undefined && Number.parseFloat(a) === 0) return null; // fully transparent
        const toH = (n) => Math.round(Number.parseFloat(n)).toString(16).padStart(2, "0");
        return \`#\${toH(r)}\${toH(g)}\${toH(b)}\`;
      }

      const counts = new Map();
      const bump = (hex) => {
        if (hex) counts.set(hex, (counts.get(hex) ?? 0) + 1);
      };
      for (const el of document.querySelectorAll("*")) {
        const cs = getComputedStyle(el);
        bump(toHex(cs.backgroundColor));
        bump(toHex(cs.color));
      }
      const colors = [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([hex]) => hex);

      const fontsSet = new Set();
      const fontEls = [document.body, ...document.querySelectorAll("h1, h2, h3, button, a")];
      for (const el of fontEls) {
        if (!el) continue;
        const family = getComputedStyle(el).fontFamily;
        const first = family?.split(",")[0]?.trim().replace(/^["']|["']$/g, "");
        if (first) fontsSet.add(first);
      }

      const images = [...document.querySelectorAll("img")].map((img) => {
        const nearHeader = Boolean(img.closest("header, nav"));
        const hay = \`\${img.id} \${img.className} \${img.alt} \${img.src}\`.toLowerCase();
        return {
          src: img.src,
          alt: img.alt || "",
          likelyLogo: nearHeader || hay.includes("logo"),
        };
      });

      return { colors, fonts: [...fontsSet], images };
    })()`);

    const images = extracted.images
      .filter((img) => img.src.startsWith("file:"))
      .map((img): ExtractedImage | null => {
        try {
          return { path: fileURLToPath(img.src), alt: img.alt, likelyLogo: img.likelyLogo };
        } catch {
          return null; // malformed file: URL — skip rather than fail the whole capture
        }
      })
      .filter((img): img is ExtractedImage => img !== null && existsSync(img.path))
      .sort((a, b) => Number(b.likelyLogo) - Number(a.likelyLogo))
      .slice(0, 12);

    return {
      image: { mediaType: "image/png", base64Data: buffer.toString("base64") },
      colors: extracted.colors,
      fonts: extracted.fonts,
      images,
    };
  } finally {
    await browser.close();
  }
}
