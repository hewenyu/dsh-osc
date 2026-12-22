<div align="center">

# Sustainable Engineering

**让 AI 参与开发的工程长期演进、不滑向“屎山”**

面向 **Claude Code · Codex · Antigravity** 与人类开发者的工程治理 Agent Skills 套件<br/>
融合 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 仓库记忆体系与 [pstack](https://github.com/cursor/plugins/tree/main/pstack) 去噪审查纪律 · 技术栈无关 · 零依赖脚本

[![Verify](https://github.com/hewenyu/dsh-osc/actions/workflows/verify.yml/badge.svg)](https://github.com/hewenyu/dsh-osc/actions/workflows/verify.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 18](https://img.shields.io/badge/Node.js-%3E%3D18-339933)](skills/sustainable-engineering/scripts/)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-0-2ea44f)](skills/sustainable-engineering/scripts/)
[![Skill](https://img.shields.io/badge/Skill-sustainable--engineering-8A2BE2)](skills/sustainable-engineering/SKILL.md)

**简体中文** · [English](README.en.md)

[快速开始](#-30-秒上手) · [解决什么痛点](#-为什么-vibe-coding-项目会崩) · [真实运行效果](#-它不只是-prompt开箱即用的机械门禁) · [核心机制](#-核心模型四层归属) · [渐进落地](#-渐进式落地不要第一天上全套) · [参与贡献](#-参与贡献)

</div>

---

## ⚡ 30 秒上手

### 1. 一行安装

```sh
npx skills add hewenyu/dsh-osc          # 安装到当前项目（推荐）
npx skills add hewenyu/dsh-osc -g       # 安装到用户全局
```

<details>
<summary>其他安装方式：Claude Code 插件市场 / Codex / Antigravity / 手动复制</summary>

**Claude Code 插件市场**

```text
/plugin marketplace add hewenyu/dsh-osc
/plugin install sustainable-engineering@dsh-osc   # 核心治理（推荐基础）
/plugin install doc-stewardship@dsh-osc           # 可选：小模型文档管家与路径路由
/plugin install unslop@dsh-osc                    # 可选：人话简报、术语信达雅、清注释与去 AI 腔
/plugin install adversarial-review@dsh-osc        # 可选：只读复现审查与影响范围核查
```

**Codex 与 Antigravity（手动克隆安装）**

```sh
DEST=~/.agents/skills             # Codex 用户全局；Antigravity 用 ~/.gemini/config/skills
( set -e; TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
  git clone --depth 1 https://github.com/hewenyu/dsh-osc.git "$TMP"
  mkdir -p "$DEST"; cp -R "$TMP/skills/sustainable-engineering" "$DEST/" )
```

- **按需装配**：除 [sustainable-engineering](skills/sustainable-engineering/SKILL.md) 外，可单独复制 [doc-stewardship](skills/doc-stewardship/SKILL.md)、[unslop](skills/unslop/SKILL.md)、[adversarial-review](skills/adversarial-review/SKILL.md)。
- **路径**：Codex 用 `~/.agents/skills/` 或 `.agents/skills/`；Antigravity 用 `~/.gemini/config/skills/` 或 `.agents/skills/`。

</details>

### 2. 四个正交 Skill 分工

| Skill | 何时调用 | 核心动作 |
|---|---|---|
| [`sustainable-engineering`](skills/sustainable-engineering/SKILL.md) | 搭治理、做特性、写复盘 | `AGENTS.md` 预算、人话与术语默认规范、决策笔记、棘轮、默认无注释 |
| [`doc-stewardship`](skills/doc-stewardship/SKILL.md) | 小 PR 后同步与剪枝 | `docs-context.mjs` 路由、增量补漏、按职责拆分高频改动文档 |
| [`unslop`](skills/unslop/SKILL.md) | 说人话、去机翻味、提 PR 前清稿 | 人话简报、拒“夹具/工件”硬译、晦涩注释促重构、警告转门禁、去 AI 腔 |
| [`adversarial-review`](skills/adversarial-review/SKILL.md) | 合 PR 前挑刺与查影响 | 只读复现问题 + 除搜调用处外运行代码验证安全条件 |

---

## 🔥 为什么 Vibe Coding 项目会崩？

代码越写越快，几个月后却没人敢改——根源是**没有持久记忆、也没有机械护栏**：

| 常见崩坏现场 | 传统死胡同 | 接入后 |
|---|---|---|
| `AGENTS.md` 膨胀到 5,000 词没人看 | 越写越长 | 常驻文档**字数预算**，每条 1–3 行 + 链接 |
| 新会话反复重提已否决方案（如改用 Redis） | 靠人脑提醒 | `.agents/notes/` 必记**被放弃方案**，动手前先查 |
| 老仓库几十处 `as any` / 空 `catch` 推不动新规 | 全量重构或放弃 | **棘轮基线**冻结旧债，新增即失败，只减不增 |
| `docs/` 充斥“以前/计划 v2”与过期表 | 文档失信 | **事实与因果分离**，目录脚本生成并校验新鲜度 |
| 单测全绿，线上却因未等子进程退出丢数据 | Mock 掉真实边界 | **验证真实世界** + 事故复盘沉淀为永久门禁 |

> 边界：脚本守住可机械检查的规则；架构边界与测试质量仍需评审与项目门禁。

---

## 🛠 它不只是 Prompt：开箱即用的机械门禁

内置 **5 个零依赖 Node.js 18+ 脚本**（核心 4 个 + 文档管家 1 个），可直接运行或拷入 `scripts/governance/` 接入 CI：

```text
$ node scripts/governance/verify-doc-budgets.mjs --list
ok       277 / 600      46% AGENTS.md
ok      1406 / 1500     94% skills/sustainable-engineering/SKILL.md
OVER    2410 / 2000    121% docs/AGENTS.md   ← 超过上限，CI 直接打回

$ node scripts/governance/ratchet-baseline.mjs --base origin/main
ratchet-baseline failed: 1 new finding(s)
  [no-ts-any-cast] src/worker/shutdown.ts:42  const p = proc as any
  (legacy debt stays frozen; fix the new finding instead of growing the baseline)

$ node scripts/governance/verify-agent-notes.mjs --base origin/main
verify-agent-notes failed:
  .agents/notes/implemented/architecture/2026-11-23-job-queue.md: missing non-empty "## Alternatives considered"
```

| 脚本 | 守住什么 | 关键防绕过 |
|---|---|---|
| [`verify-doc-budgets.mjs`](skills/sustainable-engineering/scripts/verify-doc-budgets.mjs) | 文档与活跃笔记字数上限（支持 glob 默认上限与 CJK） | `--base` 拦截抬高上限、删条目与新精确覆盖放宽 |
| [`verify-agent-notes.mjs`](skills/sustainable-engineering/scripts/verify-agent-notes.mjs) | 路径、Status、非空章节、禁 `INDEX.md`、可选 `--warn-words` | `--base` 冻结 `archived/` 与 `rejected/` |
| [`ratchet-baseline.mjs`](skills/sustainable-engineering/scripts/ratchet-baseline.mjs) | 冻结旧债，新增即失败，只减不增 | 多行正则、`--findings`、`git mv`、空扫描报错、`--base` 防放宽 |
| [`verify-md-links.mjs`](skills/sustainable-engineering/scripts/verify-md-links.mjs) | 相对链接与 GitHub/CJK 锚点 | 默认仅跳过本 skill 占位模板、空扫描报错 |
| [`docs-context.mjs`](skills/doc-stewardship/scripts/docs-context.mjs) | 路径→文档归属切片（`--context` / `--base` / `--check`） | 可分多个文件配置；`--base` 列出需核对的文档 |

退出码统一：`0` 通过、`1` 违规、`2` 用法/配置错误（均支持 `--help` / `--version`）。

---

## 🧭 核心模型：四层归属

> **测试管当下，笔记管未来，复盘把每次漏到线上的问题变成两者。**

```mermaid
flowchart LR
  subgraph C["1. 上下文分层"]
    direction TB
    A["AGENTS.md 层级<br/>常驻规则 · 字数上限"]
    D["docs/<br/>当前事实 · 系统如何运转"]
    N[".agents/notes/<br/>历史因果 · 为何如此 & 放弃了什么"]
  end
  subgraph E["2. 机械执行"]
    direction TB
    B["字数预算 + 链接校验"]
    R["棘轮基线（旧债冻结，新增必红）"]
    G["提交前快速检查 + CI 完整门禁"]
  end
  subgraph L["3. 演进闭环"]
    direction TB
    P["事故复盘 → 测试 + 规则 + 门禁"]
    V["已发布格式只追加，不覆盖"]
  end
  C --> E --> L --> C
```

| 归属层 | 放什么 | 绝不放什么 | 深入指南 |
|---|---|---|---|
| `AGENTS.md`（`CLAUDE.md` 用 `@AGENTS.md`） | 常驻规则，1–3 行 + 链接 | 故事、教程、重复摘抄 | [information-architecture.md](skills/sustainable-engineering/references/information-architecture.md) |
| `docs/` | 当前事实：架构、模块契约、手册、复盘 | 决策理由、计划、“以前/不再” | [defensive-habits.md](skills/sustainable-engineering/references/defensive-habits.md) · [evolution-and-incidents.md](skills/sustainable-engineering/references/evolution-and-incidents.md) |
| `.agents/notes/{lifecycle}/{class}/` | 决策动机与被放弃方案 | 当下接口手册、`INDEX.md` | [agent-notes.md](skills/sustainable-engineering/references/agent-notes.md) |
| 自动化检查（Hooks / Scripts / CI） | 重复两次以上的评审意见 | 没人跑的摆设检查 | [mechanical-enforcement.md](skills/sustainable-engineering/references/mechanical-enforcement.md) · [review-and-audit.md](skills/sustainable-engineering/references/review-and-audit.md) |

---

## 🪜 渐进式落地：不要第一天上全套

每级独立生效，按规模停在对应级别即可（**线上事故或正在致障的缺陷优先，可随时提前启用复盘或单条棘轮**）：

| 阶段 | 投入 | 落地内容 |
|---|---|---|
| **Day 1** | 15 分钟 | `AGENTS.md` + `CLAUDE.md`（`@AGENTS.md`）；`.agents/notes/` 与首篇决策笔记（老项目升级请将 [模板](skills/sustainable-engineering/templates/AGENTS.md) 新规合入根 `AGENTS.md`） |
| **Week 1** | 1–2 小时 | 预算、笔记、链接检查进 CI 并造错验红灯；一页 `docs/architecture.md` |
| **团队成长** | 持续 | 重复评论转门禁；棘轮冻旧债；`CODEOWNERS`、本地 hook、防御习惯与复盘 |
| **规模化** | 持续 | 编号准则、生成目录 + `--check`、已发布格式与归档笔记只追加、Linter 棘轮 |

详见 [adoption-ladder.md](skills/sustainable-engineering/references/adoption-ladder.md) 与 [13 份开箱模板](skills/sustainable-engineering/templates/)。

<details>
<summary>查看完整仓库结构与独立脚本运行示例</summary>

```text
skills/
├── sustainable-engineering/   # 核心治理：SKILL.md、7 篇参考、13 份模板、4 个脚本
├── doc-stewardship/           # 文档管家：增量同步、定期剪枝与 docs-context.mjs
├── unslop/                    # 人话简报、术语信达雅、注释分流与去 AI 腔
└── adversarial-review/        # 只读复现审查，核查搜索之外的影响范围
tests/scripts.test.mjs         # 正/反向对照与独立隔离测试
.agents/notes/                 # 本仓库自身的设计决策记录
```

脱离 Agent 直接运行脚本：

```sh
S=~/.agents/skills/sustainable-engineering/scripts   # Claude 插件安装在 ~/.claude/plugins/cache/ 下
node "$S/verify-agent-notes.mjs" --root .
node "$S/verify-doc-budgets.mjs" --root . --list
node "$S/verify-md-links.mjs" --root .
node "$S/ratchet-baseline.mjs" --root . --help
```

</details>

---

## 🧪 自举与验证

本仓库按自身规则维护（[AGENTS.md](AGENTS.md)、[.agents/notes/](.agents/notes/README.md)）：

- **158 项正/反向对照与隔离测试**（Node 18 / 22+ CI 验证）
- **Claude Code / Codex / Antigravity 三方对抗评审通过**

---

## 🤝 参与贡献

改动前请阅读 [AGENTS.md](AGENTS.md)，提交前运行：

```sh
node --test tests/*.test.mjs
node skills/sustainable-engineering/scripts/verify-doc-budgets.mjs --manifest .github/doc-budgets.manifest.json
node skills/sustainable-engineering/scripts/verify-md-links.mjs
node skills/sustainable-engineering/scripts/verify-agent-notes.mjs
```

---

## 🙏 致谢与出处

- [**DeepSeek Harness**](https://github.com/deepseek-ai/deepseek-harness)：`AGENTS.md` 分层、One Home Per Fact、Agent Notes 生命周期、字数预算、棘轮基线、防御习惯与测试原则均提炼自其公开源码。
- [**Lauren Tan (`@poteto`) / `pstack`**](https://github.com/cursor/plugins/tree/main/pstack)（MIT）：默认无注释、去 AI 腔与 Diátaxis 准则、只读复现审查与影响范围验证受其启发。
- **Linux.do 社区文章**[《从 DSH 源码看 DeepSeek Harness 团队是如何维护项目的》](https://linux.do/t/topic/2904342)：事实与因果分离框架。

## 📄 License

[MIT](LICENSE)
