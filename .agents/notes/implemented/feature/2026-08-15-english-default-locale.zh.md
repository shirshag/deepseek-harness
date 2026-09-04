# Agent Note: 产品默认语言为英文

Status: implemented

[English](2026-08-15-english-default-locale.md) | 中文

## 问题

只要浏览器偏好 `zh`，Web UI 就会以中文打开；英文键缺失时也会回退到中文。想要英文界面的用户仍会看到中文，包括首次启动时写入的 `zh` 偏好。

## 决策

产品默认语言和词典回退均为英文。除非测试设置 `window.__DSH_USE_BROWSER_LOCALE`（`usePinnedBrowserLanguages` 助手会设置），UI 会忽略浏览器语言和已存储的 `zh` 偏好。生产环境中语言行的中文切换会被强制回到英文：`setLocale` 经过产品门控，且语言行只提供英文，因此 `zh` 词典保持注册但处于休眠状态。文档 `lang` 跟随当前语言。HTML 外壳为 `lang="en"`。

## 曾考虑的替代方案

**删除全部中文词典。** 不予采用：双语注册是 locale 契约，大量 spec 通过浏览器助手固定中文文案。

**只改未匹配时的回退，仍检测浏览器。** 不予采用：`zh-CN` 浏览器仍会以中文打开。

## 后果

新会话和既有会话默认显示英文。生产环境中语言行只提供英文，已存储的 `zh` 偏好会被忽略。调用 `usePinnedBrowserLanguages('zh-CN')` 的 spec 仍看到中文文案。
