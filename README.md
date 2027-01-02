# Sustainable Engineering

[English](README.en.md) · [CI](https://github.com/hewenyu/dsh-osc/actions/workflows/verify.yml) · [MIT](LICENSE)

一个给长期维护项目用的 [Agent Skill](skills/sustainable-engineering/SKILL.md)。新会话不必翻聊天记录，就能查到项目为什么这样设计、哪些行为不能改，以及上一次漏掉的问题怎样复现。

## 安装

```sh
npx skills add hewenyu/dsh-osc
```

全局安装加 `-g`。Claude Code 插件市场：

```text
/plugin marketplace add hewenyu/dsh-osc
/plugin install sustainable-engineering@dsh-osc
```

手动全新安装到 Codex 用户目录。项目级用 `.agents/skills`，Antigravity 用户目录用 `~/.gemini/config/skills`。

```sh
DEST=~/.agents/skills
( set -e; TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
  git clone --depth 1 https://github.com/hewenyu/dsh-osc.git "$TMP"
  mkdir -p "$DEST"; test ! -e "$DEST/sustainable-engineering"
  cp -R "$TMP/skills/sustainable-engineering" "$DEST/" )
```

2.0 只发布一个入口。升级时先核对本地修改，再卸载原来分别安装的插件或副本，完整安装新目录。已复制进业务仓的脚本、项目说明和 CI 不会自动更新。

## 从一次变更开始

例如：把 Go 服务返回的一个字段改成可选。先查 TS 客户端怎样区分“缺失”和“空值”，再让真实客户端读两种响应。保留一个会失败的反例，并核对失败原因。新会话可用同一个用例复查，不必相信上一次的总结。

| 任务 | 可直接交给 agent 的要求 |
|---|---|
| 接手项目 | 读常驻规则、验收清单和涉及这些路径的决策。列出冲突，不猜需求。 |
| 改功能或修故障 | 找到根因，先复现，再改实现、测试和契约。大范围搬迁单独提交。 |
| 优化热点 | 估算硬件下界，测真实入口和规模增长。比较多种方案，只保留输出正确且有实测收益的改动。 |
| 文档与清理 | 只更新受影响的段落，把真正的限制写成测试。只要求解释时不改文件。 |
| 只读评审 | 用独立证据核查关键假设，区分环境故障和产品失败。 |
| 验收与复盘 | 在干净检出中重跑旧用例，核对人工签字，把重复返工变成项目检查。 |

新项目按[接入顺序](skills/sustainable-engineering/references/adoption-ladder.md)选择[模板](skills/sustainable-engineering/templates/)。常驻规则写入 `AGENTS.md`，现行契约放在文档里，取舍和被放弃的方案放进决策记录。

## 工具

十个脚本只用 Node.js 24+ 内置模块，可单独复制。均支持 `--root`、`--help`、`--version`。退出码 0 表示成功，1 表示发现违规，2 表示用法或配置有误。

| 脚本 | 用途 |
|---|---|
| [docs-context.mjs](skills/sustainable-engineering/scripts/docs-context.mjs) | 按路径找到需要看的章节、关联文件和未覆盖范围 |
| [verify-agent-notes.mjs](skills/sustainable-engineering/scripts/verify-agent-notes.mjs) | 查询和校验决策，识别被替代的记录 |
| [verify-doc-budgets.mjs](skills/sustainable-engineering/scripts/verify-doc-budgets.mjs) | 校验中英文字数和预算变化 |
| [verify-md-links.mjs](skills/sustainable-engineering/scripts/verify-md-links.mjs) | 检查相对链接和锚点 |
| [verify-governance-tree.mjs](skills/sustainable-engineering/scripts/verify-governance-tree.mjs) | 检查指令、命令引用、双语文档和发布约束 |
| [verify-diff-hygiene.mjs](skills/sustainable-engineering/scripts/verify-diff-hygiene.mjs) | 报告应删除的注释和不合规的检查抑制指令 |
| [ratchet-baseline.mjs](skills/sustainable-engineering/scripts/ratchet-baseline.mjs) | 冻结已有技术债，拦截新增问题 |
| [verify-review-proof.mjs](skills/sustainable-engineering/scripts/verify-review-proof.mjs) | 执行评审证据，核对引用、诊断和工作区快照 |
| [verify-acceptance.mjs](skills/sustainable-engineering/scripts/verify-acceptance.mjs) | 重跑验收条件、历史反例和复盘检查 |
| [sync-governance.mjs](skills/sustainable-engineering/scripts/sync-governance.mjs) | 比较或升级项目复制的脚本 |

## 本仓库如何自检

本仓库按 [AGENTS.md](AGENTS.md) 和[验收清单](.github/acceptance.json)维护自己。测试会在临时目录中安装整个 skill，实际运行十个工具，检查中英文入口与文档路由，并故意引入错误来证明检查有效。

```sh
node --test tests/*.test.mjs
node skills/sustainable-engineering/scripts/verify-acceptance.mjs --project --base origin/master --timeout-ms 60000
node benchmarks/context.mjs
```

在有完整历史的干净检出中验收，基准换成实际目标分支。只有 `ready: true` 表示已登记要求通过。评审和验收会以当前用户的权限执行命令，先审查输入。性能对照可给最后一条命令传入两个版本的 `docs-context.mjs` 路径，程序逐次核对结果。

## 来源

仓库记忆与治理参考 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)，清理与独立评审参考 [pstack](https://github.com/cursor/plugins/tree/main/pstack)。两者都不是运行依赖。
