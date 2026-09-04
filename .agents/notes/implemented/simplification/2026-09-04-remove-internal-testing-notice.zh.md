# Agent Note: 移除内测欢迎声明

Status: implemented

[English](2026-09-04-remove-internal-testing-notice.md) | 中文

## 问题

只要已存 `ui-onboarding.welcomeNoticeVersion` 与发布文案版本不一致，「内测声明」首次启动弹窗就会再次出现：全新 profile、早于上次文案修订的 profile，以及所有远程浏览器（其确认状态从不跨进程持久化）都会命中。测试阶段声明已经完成使命，现要求将其移除。

## 决策

该声明已从线上代码、配置、schema 与测试中彻底移除。`ui-settings-models` 在 `settings.onboarding` 中只注册条件式 DeepSeek 凭据步骤；`WelcomeNotice` 组件、确认 store、`onboarding-copy.ts` 文案持有者，以及 `welcomeTitle`／`welcomeBody`／`welcomeContinue`／`welcomeError` 四组语言键全部删除。`ui-settings-general` 的宿主端不再注册 `ui-onboarding` 用户设置 namespace，API Proxy 也不再将其作为产品设置 namespace 暴露。`settings.onboarding` slot、外壳协调器与共用 `OnboardingModal` 保持不变。本次移除逆转了[版本化欢迎引导恢复](../feature/2026-07-30-versioned-gui-welcome-onboarding.md)与[共用弹窗引导](../feature/2026-08-13-shared-modal-product-onboarding.md)中的欢迎步骤；那两篇记录保留历史，其中的注册描述现已指向本文。

## 曾考虑的替代方案

**为兼容旧文档而保留 `ui-onboarding` 注册。** 不予采用：settings 层在更新时会保留未注册分节，对未注册 namespace 读出 `undefined`，因此带有 `ui-onboarding` 分节的 `settings.yaml` 依然合法，该分节只是变为惰性数据。

**隐藏弹窗但保留文案、store 与测试。** 不予采用：没有注册方的步骤仍会带着双语文案、确认机制及其覆盖率成为包袱；删除是移除整个界面，而不是暂时搁置。

## 后果

DeepSeek 凭据步骤之前不再渲染任何弹窗。已存 `ui-onboarding` 分节变为惰性保留数据。e2e 脚手架的 `welcomeNoticePending` 选项与中文欢迎 golden 已无对应产品界面；迁移它们需要浏览器环境，作为后续工作。剩余 Models 测试继续覆盖凭据步骤、共用弹窗与 Models 页面。
