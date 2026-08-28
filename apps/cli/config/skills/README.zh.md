# 随附的 Office skill

[English](README.md) | 中文

`docx`、`pptx` 和 `xlsx` 随 CLI preset 一并提供。`skill-filesystem` 通过 `customSkillDirs` 挂载本目录。

`docx` 和 `pptx` 改编自 Grok 的 Office skill（脚本与编辑指南）。未包含 PowerPoint 模板库；按 `pptx/creating.md` 用 PptxGenJS 新建幻灯片。`xlsx` 负责 Excel 与 CSV 分析。

Composer 会把上传的 `.docx`、`.pptx`、`.xlsx` 和 `.csv` 写入工作区的 `uploads/` 目录，并在用户消息中给出这些路径。
