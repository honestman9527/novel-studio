import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import * as nc from "../scripts/novel_check.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CHECK_JS = path.join(ROOT, "scripts", "novel_check.mjs");
const CTX_JS = path.join(ROOT, "scripts", "novel_context.mjs");
const CHECK_PY = path.join(ROOT, "scripts", "novel_check.py");
const CTX_PY = path.join(ROOT, "scripts", "novel_context.py");

function withTempBook(files, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "novel-studio-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const p = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content, "utf8");
    }
    return fn(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function runJsCli(scriptPath, book, extraArgs = [], { json = true } = {}) {
  const args = [scriptPath, book, ...(json ? ["--json"] : []), ...extraArgs];
  const proc = spawnSync(process.execPath, args, { encoding: "utf8" });
  const data = json && proc.stdout.trim() ? JSON.parse(proc.stdout) : null;
  return { code: proc.status, data, stdout: proc.stdout, stderr: proc.stderr };
}

function detectPythonRunner() {
  const candidates = [
    ["python3", ["--version"]],
    ["python", ["--version"]],
    ["py", ["-3", "--version"]],
    ["uv", ["run", "--no-project", "python", "--version"]],
  ];
  for (const [cmd, probeArgs] of candidates) {
    const res = spawnSync(cmd, probeArgs, { encoding: "utf8" });
    if (res.status === 0 && /Python 3\./.test(`${res.stdout}${res.stderr}`)) {
      if (cmd === "uv") return { cmd: "uv", prefix: ["run", "--no-project"] };
      if (cmd === "py") return { cmd: "py", prefix: ["-3"] };
      return { cmd, prefix: [] };
    }
  }
  return null;
}

test("extractField handles bold and comments", () => {
  const md = `
# 设定
- **篇幅档位**：**长篇**
- 单章字数：3000–4000 字 <!-- 留作参考 -->
- 空白字段：<!-- 注释不应匹配 -->
- **当前章节**：第 12 章（草稿）
`;
  assert.equal(nc.extractField(md, "篇幅档位"), "长篇");
  assert.equal(nc.extractField(md, "单章字数"), "3000–4000 字");
  assert.equal(nc.extractField(md, "空白字段"), null);
  assert.equal(nc.extractField(md, "当前章节"), "第 12 章（草稿）");
});

test("parseTargetChapter handles ranges and volumes", () => {
  const cases = [
    ["第50章", 50],
    ["第50章前后", 50],
    ["第30–50章", 50],
    ["第30-50章", 50],
    ["第2卷第50章", 50],
    ["第2卷（约第40-50章）", 50],
    ["第2卷末尾", null],
    ["第二卷", null],
    ["大结局", null],
    ["30-50", 50],
    ["45", 45],
    ["", null],
  ];
  for (const [raw, expected] of cases) {
    assert.equal(nc.parseTargetChapter(raw), expected, `input: ${raw}`);
  }
});

test("countChars excludes headings and comments", () => {
  const text = "# 第001章 标题不算字\n\n<!-- 注释不算字 -->\n正文五个字。\n";
  assert.equal(nc.countChars(text, { excludeHeadings: true }), 5);
});

test("aiScan avoids double counting", () => {
  const text = "# 第001章\n\n他眼中闪过一丝冷意，空气仿佛凝固，嘴角勾起一抹冷笑。\n";
  const res = nc.aiScan(text);
  assert.equal(res.total, 3);
  assert.deepEqual(res.hits, {
    眼中闪过一丝: 1,
    空气仿佛: 1,
    嘴角勾起一抹: 1,
  });
});

test("aiScan dialogue and character prefix noise reduction", () => {
  const dialogue = Array.from({ length: 10 }, () => "“你今天去了哪里？我等了你足足两个时辰。”").join("\n\n");
  assert.deepEqual(nc.aiScan(dialogue).repeated, []);

  const openers = [
    "夜风", "街巷", "远山", "石阶", "灯火", "雨点", "瓦檐", "更夫", "马蹄", "柴门",
    "屋顶", "茶肆", "城墙", "钟声", "残月", "青石", "竹影", "窗纸", "铁链", "江水", "暮色",
  ];
  const paras = [
    ...Array.from({ length: 4 }, (_, i) => `林墨缓步走到窗前，看见远处街角灯火渐次熄灭第${i}回。`),
    ...openers.map((op) => `${op}掠过城北小巷，远处传来打更人稀疏的梆子声与犬吠。`),
  ];
  assert.deepEqual(nc.aiScan(paras.join("\n\n"), new Set(["林墨"])).repeated, []);

  const monotone = [
    ...Array.from({ length: 5 }, (_, i) => `他看着桌上的冷茶，心里盘算着明天进城怎么应付债主第${i}回。`),
    ...openers.slice(0, 5).map((op) => `${op}在窗外越聚越厚，屋檐积水沿着青砖一路淌进院子。`),
  ];
  const resMono = nc.aiScan(monotone.join("\n\n"));
  assert.ok(resMono.repeated.some(([k, n]) => k === "他看" && n === 5));
});

test("CLI: short single file book", () => {
  const body = "雨下了一整夜，巷口的路灯忽明忽暗，他推开门发现桌上多了一把生锈的钥匙。".repeat(20);
  withTempBook(
    {
      "archive.md": "# 档案\n- **篇幅档位**：短篇\n",
      "雨夜.md": `# 雨夜\n\n${body}\n`,
    },
    (book) => {
      const { code, data, stderr } = runJsCli(CHECK_JS, book);
      assert.equal(code, 0, stderr);
      assert.equal(data.tier, "short");
      assert.equal(data.chapters.length, 1);
      assert.equal(data.chapters[0].name, "雨夜.md");
      assert.ok(data.totalChars > 500);
      assert.deepEqual(data.errors, []);
      assert.deepEqual(data.warnings, []);
    },
  );
});

test("CLI: long book draft, split summaries, glossary and bold fields", () => {
  const chapBody = "城门在暮色里缓缓合拢，守军提着灯笼巡过箭垛，北风卷起尘沙拍在城砖上。".repeat(35);
  const summaryBody = "本章主角抵达北城，发现城门提前关闭，从老驿卒口中得知粮道生变，遂决定连夜潜入暗渠查探真相，并留下一枚铜符作为后续联络凭证。";
  withTempBook(
    {
      "settings.md": "# 《北城录》设定\n- **篇幅档位**：**长篇**\n- **单章字数**：1000–1500 字\n",
      "characters.md": "# 人物\n## 林墨 · 沉稳驿使\n",
      "outline.md": "# 大纲\n## 全书主线\n追查粮道真相。\n",
      "glossary.md": [
        "# 设定与事实词典",
        "",
        "| 名词/事实 | 类别 | 首现章 | 读者已知 | 完整真相 | 计划揭示 |",
        "|---|---|---|---|---|---|",
        "| 铜符 | 物品 | 第1章 | 驿站信物 | 军机密令 | 第2章 |",
        "| 黑雾谷 | 地点 | 第1章 | 禁地 | 藏兵谷 | 已揭示(第2章) |",
      ].join("\n"),
      "tracking/foreshadowing.md": [
        "# 伏笔追踪",
        "",
        "| 编号 | 伏笔 | 埋点章 | 计划回收章 | 重要度 | 状态 |",
        "|---|---|---|---|---|---|",
        "| F001 | 暗渠铁门 | 第1章 | 第2–4章 | 主线 | 待回收 |",
        "| F002 | 失踪驿卒 | 第1章 | 第2卷第10章 | 主线 | 待回收 |",
      ].join("\n"),
      "tracking/timeline.md": "# 时间线\n## 主时间线\n- Day1 抵北城（第1章）\n",
      "tracking/progress.md": "# 进度\n- **当前章节**：第 3 章（草稿）\n- 草稿待落盘变更：第3章新增密道口设定\n",
      "tracking/summaries/vol-01.md": `# 第一卷摘要\n\n## 第001章 入城\n${summaryBody}\n\n## 第002章 暗渠\n${summaryBody}\n`,
      "chapters/000-楔子.md": "# 楔子\n\n十年前的一场大雪埋住了北城旧驿。\n",
      "chapters/001-入城.md": `# 第001章 入城\n\n${chapBody}\n`,
      "chapters/002-暗渠.md": `# 第002章 暗渠\n\n${chapBody}\n`,
      "chapters/003-密道.md": `# 第003章 密道\n\n${chapBody}\n`,
    },
    (book) => {
      const { code, data, stderr } = runJsCli(CHECK_JS, book);
      assert.equal(code, 0, stderr);
      assert.equal(data.tier, "long");
      assert.equal(data.isDraft, true);
      assert.equal(data.targetChapterChars, 1000);
      assert.deepEqual(data.errors, []);
      assert.ok(!data.warnings.some((w) => w.includes("楔子")));
      assert.ok(!data.warnings.some((w) => w.includes("第3章 缺摘要")));
      assert.ok(data.warnings.some((w) => w.includes("词典「铜符」")));
      assert.ok(data.infos.some((i) => i.includes("草稿态")));

      fs.writeFileSync(path.join(book, "tracking/progress.md"), "# 进度\n- **当前章节**：第 3 章（已定稿）\n", "utf8");
      const res2 = runJsCli(CHECK_JS, book);
      assert.equal(res2.code, 0);
      assert.equal(res2.data.isDraft, false);
      assert.ok(res2.data.warnings.some((w) => w.includes("第3章 缺摘要")));

      const txt = runJsCli(CHECK_JS, book, [], { json: false });
      assert.equal(txt.code, 0, txt.stderr);
      assert.ok(txt.stdout.includes("小说体检："));
      assert.ok(txt.stdout.includes("设定词典：已登记 2 条"));
    },
  );
});

test("CLI: main foreshadowing overdue and leftover comments", () => {
  const body = "长夜未央，灯影摇曳，他在案前翻开了最后一页旧账簿。".repeat(30);
  withTempBook(
    {
      "settings.md": "# 设定\n- 篇幅档位：中篇\n<!-- 忘了删的注释 -->\n",
      "characters.md": "# 人物\n",
      "outline.md": "# 大纲\n",
      "tracking/foreshadowing.md": [
        "| 编号 | 伏笔 | 埋点章 | 计划回收章 | 重要度 | 状态 |",
        "|---|---|---|---|---|---|",
        "| F001 | 青铜钥匙 | 第1章 | 第1–2章 | 主线 | 待回收 |",
      ].join("\n"),
      "tracking/progress.md": "# 进度\n- 当前章节：第3章（已定稿）\n",
      "chapters/001-一.md": `# 第001章 一\n\n${body}\n`,
      "chapters/002-二.md": `# 第002章 二\n\n${body}\n`,
      "chapters/003-三.md": `# 第003章 三\n\n${body}\n`,
    },
    (book) => {
      const { code, data } = runJsCli(CHECK_JS, book);
      assert.equal(code, 1);
      assert.ok(data.errors.some((e) => e.includes("F001") && e.includes("主线坑必收")));
      assert.ok(data.warnings.some((w) => w.includes("模板注释") && w.includes("settings.md")));
    },
  );
});

test("CLI: Chinese legacy filenames compatibility", () => {
  const body = "山雨欲来风满楼，古道边茶棚的布幡被吹得猎猎作响。".repeat(30);
  withTempBook(
    {
      "设定.md": "# 设定\n- 篇幅档位：中篇\n",
      "人物.md": "# 人物\n",
      "大纲.md": "# 大纲\n",
      "追踪/伏笔.md": [
        "| 编号 | 伏笔 | 埋点章 | 计划回收章 | 重要度 | 状态 |",
        "|---|---|---|---|---|---|",
        "| F001 | 玉佩 | 第1章 | 第10章 | 主线 | 待回收 |",
      ].join("\n"),
      "追踪/进度.md": "# 进度\n- 当前章节：第1章（已定稿）\n",
      "追踪/时间线.md": "# 时间线\n",
      "追踪/章节摘要.md": "# 摘要\n## 第1章 茶棚\n足够长的摘要内容。",
      "正文/第001章-茶棚.md": `# 第001章 茶棚\n\n${body}\n`,
    },
    (book) => {
      const { code, data, stderr } = runJsCli(CHECK_JS, book);
      assert.equal(code, 0, stderr);
      assert.equal(data.tier, "medium");
      assert.deepEqual(data.errors, []);
      assert.deepEqual(data.warnings, []);
    },
  );
});

test("templates are parseable", () => {
  for (const rel of ["templates/outline.md", "templates/glossary.md", "templates/tracking/foreshadowing.md"]) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const tables = nc.parseTables(text);
    assert.ok(tables.length >= 1, `${rel} 应包含至少一个有效 Markdown 表格`);
  }
});

