# CLAUDE.md

This file is a project guardrail for collaborators using Claude Code or other coding agents.

## Project Goal

This repository is a lightweight internal web tool with two main features:

- `AI 生图工作台`
- `Prompt 优化器`

The project is intentionally simple and file-based. Prefer incremental changes over refactors.

## High-Priority Working Rules

1. Do not do large rewrites.
   - Do not replace the architecture.
   - Do not introduce new frameworks unless explicitly requested.
   - Do not rename or move core files without approval.

2. Prefer small, localized patches.
   - Keep DOM structure stable unless the task requires UI changes.
   - Keep API response formats backward compatible whenever possible.

3. Keep server implementations aligned.
   - If a request/response behavior changes in `server.js`, check whether the same change is also needed in `server.ps1`.
   - `server.py` is secondary in current usage, but avoid breaking parity if touching shared behavior.

4. Do not modify runtime data casually.
   - Treat `data/` as runtime state.
   - Do not delete or rewrite `data/config.json`, `data/*.jsonl`, or `data/generated/` unless explicitly requested.
   - Do not include local runtime data in deployment packages.

5. Preserve existing user flows.
   - Existing pages must keep working:
     - `/image.html`
     - `/prompt.html`
     - `/`
   - Avoid changes that make current local or deployed workflows unusable.

## File Ownership Map

Main frontend files:

- `public/image.html`
- `public/app.js`
- `public/styles.css`
- `public/prompt.html`
- `public/prompt.js`
- `public/prompt.css`
- `public/index.html`
- `public/hall.css`

Main backend files:

- `server.js`
- `server.ps1`
- `server.py`

Documentation / deployment:

- `README.md`
- `README.docx`
- `DEPLOY-UBUNTU.md`
- `scripts/make-readme-docx.ps1`

## Preferred Implementation Style

### Frontend

- Reuse existing UI patterns before adding new ones.
- If adding mode switches, filters, or dialogs, integrate them into current markup instead of rebuilding the page.
- Keep labels and behavior consistent with the rest of the site.
- Avoid unnecessary animation or complex state layers.

### Backend

- Prefer compatibility layers over breaking changes.
- If adding new config fields, support old fields when practical.
  - Example: if introducing `requestModes`, continue to understand legacy `requestMode`.
- When handling upstream API errors, surface useful human-readable messages.
- Do not assume every provider returns the same JSON structure.

## Model / API Configuration Rules

When modifying model config behavior:

1. Support both old and new config shapes where possible.
2. Be conservative with filtering logic.
3. If a model is intended for multiple modes, prefer additive support over destructive migration.

Current relevant concepts:

- `generation`
- `edit`
- `plain prompt`
- `json prompt`

If changing how models are filtered on the frontend, make sure backend model payloads still expose the fields needed by the current UI.

## What To Avoid

- No massive formatting-only changes.
- No unrelated cleanup in the same task.
- No silent deletions of directories like:
  - `$dst/`
  - `playground_unpack/`
  - `server_restore_tmp/`
  unless explicitly requested.
- No deployment artifact churn unless part of a deployment task.

## Before Finishing a Change

Check these quickly:

1. Does `/image.html` still load?
2. Does `/prompt.html` still load?
3. If you changed backend request routing, did you update both `server.js` and `server.ps1` where needed?
4. If you changed admin model config behavior, does model selection still work in both `generation` and `edit` modes?
5. If you changed prompt output behavior, does jump-to-image still pass content and reference images correctly?

## Collaboration Preference

When multiple contributors are working:

- prefer extending existing code paths
- prefer minimal invasive changes
- document any non-obvious compatibility decision in comments or commit message

If a feature can be implemented either by rewriting a module or by extending it, choose the extension approach by default.
