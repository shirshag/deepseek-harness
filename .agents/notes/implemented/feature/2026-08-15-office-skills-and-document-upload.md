# Agent Note: Office skills and document upload

Status: implemented

English | [中文](2026-08-15-office-skills-and-document-upload.zh.md)

## Problem

The shipped presets had no Word, PowerPoint, or spreadsheet skills. The composer accepted only raster images, so a user could not attach a `.docx`, `.pptx`, `.xlsx`, or `.csv` file for the agent to analyze.

## Decision

`apps/cli/config/skills/` holds three bundled skills. `docx` and `pptx` adapt Grok's office skill scripts and guides; the PowerPoint template library is omitted. `xlsx` covers Excel and CSV analysis with pandas. The `standard`, `code`, and `cordis` presets add that directory to `skill-filesystem` `customSkillDirs`.

The browser prompt wire gains a `file` part (`name`, `mediaType`, base64 `data`). The host writes admitted files under `{workspace}/uploads/` and replaces each part with a text content block that names the path and the matching skill. That text is the model-visible, session-logged form. Images stay on the existing durable attachment path.

The composer paperclip and page-wide drop accept the same four document suffixes plus the existing image types. Draft documents use a suffix chip, not the image lightbox.

## Alternatives considered

**Extend the image attachment store to generic blobs.** Rejected for this change: office files are not model vision input. Landing them in the workspace lets the existing filesystem tools and skills operate on real paths.

**Extract text on the host and attach only the extract.** Rejected: spreadsheets and decks lose structure, and later edits need the original bytes.

**Mount Grok's skills from `~/.grok/bundled/skills` at runtime.** Rejected: that path is not part of this product and is not present on other machines.

## Consequences

Users can attach office files and the agent sees a workspace path plus a skill hint. Analysis still depends on local Python packages (`pandas`, `openpyxl`, `pandoc`, and so on) that the skills name. The PowerPoint template library is absent, so new decks start from PptxGenJS rather than a Grok template.