test("CLI: archive bloat warning is gentle and non-blocking", () => {
  const body = "秋风扫过青石街，茶铺门帘微微晃动。".repeat(30);
  const bigChars =
    "# 人物\n\n" +
    Array.from(
      { length: 45 },
      (_, i) => `## 路人${i} · 临时配角\n- 简介：${"这是一段冗长的人物设定背景描述用于测试膨胀提示。".repeat(15)}`,
    ).join("\n\n");
  const manySums =
    "# 章节摘要\n\n" +
    Array.from(
      { length: 44 },
      (_, i) =>
        `## 第${String(i + 1).padStart(3, "0")}章 标题\n这是一段满五十汉字的章节摘要内容，记录主角在城中调查旧案并发现新线索的经过与后续安排，用于测试单文件摘要超章提示。`,
    ).join("\n\n");

  withTempBook(
    {
      "settings.md": "# 设定\n- 篇幅档位：长篇\n",
      "characters.md": bigChars,
      "outline.md": "# 大纲\n",
      "tracking/foreshadowing.md": [
        "| 编号 | 伏笔 | 埋点章 | 计划回收章 | 重要度 | 状态 |",
        "|---|---|---|---|---|---|",
        "| F001 | 线索 | 第1章 | 第100章 | 主线 | 待回收 |",
      ].join("\n"),
      "tracking/timeline.md": "# 时间线\n",
      "tracking/progress.md": "# 进度\n- 当前章节：第1章（已定稿）\n",
      "tracking/summaries.md": manySums,
      "chapters/001-开端.md": `# 第001章 开端\n\n${body}\n`,
    },
    (book) => {
      const { code, data, stderr } = runJsCli(CHECK_JS, book);
      assert.equal(code, 0, stderr);
      assert.deepEqual(data.errors, []);
      assert.ok(data.warnings.some((w) => w.includes("tracking/summaries.md") && w.includes("按卷拆")));
      assert.ok(data.warnings.some((w) => w.includes("characters.md") && w.includes("archive/")));
    },
  );
});

