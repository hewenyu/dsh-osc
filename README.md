<div align="center">

# Sustainable Engineering

**让 AI 参与开发的工程长期演进、不滑向“屎山”**

面向 **Claude Code · Codex · Antigravity** 与人类开发者的工程治理 Agent Skills 套件<br/>
融合 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 仓库记忆体系与 [pstack](https://github.com/cursor/plugins/tree/main/pstack) 去噪审查纪律 · 技术栈无关 · 零依赖脚本

[![Verify](https://github.com/hewenyu/dsh-osc/actions/workflows/verify.yml/badge.svg)](https://github.com/hewenyu/dsh-osc/actions/workflows/verify.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 24](https://img.shields.io/badge/Node.js-%3E%3D24-339933)](skills/sustainable-engineering/scripts/)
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
/plugin install acceptance-gate@dsh-osc           # 可选：交付验收与会话清单核对
```

**Codex 与 Antigravity（手动克隆安装）**

```sh
DEST=~/.agents/skills             # Codex 用户全局；Antigravity 用 ~/.gemini/config/skills
( set -e; TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
  git clone --depth 1 https://github.com/hewenyu/dsh-osc.git "$TMP"
  mkdir -p "$DEST"; cp -R "$TMP/skills/sustainable-engineering" "$DEST/" )
```

- **按需装配**：除 [sustainable-engineering](skills/sustainable-engineering/SKILL.md) 外，可单独复制 [doc-stewardship](skills/doc-stewardship/SKILL.md)、[unslop](skills/unslop/SKILL.md)、[adversarial-review](skills/adversarial-review/SKILL.md)、[acceptance-gate](skills/acceptance-gate/SKILL.md)。
- **路径**：Codex 用 `~/.agents/skills/` 或 `<repo>/.agents/skills/`；Antigravity 用 `~/.gemini/config/skills/` 或 `<repo>/.agents/skills/`。

</details>

### 2. 五个正交 Skill 分工

| Skill | 何时调用 | 核心动作 |
|---|---|---|
| [`sustainable-engineering`](skills/sustainable-engineering/SKILL.md) | 搭治理、做特性、写复盘 | `AGENTS.md` 预算、人话与术语默认规范、决策笔记、棘轮、默认无注释 |
| [`doc-stewardship`](skills/doc-stewardship/SKILL.md) | 小 PR 后同步与剪枝 | `docs-context.mjs` 路由、增量补漏、按职责拆分高频改动文档 |
| [`unslop`](skills/unslop/SKILL.md) | 说人话、去机翻味、提 PR 前清稿 | 人话简报、拒“夹具/工件”硬译、晦涩注释促重构、警告转门禁、去 AI 腔 |
| [`adversarial-review`](skills/adversarial-review/SKILL.md) | 合 PR 前挑刺与查影响 | 只读复现问题 + 除搜调用处外运行代码验证安全条件 |
| [`acceptance-gate`](skills/acceptance-gate/SKILL.md) | 新会话开始、交付前、返工复盘 | 从 Git 读取旧用例，核对失败原因、签字状态与会话清单 |

本仓库把[验收规则](.github/acceptance.json)提交到 Git。新会话先读规则，交付前在干净工作区执行 `node skills/acceptance-gate/scripts/verify-acceptance.mjs --project --base origin/master`。只有 `ready: true` 表示项目验收通过。会话复盘核对两份清单，原始聊天记录留在本地。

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

内置 **10 个零依赖 Node.js 24+ 脚本**（核心 6 + 4 个配套技能各 1），可拷入 `<repo>/scripts/governance/` 接入 CI：

```text
$ node scripts/governance/verify-doc-budgets.mjs --list
ok       450 / 600      75% AGENTS.md
ok      1284 / 1500     86% skills/sustainable-engineering/SKILL.md
OVER    2410 / 2000    121% docs/AGENTS.md

$ node scripts/governance/ratchet-baseline.mjs --sarif eslint.sarif --base origin/main
ratchet-baseline failed: 1 new finding(s)
  [no-ts-any-cast] src/worker/shutdown.ts:42  const p = proc as any

$ node skills/unslop/scripts/verify-diff-hygiene.mjs --base origin/main
verify-diff-hygiene failed (1 blocking finding(s)):
  src/worker/shutdown.ts:42  [banned-ts-ignore] Replace @ts-ignore by fixing the boundary type...
```

| 脚本 | 守住什么 | 关键防绕过 |
|---|---|---|
| [`verify-doc-budgets.mjs`](skills/sustainable-engineering/scripts/verify-doc-budgets.mjs) | 字数上限（glob 与 CJK） | `--base` 禁抬上限与放宽覆盖 |
| [`verify-agent-notes.mjs`](skills/sustainable-engineering/scripts/verify-agent-notes.mjs) | 路径、状态、`Touches:`/`Supersedes:`、`--for-paths` | 替代旧笔记须归档、`--base` 冻历史 |
| [`ratchet-baseline.mjs`](skills/sustainable-engineering/scripts/ratchet-baseline.mjs) | 冻旧债、`match` 与 `--sarif` | `--base` 防放宽、`--carry-existing` |
| [`verify-md-links.mjs`](skills/sustainable-engineering/scripts/verify-md-links.mjs) | 相对链接与 CJK 锚点 | 默认跳过模板、严查 glob |
| [`verify-governance-tree.mjs`](skills/sustainable-engineering/scripts/verify-governance-tree.mjs) | 委托、活引用(`--check-refs`)、复盘、双语 | 禁软链/过期路径/缺脚本与参数 |
| [`sync-governance.mjs`](skills/sustainable-engineering/scripts/sync-governance.mjs) | 脚本版本/SHA-256 巡检 | `--check` 查漂移、`--apply` 升级 |
| [`docs-context.mjs`](skills/doc-stewardship/scripts/docs-context.mjs) | 路由、`#锚点` 切片、`coupled`、工作集预算 | 查锚点与耦合集、超字数阻断 |
| [`verify-diff-hygiene.mjs`](skills/unslop/scripts/verify-diff-hygiene.mjs) | 拦抑制符、横幅与裸标记 | 避开字符串/正则、快照验净 |
| [`verify-review-proof.mjs`](skills/adversarial-review/scripts/verify-review-proof.mjs) | 校 `file:line` 并实跑复现 | 失败剔除、防软链逃逸与变动即红 |
| [`verify-acceptance.mjs`](skills/acceptance-gate/scripts/verify-acceptance.mjs) | 跨会话重跑验收与回归用例 | `--record` 登记，`--project --base` 拦截漏项和改写 |

退出码：`0` 通过、`1` 违规、`2` 用法/配置错误（均支持 `--help` / `--version`）。

---

## 🧭 核心模型：四层归属

> **测试管当下，笔记管未来，复盘把每次漏到线上的问题变成两者。**

```mermaid
flowchart LR
  subgraph C["1. 上下文分层"]
    direction TB
    A["AGENTS.md<br/>常驻规则"]
    D["docs/<br/>当前事实"]
    N[".agents/notes/<br/>历史因果"]
  end
  subgraph E["2. 机械执行"]
    direction TB
    B["字数 / 链接 / 树 / 卫生"]
    R["棘轮基线（支持 SARIF）"]
    G["评审实跑 / 脚本同步"]
  end
  subgraph L["3. 演进闭环"]
    direction TB
    P["复盘 → 测试 + 规则 + 门禁"]
    V["发布格式只追加"]
  end
  C --> E --> L --> C
```

| 归属层 | 放什么 | 绝不放什么 | 深入指南 |
|---|---|---|---|
| `AGENTS.md`（`CLAUDE.md` 用 `@AGENTS.md`） | 1–3 行规则 + 链接 | 故事、重复摘抄 | [information-architecture.md](skills/sustainable-engineering/references/information-architecture.md) |
| `docs/` | 架构、契约、手册、复盘 | 决策理由、计划 | [defensive-habits.md](skills/sustainable-engineering/references/defensive-habits.md) · [evolution-and-incidents.md](skills/sustainable-engineering/references/evolution-and-incidents.md) |
| `.agents/notes/{lifecycle}/{class}/` | 决策与放弃方案 | 现状手册、`INDEX.md` | [agent-notes.md](skills/sustainable-engineering/references/agent-notes.md) |
| 自动化检查（Hooks / Scripts / CI） | 重复评审意见 | 摆设检查 | [mechanical-enforcement.md](skills/sustainable-engineering/references/mechanical-enforcement.md) · [review-and-audit.md](skills/sustainable-engineering/references/review-and-audit.md) |

---

## 🪜 渐进式落地：不要第一天上全套

每级独立生效（**线上事故优先，可提前启用复盘或棘轮**）：

| 阶段 | 投入 | 内容 |
|---|---|---|
| **Day 1** | 15 分钟 | `AGENTS.md` + `CLAUDE.md`；`.agents/notes/`（老项目请合入 [模板](skills/sustainable-engineering/templates/AGENTS.md)） |
| **Week 1** | 1–2 小时 | 预算、笔记、链接、树与卫生检查进 CI；一页 `<repo>/docs/architecture.md` |
| **团队成长** | 持续 | 棘轮冻旧债、`CODEOWNERS`、hook、复盘与实跑评审 |
| **规模化** | 持续 | 编号准则、生成目录、`--append-only`、SARIF、`sync-governance.mjs` |

详见 [adoption-ladder.md](skills/sustainable-engineering/references/adoption-ladder.md) 与 [13 份模板](skills/sustainable-engineering/templates/)。

<details>
<summary>仓库结构与独立运行</summary>

```text
skills/
├── sustainable-engineering/   # SKILL.md、7 参考、13 模板、6 脚本
├── doc-stewardship/           # 同步剪枝与 docs-context.mjs
├── unslop/                    # 人话简报与 verify-diff-hygiene.mjs
├── adversarial-review/        # 只读审查与 verify-review-proof.mjs
└── acceptance-gate/           # 验收复盘与 verify-acceptance.mjs
tests/                         # 并行正/反向对照与隔离测试
.agents/notes/                 # 设计决策记录
```

```sh
S=~/.agents/skills/sustainable-engineering/scripts
node "$S/verify-agent-notes.mjs" --root .
node "$S/verify-doc-budgets.mjs" --root . --list
node "$S/verify-md-links.mjs" --root .
node "$S/verify-governance-tree.mjs" --root .
node "$S/sync-governance.mjs" --root . --check
node "$S/ratchet-baseline.mjs" --root . --help
```

</details>

---

## 🧪 自举与验证

按自身规则维护（[AGENTS.md](AGENTS.md)、[.agents/notes/](.agents/notes/README.md)）：

- **并行正反例、契约一致性与隔离测试**（Node 24 CI）
- **Claude Code / Codex / Antigravity 三方对抗评审通过**

---

## 🤝 参与贡献

改动前读 [AGENTS.md](AGENTS.md)，提交前运行：

```sh
node --test tests/*.test.mjs
node skills/sustainable-engineering/scripts/verify-doc-budgets.mjs --manifest .github/doc-budgets.manifest.json
node skills/sustainable-engineering/scripts/verify-md-links.mjs
node skills/sustainable-engineering/scripts/verify-agent-notes.mjs --warn-words 900
node skills/sustainable-engineering/scripts/verify-governance-tree.mjs --bilingual README.md:README.en.md
node skills/doc-stewardship/scripts/docs-context.mjs --manifest .github/docs-ownership.manifest.json --check
node skills/unslop/scripts/verify-diff-hygiene.mjs --base master
```

---

## 🙏 致谢与出处

- [**DeepSeek Harness**](https://github.com/deepseek-ai/deepseek-harness)：`AGENTS.md` 分层、One Home Per Fact、Agent Notes 生命周期、字数预算、棘轮基线、防御习惯与测试原则均提炼自其公开源码。
- [**Lauren Tan (`@poteto`) / `pstack`**](https://github.com/cursor/plugins/tree/main/pstack)（MIT）：默认无注释、去 AI 腔与 Diátaxis 准则、只读复现审查与影响范围验证受其启发。
- **Linux.do 社区文章**[《从 DSH 源码看 DeepSeek Harness 团队是如何维护项目的》](https://linux.do/t/topic/2904342)：事实与因果分离框架。

## 📄 License

[MIT](LICENSE)
