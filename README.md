# Wilson

A command-line pipeline of AI agents that turns a project brief into a Next.js website or web app. It interviews you about design, shows visual proposals, writes a specification for your approval, generates the code file by file and type-checks the result.

## Why it was built

The code and commit history record no motivation. They show what it is: an "AI Website & Webapp Generator" (its start banner) that began on 3 July 2026 as a Designer, Spec, Coder and Verifier pipeline. Later commits added an editor agent, design previews, project profiles with protected modules and multilingual output. That history is not part of this repository.

## Architecture

```mermaid
flowchart LR
    B[Brief and references] --> D[Designer]
    D -->|you pick a proposal| S[Spec]
    S -->|you approve| C[Coder]
    M[Hand-written protected modules] --> C
    C --> T[Translator]
    T --> V[Verifier: tsc and fix loop]
    V --> O[Generated project]
    O -->|change request| E[Editor]
    E --> V
```

`src/wilson.ts` orchestrates the phases, `src/agents/` holds one file per agent, `src/core/` wraps the API and the browser, and `src/steering/` contains the rules injected into prompts.

## Three design choices

1. **Checkpointed phases.** State is saved as JSON between phases and per generated file, so an interrupted run resumes without paying for finished work again.
2. **Protected modules.** Domain logic written by hand is copied in verbatim. The model only sees its exports, and the code (not just the prompt) filters those files out of every plan and edit.
3. **Raw markers for code output.** Whole files are returned between `===FILE===` and `===END===` markers, because source code embedded in JSON strings broke on quote escaping.

## Lessons learned

Taken from commit messages and code comments:

- With only one-line export summaries, pages drifted from the real content types (181 type errors in the first run). The full content file was added to the prompt.
- Fixing component prop errors without the component source was guesswork, so the verifier now includes it.
- Type-checking without installed dependencies produced phantom errors, so the verifier installs them first.
- Whole code files inside JSON strings broke on quote escaping. File generation moved to a raw marker format.
- Truncated JSON responses caused crashes. The Spec and Editor agents moved to a shared helper that continues and retries.
- A function passed to Playwright's `page.evaluate` failed with `__name is not defined` under tsx, so the script is passed as a string.

## How to run it

Requires a current Node.js LTS and an Anthropic API key. Model IDs are set in `src/core/claudeApi.ts`.

```bash
npm install
npx playwright install chromium
export ANTHROPIC_API_KEY=your-key    # PowerShell: $env:ANTHROPIC_API_KEY="your-key"
npm start
```

Try it with the answers in [`examples/brief.md`](examples/brief.md). Results are written to `output/<project>/`, which is ignored by git. Wilson runs `npm install` inside the generated project, so review generated code before using it. There are no automated tests in this repository.

Built with Claude Code under my direction.