test("CLI: novel_context.mjs slices large book within budget and matches Python output", () => {
  const charsMd =
    "# 人物\n\n## 林墨 · 沉稳驿使\n- 语言指纹：克制短句\n\n## 苏青 · 账房先生\n- 语言指纹：爱算旧账\n\n" +
    Array.from(
      { length: 25 },
      (_, i) => `## 路人甲${i} · 无关配角\n- 简介：${"这是不出场配角的详细背景说明与过往经历。".repeat(10)}`,
    ).join("\n\n");

  const glossaryRows = [
    "| 青铜钥匙 | 物品 | 第1章 | 旧钥匙 | 开启北城暗库 | 第55章 |",
    "| 寒霜丹 | 丹药 | 第2章 | 疗伤药 | 含慢性寒毒 | 第13章 |",
    ...Array.from({ length: 25 }, (_, i) => `| 杂项词条${i} | 杂项 | 第1章 | 普通物品 | 无特殊 | 第200章 |`),
  ];
  const glossaryMd =
    "# 设定与事实词典\n\n| 名词/事实 | 类别 | 首现章 | 读者已知 | 完整真相 | 计划揭示 |\n|---|---|---|---|---|---|\n" +
    glossaryRows.join("\n") +
    "\n";

  const outlineMd = [
    "# 大纲",
    "",
    "## 全书主线",
    "追查北城旧案。",
    "",
    "## 章纲",
    "",
    "| 章 | 标题 | POV | 核心事件 | 目标/阻碍/结果/代价 | 承接上章 | 章尾钩 | 出场人物 |",
    "|---|---|---|---|---|---|---|---|",
    "| 11 | 夜访 | 林墨 | 核查账册 | 查账 | — | 账页缺失 | 林墨、苏青 |",
    "| 12 | 暗库 | 林墨 | 用青铜钥匙探库 | 找证据 | 账页线索 | 铁门反锁 | 林墨、苏青 |",
  ].join("\n");

  const fbMd = [
    "# 伏笔追踪",
    "",
    "| 编号 | 伏笔 | 埋点章 | 计划回收章 | 重要度 | 状态 |",
    "|---|---|---|---|---|---|",
    "| F001 | 旧线索 | 第1章 | 第5章 | 支线 | ✅已回收(第5章) |",
    "| F002 | 暗库铁门 | 第3章 | 第15章 | 主线 | 待回收 |",
  ].join("\n");

  const vol1Sum = [
    "# 第一卷摘要",
    "",
    "## 本卷梗概",
    "第一卷林墨入北城查粮案，结识苏青并发现暗库线索。",
    "",
    "## 第003章 初见青铜钥匙",
    "林墨在旧驿暗格里拾得青铜钥匙，苏青提醒此物与北城暗库有关，两人约定查清来历。",
    "",
    "## 第010章 大章前奏",
    "第10章主要交代城防换岗与暗流涌动的局势，林墨确认次日潜入路线。",
    "",
    "## 第011章 夜访账房",
    "林墨与苏青核对旧账发现缺失三页，锁定暗库方位。",
  ].join("\n");

  const bigChap = "冷雨打在屋檐上，灯芯啪地爆出一个火花，林墨按住腰间旧刀。".repeat(100);

  withTempBook(
    {
      "settings.md": "# 《北城录》设定\n- 篇幅档位：长篇\n- 叙事视角（POV）：第三人称单POV（林墨）\n",
      "characters.md": charsMd,
      "outline.md": outlineMd,
      "glossary.md": glossaryMd,
      "tracking/foreshadowing.md": fbMd,
      "tracking/timeline.md": "# 时间线\n## 主时间线\n- Day1 入北城（第1章）\n",
      "tracking/progress.md": "# 进度\n- 当前章节：第11章（已定稿）\n",
      "tracking/summaries/vol-01.md": vol1Sum,
      "chapters/010-大章前奏.md": `# 第010章 大章前奏\n\n${bigChap}\n`,
      "chapters/011-夜访账房.md": `# 第011章 夜访账房\n\n${bigChap}\n`,
    },
    (book) => {
      const { code, data: payload, stderr } = runJsCli(CTX_JS, book, [
        "--recent-budget",
        "3200",
        "--keywords",
        "青铜钥匙",
      ]);
      assert.equal(code, 0, stderr);
      const { meta } = payload;
      const secMap = Object.fromEntries(payload.sections.map((s) => [s.title, s.content]));

      assert.equal(meta.targetChapter, 12);
      assert.equal(meta.characters.included, 2);
      assert.ok(secMap["出场 / 活跃人物卡"].includes("林墨"));
      assert.ok(secMap["出场 / 活跃人物卡"].includes("苏青"));
      assert.ok(!secMap["出场 / 活跃人物卡"].includes("路人甲0"));
      assert.equal(meta.foreshadowing.active, 1);
      assert.ok(!secMap["待回收活跃伏笔"].includes("F001"));
      assert.ok(secMap["待回收活跃伏笔"].includes("F002"));
      assert.ok(secMap["相关设定词典"].includes("青铜钥匙"));
      assert.ok(secMap["相关设定词典"].includes("寒霜丹"));
      assert.ok(!secMap["相关设定词典"].includes("杂项词条0"));
      assert.ok(secMap["往卷梗概"].includes("本卷梗概"));
      assert.ok(secMap["最近章节衔接"].includes("大章预算降级为摘要"));
      assert.ok(meta.matchedEarlySummaries >= 1);
      assert.ok(secMap["命中的相关早期摘要"].includes("初见青铜钥匙"));

      const txt = runJsCli(CTX_JS, book, ["--recent-budget", "3200"], { json: false });
      assert.equal(txt.code, 0, txt.stderr);
      assert.ok(txt.stdout.includes("第 12 章写作上下文包"));
      assert.ok(txt.stdout.includes("打包统计："));

      // 若环境具备 Python 或 uv，顺带验证 JS 与 Python 输出 JSON 完全一致
      const pyRunner = detectPythonRunner();
      if (pyRunner) {
        const pyCheck = spawnSync(
          pyRunner.cmd,
          [...pyRunner.prefix, CHECK_PY, book, "--json"],
          { encoding: "utf8" },
        );
        const jsCheck = runJsCli(CHECK_JS, book);
        assert.equal(pyCheck.status, jsCheck.code, pyCheck.stderr);
        assert.deepEqual(jsCheck.data, JSON.parse(pyCheck.stdout));

        const pyCtx = spawnSync(
          pyRunner.cmd,
          [...pyRunner.prefix, CTX_PY, book, "--recent-budget", "3200", "--keywords", "青铜钥匙", "--json"],
          { encoding: "utf8" },
        );
        assert.equal(pyCtx.status, 0, pyCtx.stderr);
        assert.deepEqual(payload, JSON.parse(pyCtx.stdout));
      }
    },
  );
});
