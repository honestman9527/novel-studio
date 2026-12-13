# novel-studio · 中文小说写作助手

面向**短篇 / 中篇 / 长篇中文小说**的通用 Agent Skill。不绑定特定工作区、目录结构或发布平台，任何支持 [Agent Skills 规范](https://agentskills.io/specification) 的助手（pi、Claude Code 等）均可使用。

两个核心职责：

1. **把小说写好** —— 流派节奏适配、写作铁律、POV 纪律、场景节拍、文风锚点、连贯性核对、去 AI 味、审稿报告
2. **把该记的记下来** —— 设定 / 人物 / 大纲 / 词典 / 伏笔 / 时间线 / 进度 / 摘要档案，草稿与定稿隔离更新，支持 50 章以上超长篇按卷拆分与定向检索

## 目录结构

```
novel-studio/
├── SKILL.md                  技能入口：篇幅定位、目录约定、工作流、红线
├── references/
│   ├── craft.md              写作技法手册（流派开关/铁律/POV/节拍/连贯性八项/去AI味/审稿格式）
│   ├── examples.md           去 AI 味与语感改写对照样本（新书定调/润色时按需查阅）
│   └── memory.md             档案规范（各档案格式 + 草稿/定稿两阶段更新 + 超长篇检索 + 吃书联动）
├── templates/                可复制档案骨架（填写后删除指导注释）
│   ├── settings.md           立项卡（含流派/POV）+ 文风锚点 + 世界观/规则
│   ├── characters.md         人设卡 + 语言指纹 + 执念弱点 + 情绪/关系轨迹
│   ├── outline.md            全书纲 + 卷纲/章纲（中短篇含设定词典）
│   ├── glossary.md           独立设定与事实词典（50 章以上长篇推荐）
│   ├── ideas.md              灵感本（未采用点子）
│   ├── chapter-template.md   章节模板（含 POV 与场景节拍提示）
│   └── tracking/
│       ├── foreshadowing.md  伏笔表（埋点 → 回收）
│       ├── timeline.md       时间线 + 知情人名单 + 世界状态
│       ├── progress.md       进度档（含草稿待落盘变更栏）
│       └── summaries.md      章节摘要（超长篇可拆为 summaries/vol-*.md）
├── scripts/
│   ├── novel_check.py        项目体检脚本（Python ≥3.8，仅标准库，支持 uv run）
│   ├── novel_check.mjs       项目体检脚本 JS 版（零依赖，兼容 Node ≥18 / Bun / Deno）
│   ├── novel_context.py      长篇上下文按需打包助手（可选，Python ≥3.8，支持 uv run）
│   └── novel_context.mjs     长篇上下文按需打包助手 JS 版（可选，零依赖）
└── tests/
    ├── test_novel_check.py   Python 脚本单元测试（标准库 unittest）
    └── test_novel_check.mjs  JS 脚本单元测试与 Python/JS 输出一致性校验（node:test）
```

## 安装

下载该仓库并命名为 `novel-studio`，放进合适的技能目录（以 pi 为例）：

```sh
# pi / Agent Skills 通用
cp -r novel-studio <项目>/.pi/skills/        # 项目级
cp -r novel-studio ~/.pi/agent/skills/       # 用户级（pi）
cp -r novel-studio <项目>/.agents/skills/    # Agent Skills 通用位置
```

无外部依赖；脚本同时支持 **Python（≥3.8）**、**`uv`**（未装系统 Python 时自动回退）以及 **JavaScript 运行时（Node.js ≥18 / Bun / Deno）**。

## 使用

对助手说「开新书」「写第 N 章」「续写」「润色这章」「改第 3 章设定」「审稿 / 查伏笔」即可触发；pi 中也可显式调用：

```
/skill:novel-studio 帮我开一本 10 万字的悬疑中篇
```

### 工作流一览

| 场景 | 流程 |
|---|---|
| 开新书 | 一次问清定位（含流派节奏与 POV）→ 复制模板建档案 → 大纲确认 → 前 1–2 章定稿后沉淀文风锚点 |
| 写章 / 续写 | 写前必读（超长篇定向检索）→ 备选走向 + 一句话章纲 + 场景节拍 → 正文 → 草稿态体检 → 用户定稿后再落盘正式档案 |
| 修改 / 润色 | 单章最小修改，风格跟随原稿，去 AI 味给「原句 → 改后」对照；跨章吃书先出上下游影响清单 |
| 审稿 / 连贯性 | 八项核对（含 POV 切头）+ 伏笔与词典双盘点，只出报告不重写，问题分三档判定 |

### 书目录约定（默认，可随用户既有结构调整）

```
<书名>/
├── settings.md / characters.md / outline.md / glossary.md（长篇推荐）/ ideas.md
├── tracking/（foreshadowing / timeline / progress / summaries.md 或 summaries/vol-*.md）
└── chapters/NNN-标题.md
```

档案按篇幅裁剪：短篇可简化为 `archive.md` + 单个正文文件；长篇**必须**维护时间线、知情人名单、章节摘要，50 章以上按卷拆分并采用定向检索。详见 [references/memory.md](references/memory.md)。

## 体检与打包脚本

只读，零第三方依赖。兼容英文默认命名、中文旧名（`设定.md`、`追踪/`、`正文/第NNN章-*.md`）、短篇单文件、独立 `glossary.md` 与分卷 `tracking/summaries/*.md`。

运行时按序支持 **Python ≥3.8** → **`uv run --no-project`**（`.py` 内嵌 PEP 723 元数据）→ **JS 运行时**（`node` ≥18 / `bun` / `deno run --allow-read`，改跑等价 `.mjs`）：

```sh
# 项目体检（退出码：0 无错误 / 1 有错误 / 2 参数问题）
python scripts/novel_check.py <书目录> [--tier short|medium|long] [--json]
uv run --no-project scripts/novel_check.py <书目录> [--tier short|medium|long] [--json]
node scripts/novel_check.mjs <书目录> [--tier short|medium|long] [--json]
```

检查项：
- 纯正文汉字数（排除标题与注释，查异常短章，跳过楔子/序章/番外）
- 按档位查档案齐全度、残留 `<!-- -->` 模板注释、章号重号/断号
- 伏笔表字段与逾期（支持范围/卷号，**主线逾期报错**）及词典「计划揭示」逾期
- 长篇摘要覆盖率（兼容分卷，宽容当前草稿章）与进度档同步
- 活跃档案偏胖提醒（超 ~1.2 万字或单文件摘要超 40 章时温和提示拆档）
- AI 味启发式扫描（非重叠标记词密度 + 叙事段首重复，仅提示，人工复核）

输出示例：

```
== 小说体检：/path/to/我的书 ==
  档位：长篇（settings.md）
  章节数：42；累计汉字：118000
  单章字数：最短 2450 / 最长 3420 / 平均 2810（目标单章下限 2500）
  伏笔：待回收 7 条，其中逾期 1 条
  设定词典：已登记 28 条，其中待揭示逾期 0 条
-- 结果：1 错误 / 2 警告 --
  ❌ 伏笔 F001「青铜钥匙」计划第38章前回收，现已写到第42章仍待回收（主线坑必收）
  ⚠️  第41章 缺摘要
  ⚠️  进度档写「第40章」，实际最新为第42章，进度未同步
```

### 长篇上下文按需打包（50 章+可选）

长篇档案变胖时，按字数预算切出出场人物、活跃伏笔、命中词典与早期摘要（大章制自动降级更早章节为摘要）；支持同上 `python` / `uv run --no-project` / `node`（`.mjs`）：

```sh
python scripts/novel_context.py <书目录> [--chapter N] [--chars 人物1,人物2] [--keywords 词1,词2] [--budget 15000]
node scripts/novel_context.mjs <书目录> [--chapter N] [--chars 人物1,人物2] [--keywords 词1,词2] [--budget 15000]
```

### 运行单元测试

```sh
# Python 测试（或用 uv run --no-project python -m unittest discover -s tests -v）
python -m unittest discover -s tests -v

# JS 测试（含 Python/JS 输出一致性校验）
node --test tests/test_novel_check.mjs
```

## 设计原则

- **读者不知道 = 没写**：作者知道但正文没展示的，一律视为缺失
- **先登记后动笔**：数字、新名词、伏笔先入设定词典，禁止现场编造
- **严守 POV 边界**：有限视角禁止段内切头，角色不能凭空知晓无途径获得的秘密
- **钩必兑现**：回收或登记「弃用」，不得悬空
- **计划 / 草稿 ≠ 正式事实**：草稿先记进度栏，定稿后再落盘正式档案，备选剧情放灵感本
- **最小修改 & 风格跟随原稿**：不覆盖作者手改，语域与标点习惯以原稿和用户约定为准

## 许可

本项目采用 [MIT License](LICENSE)，供个人与团队自由使用、修改与分发。
