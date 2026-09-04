# Agent Note: Gyaani 产品品牌

Status: implemented

[English](2026-08-15-gyaani-product-brand.md) | 中文

## 问题

用户可见的产品文案、标题和标识仍把产品称为 DeepSeek Harness。该名称与 GUI、文档和 agent 身份中的 DeepSeek 模型提供方混在一起，也不是本 fork 应使用的产品名。

## 决策

产品名是 **Gyaani**。展示字符串、文档标题、agent 身份开场白、包描述和品牌标识使用该名称。DeepSeek 仍是默认模型提供方：目录显示名、`@gyaani` 包作用域、`DEEPSEEK_API_KEY` / `DEEPSEEK_BASE_URL`、`dsh-llm-deepseek` 以及模型 id 保持不变。公开 SDK 类型名（`DeepSeekHarness`）和 Python 导入路径保持不变。已归档且冻结的 Agent Note 不改动。

Web UI 标题、PWA 名称、启动字标、侧栏字标和 favicon 呈现 Gyaani。欢迎声明版本曾为 `2026-08-15.1`，使既有确认记录会再次看到更名后的文案；该声明随后被[移除内测欢迎声明](../simplification/2026-09-04-remove-internal-testing-notice.md)删除。

## 曾考虑的替代方案

**在同一次变更中同时重命名 npm 作用域、环境变量和 SDK 类名。** 不予采用：那些是标识符和提供方凭据，不是产品展示品牌。重命名会破坏所有组合、快照和已安装 profile，却不改变用户看到的名称。

**保留 DeepSeek 鲸鱼标识，只改 "Harness" 一词。** 不予采用：鲸鱼和 "deepseek-official" 字标是 DeepSeek 品牌图形。

## 后果

文档、CLI 帮助、系统提示词和 GUI 现在使用 Gyaani。快照中的预期系统提示词跟随新的身份字符串。凡是中英文任一侧包含旧产品名的配对，都必须重新确认翻译配对记录。提供方引导和模型选择器仍显示 DeepSeek。
