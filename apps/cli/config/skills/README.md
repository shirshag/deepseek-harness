# Bundled office skills

English | [中文](README.zh.md)

`docx`, `pptx`, and `xlsx` ship with the CLI presets. `skill-filesystem` mounts this directory through `customSkillDirs`.

`docx` and `pptx` adapt Grok's office skills (scripts and editing guides). The PowerPoint template library is not included; create decks with PptxGenJS as `pptx/creating.md` describes. `xlsx` covers Excel and CSV analysis.

The composer writes uploaded `.docx`, `.pptx`, `.xlsx`, and `.csv` files to the workspace `uploads/` directory and names those paths in the user message.
