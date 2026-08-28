# Agent Note: Office skill 与文档上传

Status: implemented

[English](2026-08-15-office-skills-and-document-upload.md) | 中文

## 问题

随附 preset 没有 Word、PowerPoint 或电子表格 skill。Composer 只接受栅格图片，用户无法附上 `.docx`、`.pptx`、`.xlsx` 或 `.csv` 供 agent 分析。

## 决策

`apps/cli/config/skills/` 存放三个随附 skill。`docx` 和 `pptx` 改编自 Grok 的 Office skill 脚本与指南；未包含 PowerPoint 模板库。`xlsx` 用 pandas 覆盖 Excel 与 CSV 分析。`standard`、`code` 和 `cordis` preset 把该目录加入 `skill-filesystem` 的 `customSkillDirs`。

浏览器 prompt 线路新增 `file` 部分（`name`、`mediaType`、base64 `data`）。Host 把获准文件写入 `{workspace}/uploads/`，并把每个部分替换为文本内容块，写明路径和对应 skill。该文本是模型可见、会话已记录的形式。图片仍走既有持久附件路径。

Composer 回形针和整页拖放接受上述四种文档后缀以及既有图片类型。草稿文档使用后缀芯片，不打开图片灯箱。

## 曾考虑的替代方案

**把图片附件存储扩展为通用 blob。** 本次不予采用：Office 文件不是模型视觉输入。落到工作区后，既有文件系统工具和 skill 可以按真实路径操作。

**在 Host 上抽取文本，只附上摘录。** 不予采用：电子表格和幻灯片会丢失结构，后续编辑也需要原始字节。

**运行时挂载 `~/.grok/bundled/skills` 中的 Grok skill。** 不予采用：该路径不属于本产品，其他机器上也没有。

## 后果

用户可以附上 Office 文件，agent 会看到工作区路径和 skill 提示。分析仍依赖 skill 中点名的本地 Python 包（`pandas`、`openpyxl`、`pandoc` 等）。未包含 PowerPoint 模板库，因此新幻灯片从 PptxGenJS 起步，而不是 Grok 模板。
