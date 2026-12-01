// screenshot.ts — Captures screenshots of reference websites using Playwright.
// The Designer agent sends these images to the model for visual analysis.

import { chromium } from "playwright";
import type { ImageInput } from "./claudeApi.js";

export interface CapturedSite {
  url: string;
  image: ImageInput;
}

// Capture a full-viewport screenshot of each URL.
// Runs headless; 1440x900 approximates a common desktop viewport.
export async function captureScreenshots(urls: string[]): Promise<CapturedSite[]> {
  const browser = await chromium.launch();
  const results: CapturedSite[] = [];

  try {
    for (const url of urls) {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      });

      try {
        console.log(`  Capturing ${url} ...`);
        await page.goto(url, { waitUntil: "networkidle", timeout: 30_000 });
        // Small extra wait for late animations/fonts.
        await page.waitForTimeout(1500);

        const buffer = await page.screenshot({ type: "png", fullPage: false });
        results.push({
          url,
          image: {
            mediaType: "image/png",
            base64Data: buffer.toString("base64"),
          },
        });
      } catch (err) {
        // One failing site should not abort the whole run.
        console.warn(`  Skipping ${url}: ${err instanceof Error ? err.message : err}`);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }

  return results;
}