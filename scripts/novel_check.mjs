#!/usr/bin/env node
/**
 * novel_check.mjs — 通用中文小说项目体检（零依赖，仅 Node.js 内置模块，兼容 Node >= 18 / Bun / Deno）
 *
 * 用法：
 *     node novel_check.mjs <书目录> [--tier short|medium|long] [--json]
 *     bun novel_check.mjs <书目录> [--tier short|medium|long] [--json]
 *     deno run --allow-read novel_check.mjs <书目录> [--tier short|medium|long] [--json]
 *
 * 退出码：0 = 无错误（可能有警告）；1 = 有错误；2 = 参数/目录问题
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff]/g;
export const COMMENT_RE = /<!--[\s\S]*?-->/g;
export const HEADING_LINE_RE = /^\s*#+\s+.*$/gm;
export const TIER_NAMES = { short: "短篇", medium: "中篇", long: "长篇" };

export const KNOWN_ARCHIVE_NAMES = new Set([
  "settings.md", "设定.md",
  "characters.md", "人物.md",
  "outline.md", "大纲.md",
  "glossary.md", "词典.md", "设定词典.md",
  "ideas.md", "灵感.md",
  "archive.md", "档案.md",
  "readme.md", "license.md", "chapter-template.md",
]);

export const SINGLE_STORY_PREFERRED = new Set([
  "story.md", "正文.md", "novel.md", "manuscript.md", "text.md", "draft.md",
]);

export const SPECIAL_CHAPTER_RE = /(楔子|序章|序幕|引子|尾声|番外|后记)/;
export const DIALOGUE_OPENERS = new Set(["“", "「", "『", '"', "'", "‘"]);
export const ARCHIVE_BLOAT_CHARS = 12000;
export const SUMMARY_SINGLE_FILE_MAX_CHAPTERS = 40;

export const AI_MARKERS = [
  "眼中闪过一丝", "嘴角勾起一抹", "嘴角微微上扬",
  "然而", "与此同时", "值得一提的是", "不可否认", "毋庸置疑", "综上所述", "总而言之",
  "令人难以置信", "眼中闪过", "嘴角勾起", "勾起一抹", "闪过一丝", "空气仿佛", "时间仿佛",
  "不禁", "仿佛", "宛如", "犹如", "一丝", "一抹", "非常", "极其", "无比",
  "深深地", "缓缓地", "默默地", "轻轻地", "静静地", "淡淡的",
];

export function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function cmpCodePoint(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export const AI_COMBINED_RE = new RegExp(
  [...new Set(AI_MARKERS)]
    .sort((a, b) => b.length - a.length || cmpCodePoint(a, b))
    .map(escapeRegex)
    .join("|"),
  "g",
);

export const AI_REGEX = [
  ["不是…而是…", /不是[^。，！？\n]{1,12}而是/g],
];

export function normalizeNewlines(text) {
  return String(text || "").replace(/\r\n?/g, "\n");
}

export function splitLines(text) {
  const norm = normalizeNewlines(text);
  if (!norm) return [];
  const lines = norm.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

export function stripComments(text) {
  return normalizeNewlines(text).replace(COMMENT_RE, "");
}

export function stripHeadings(text) {
  return normalizeNewlines(text).replace(HEADING_LINE_RE, "");
}

export function countChars(text, { excludeHeadings = false } = {}) {
  let clean = stripComments(text);
  if (excludeHeadings) {
    clean = stripHeadings(clean);
  }
  const matches = clean.match(CJK_RE);
  return matches ? matches.length : 0;
}

export function readText(filePath) {
  try {
    return normalizeNewlines(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export function isFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function isDir(dirPath) {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

export function cleanMdInline(s) {
  return String(s || "").replace(/[*_`~]/g, "").trim();
}

export function extractField(text, fieldName) {
  if (!text) return null;
  const rx = new RegExp(`^${escapeRegex(fieldName)}\\s*[：:]\\s*(.*)$`);
  for (const raw of splitLines(stripComments(text))) {
    const line = raw.replace(/^\s*[-*+]\s*/, "").trim();
    if (!line) continue;
    const cleaned = cleanMdInline(line);
    const m = cleaned.match(rx);
    if (m) {
      const val = m[1].trim();
      if (val) return val;
    }
  }
  return null;
}

export function parseTargetChapter(s) {
  const text = cleanMdInline(stripComments(String(s || "")));
  if (!text) return null;

  // 1. 明确含「章」的范围，例如「第30–50章」「第2卷 第30-50章」→ 取上界
  const rangeMatches = [...text.matchAll(/第?\s*(\d+)\s*[-–—~～至到]\s*第?\s*(\d+)\s*章/g)];
  if (rangeMatches.length > 0) {
    return Number.parseInt(rangeMatches[rangeMatches.length - 1][2], 10);
  }

  // 2. 明确含「章」的章号，例如「第50章前后」「第2卷第50章」「50章」→ 取最后一个章号
  const chMatches = [...text.matchAll(/第?\s*(\d+)\s*章/g)];
  if (chMatches.length > 0) {
    return Number.parseInt(chMatches[chMatches.length - 1][1], 10);
  }

  // 3. 含「卷」但不含「章」，无法按章号精确判逾期
  if (text.includes("卷")) return null;

  // 4. 纯数字范围，例如「30-50」→ 取上界
  const numRanges = [...text.matchAll(/(\d+)\s*[-–—~～至到]\s*(\d+)/g)];
  if (numRanges.length > 0) {
    return Number.parseInt(numRanges[numRanges.length - 1][2], 10);
  }

  // 5. 纯数字或仅含数字的简写，例如「50」「约50」
  const plain = text.match(/^[约大约近左右前后\s]*(\d+)[左右前后\s]*$/);
  if (plain) return Number.parseInt(plain[1], 10);

  return null;
}

export function parseTables(md) {
  const tables = [];
  let cur = null;
  for (const line of splitLines(stripComments(md))) {
    const t = line.trim();
    if (t.startsWith("|") && t.endsWith("|") && t.length >= 2) {
      const cells = t.slice(1, -1).split("|").map((c) => c.trim());
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) {
        continue;
      }
      if (cur === null) {
        cur = { header: cells, rows: [] };
        tables.push(cur);
      } else {
        cur.rows.push(cells);
      }
    } else {
      cur = null;
    }
  }
  return tables;
}

function listMdFilesSorted(dirPath) {
  if (!isDir(dirPath)) return [];
  let names;
  try {
    names = fs.readdirSync(dirPath);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(".md") && isFile(path.join(dirPath, name)))
    .sort(cmpCodePoint)
    .map((name) => ({ name, fullPath: path.join(dirPath, name) }));
}

export function findChapters(book) {
  for (const sub of ["chapters", "正文", "."]) {
    const d = path.join(book, sub);
    if (!isDir(d)) continue;
    const files = [];
    for (const { name, fullPath } of listMdFilesSorted(d)) {
      const m = name.match(/第(\d+)章/) || name.match(/^(\d+)[-_.\s]/);
      if (m) {
        files.push({
          path: fullPath,
          rel: sub !== "." ? path.join(sub, name) : name,
          num: Number.parseInt(m[1], 10),
          name,
          single_file: false,
        });
      }
    }
    if (files.length > 0) {
      return files.sort((a, b) => a.num - b.num || cmpCodePoint(a.name, b.name));
    }
  }

  for (const sub of ["chapters", "正文"]) {
    const d = path.join(book, sub);
    if (!isDir(d)) continue;
    const cands = listMdFilesSorted(d).filter((f) => f.name.toLowerCase() !== "chapter-template.md");
    if (cands.length > 0) {
      return cands.map((f, idx) => ({
        path: f.fullPath,
        rel: path.join(sub, f.name),
        num: idx + 1,
        name: f.name,
        single_file: cands.length === 1,
      }));
    }
  }

  const rootCands = listMdFilesSorted(book).filter(
    (f) => !KNOWN_ARCHIVE_NAMES.has(f.name.toLowerCase()),
  );
  const preferred = rootCands.filter((f) => SINGLE_STORY_PREFERRED.has(f.name.toLowerCase()));
  const chosen = preferred.length > 0 ? preferred.slice(0, 1) : (rootCands.length === 1 ? rootCands : []);
  if (chosen.length > 0) {
    const f = chosen[0];
    return [{
      path: f.fullPath,
      rel: f.name,
      num: 1,
      name: f.name,
      single_file: true,
    }];
  }
  return [];
}

export function detectTier(book, total, flag) {
  if (flag) return [flag, "命令行指定"];
  const map = { 短篇: "short", 中篇: "medium", 长篇: "long" };
  for (const name of ["settings.md", "设定.md", "archive.md", "档案.md"]) {
    const settings = readText(path.join(book, name));
    if (!settings) continue;
    const val = extractField(settings, "篇幅档位");
    if (val) {
      const m = val.match(/(短篇|中篇|长篇)/);
      if (m) return [map[m[1]], name];
    }
  }
  const tier = total <= 30000 ? "short" : total <= 100000 ? "medium" : "long";
  return [tier, `按累计字数推断（${total} 字）`];
}

export function detectTargetChapterChars(book) {
  function parseNumToken(numS, unit) {
    const v = Number.parseFloat(numS);
    if (unit === "万") return Math.trunc(v * 10000);
    if (unit === "千") return Math.trunc(v * 1000);
    return Math.trunc(v);
  }

  for (const name of ["settings.md", "设定.md", "archive.md", "档案.md"]) {
    const settings = readText(path.join(book, name));
    if (!settings) continue;
    let val = extractField(settings, "单章字数");
    if (!val) {
      const tierLine = extractField(settings, "篇幅档位") || "";
      const mInline = tierLine.match(/单章字数\s*[：:约]?\s*([^\n；;]+)/);
      val = mInline ? mInline[1] : null;
    }
    if (!val) continue;
    const nums = [...val.matchAll(/(\d+(?:\.\d+)?)\s*([万千])?/g)].map(
      (m) => parseNumToken(m[1], m[2] || ""),
    );
    const valid = nums.filter((n) => n >= 200);
    if (valid.length > 0) return Math.min(...valid);
  }
  return null;
}

export function extractCharacterNames(book) {
  const names = new Set();
  const skip = new Set(["姓名", "主角", "配角", "反派"]);
  for (const rel of ["characters.md", "人物.md"]) {
    const text = readText(path.join(book, rel));
    if (!text) continue;
    for (const m of stripComments(text).matchAll(/^##\s+([^\n·•|/（(]+)/gm)) {
      const name = cleanMdInline(m[1]).trim();
      if (name.length >= 2 && name.length <= 4 && !skip.has(name)) {
        names.add(name.slice(0, 2));
      }
    }
  }
  return names;
}

export function aiScan(text, charPrefixes = new Set()) {
  const body = stripHeadings(stripComments(text));
  const hits = {};
  let total = 0;

  for (const m of body.matchAll(AI_COMBINED_RE)) {
    const w = m[0];
    hits[w] = (hits[w] || 0) + 1;
    total += 1;
  }
  for (const [label, rx] of AI_REGEX) {
    const matches = body.match(rx);
    const n = matches ? matches.length : 0;
    if (n) {
      hits[label] = (hits[label] || 0) + n;
      total += n;
    }
  }

  const prefixes = charPrefixes instanceof Set ? charPrefixes : new Set(charPrefixes || []);
  const starts = {};
  let narrativeParas = 0;
  for (const rawP of body.split(/\n\s*\n/)) {
    const p = rawP.trim();
    if (!p || DIALOGUE_OPENERS.has(p[0])) continue;
    if (countChars(p) >= 10) {
      narrativeParas += 1;
      const k = p.slice(0, 2);
      starts[k] = (starts[k] || 0) + 1;
    }
  }

  let repeated = [];
  if (narrativeParas >= 8) {
    for (const [k, n] of Object.entries(starts)) {
      const ratio = n / narrativeParas;
      const minHits = prefixes.has(k) ? 6 : 4;
      const minRatio = prefixes.has(k) ? 0.18 : 0.12;
      if (n >= minHits && ratio >= minRatio) {
        repeated.push([k, n]);
      }
    }
    repeated.sort((a, b) => b[1] - a[1]);
    repeated = repeated.slice(0, 5);
  }
  return { total, hits, repeated };
}

export function collectSummaryFiles(book) {
  const files = [];
  for (const rel of ["tracking/summaries.md", "追踪/章节摘要.md"]) {
    const p = path.join(book, rel);
    if (isFile(p)) files.push(p);
  }
  for (const relDir of ["tracking/summaries", "追踪/章节摘要"]) {
    const d = path.join(book, relDir);
    if (isDir(d)) {
      for (const f of listMdFilesSorted(d)) {
        files.push(f.fullPath);
      }
    }
  }
  return files;
}

function realKey(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

export function checkLeftoverComments(book, chapters) {
  const targets = [];
  const seen = new Set();
  const archiveRels = [
    "settings.md", "设定.md", "characters.md", "人物.md",
    "outline.md", "大纲.md", "glossary.md", "词典.md", "设定词典.md",
    "archive.md", "档案.md", "ideas.md", "灵感.md",
    "tracking/foreshadowing.md", "追踪/伏笔.md",
    "tracking/timeline.md", "追踪/时间线.md",
    "tracking/progress.md", "追踪/进度.md",
  ];

  for (const rel of archiveRels) {
    const p = path.join(book, rel);
    if (isFile(p)) {
      const k = realKey(p);
      if (!seen.has(k)) {
        seen.add(k);
        targets.push([rel, p]);
      }
    }
  }
  for (const p of collectSummaryFiles(book)) {
    const k = realKey(p);
    if (!seen.has(k)) {
      seen.add(k);
      targets.push([path.relative(book, p).replace(/\\/g, "/"), p]);
    }
  }
  for (const c of chapters) {
    const k = realKey(c.path);
    if (!seen.has(k)) {
      seen.add(k);
      targets.push([c.rel.replace(/\\/g, "/"), c.path]);
    }
  }

  const leftovers = [];
  for (const [label, p] of targets) {
    const text = readText(p) || "";
    const matches = text.match(COMMENT_RE);
    const cnt = matches ? matches.length : 0;
    if (cnt) leftovers.push([label, cnt]);
  }
  return leftovers;
}

export function checkArchiveBloat(book) {
  const tips = [];
  for (const rel of ["tracking/summaries.md", "追踪/章节摘要.md"]) {
    const p = path.join(book, rel);
    if (!isFile(p)) continue;
    const text = readText(p) || "";
    const nChars = countChars(text);
    const chMatches = stripComments(text).match(/^##\s*第\s*\d+\s*章/gm);
    const nChs = chMatches ? chMatches.length : 0;
    if (nChars > ARCHIVE_BLOAT_CHARS || nChs > SUMMARY_SINGLE_FILE_MAX_CHAPTERS) {
      tips.push(
        `「${rel}」体量偏大（约 ${nChars} 字 / ${nChs} 章），` +
        "可按卷拆到 tracking/summaries/vol-01.md 等以减轻上下文负担",
      );
    }
  }

  const fileHints = [
    [["outline.md", "大纲.md"], "可将设定词典迁至 glossary.md 或把往卷章纲移入 archive/"],
    [["characters.md", "人物.md"], "卷末可顺手将长期退场配角迁到独立 archive/ 文件（同文件末尾归档仍占读取体积）"],
    [["tracking/foreshadowing.md", "追踪/伏笔.md"], "卷末可顺手把已回收/弃用伏笔迁到 tracking/archive/ 保持活跃表轻快"],
    [["tracking/timeline.md", "追踪/时间线.md"], "卷末可把往卷流水账和已公开旧秘密迁到 tracking/archive/，仅留当前卷与最新快照"],
    [["glossary.md", "词典.md", "设定词典.md"], "写新章前可用 scripts/novel_context.py（或 novel_context.mjs）按需切片读取，避免整表塞入上下文"],
  ];

  for (const [rels, hint] of fileHints) {
    for (const rel of rels) {
      const p = path.join(book, rel);
      if (!isFile(p)) continue;
      const nChars = countChars(readText(p) || "");
      if (nChars > ARCHIVE_BLOAT_CHARS) {
        tips.push(`「${rel}」已达约 ${nChars} 字，${hint}`);
      }
      break;
    }
  }
  return tips;
}

function printUsage() {
  console.log(
`usage: novel_check.mjs [-h] [--tier {short,medium,long}] [--json] [book]

通用中文小说项目体检（只报告，不改文件）

positional arguments:
  book                  书目录

options:
  -h, --help            show this help message and exit
  --tier {short,medium,long}
                        篇幅档位（默认自动检测）
  --json                输出 JSON`,
  );
}

function parseCliArgs(argv) {
  const args = { book: ".", tier: null, json: false, help: false };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      args.help = true;
    } else if (a === "--json") {
      args.json = true;
    } else if (a === "--tier" || a.startsWith("--tier=")) {
      const val = a.includes("=") ? a.slice(a.indexOf("=") + 1) : argv[++i];
      if (!val || !["short", "medium", "long"].includes(val)) {
        console.error(`参数错误：--tier 仅支持 short|medium|long，收到：${val ?? "(空)"}`);
        process.exit(2);
      }
      args.tier = val;
    } else if (a.startsWith("-")) {
      console.error(`未知参数：${a}`);
      process.exit(2);
    } else {
      positional.push(a);
    }
  }
  if (positional.length > 1) {
    console.error(`多余的位置参数：${positional.slice(1).join(" ")}`);
    process.exit(2);
  }
  if (positional.length === 1) args.book = positional[0];
  return args;
}

export function main(argv = process.argv.slice(2)) {
  const args = parseCliArgs(argv);
  if (args.help) {
    printUsage();
    process.exit(0);
  }

  const book = path.resolve(args.book);
  if (!isDir(book)) {
    console.error(`目录不存在：${book}`);
    process.exit(2);
  }

  const errors = [];
  const warnings = [];
  const infos = [];
  const chapters = findChapters(book);
  const charPrefixes = extractCharacterNames(book);

  let total = 0;
  const stats = [];
  for (const c of chapters) {
    const text = readText(c.path) || "";
    const n = countChars(text, { excludeHeadings: true });
    total += n;
    stats.push({ ...c, chars: n, ai: aiScan(text, charPrefixes) });
  }
  const maxNum = chapters.reduce((acc, c) => Math.max(acc, c.num), 0);
  const [tier, tierSource] = detectTier(book, total, args.tier);
  const targetChChars = detectTargetChapterChars(book);

  // 1. 字数
  infos.push(`档位：${TIER_NAMES[tier]}（${tierSource}）`);
  if (chapters.length === 1 && chapters[0].single_file) {
    infos.push(`正文文件：${chapters[0].rel}；累计汉字：${total}`);
  } else {
    infos.push(`章节数：${chapters.length}；累计汉字：${total}`);
  }

  if (stats.length > 0) {
    const lens = stats.map((c) => c.chars);
    const avg = Math.round(total / stats.length);
    if (!(stats.length === 1 && stats[0].single_file)) {
      const targetHint = targetChChars ? `（目标单章下限 ${targetChChars}）` : "";
      infos.push(`单章字数：最短 ${Math.min(...lens)} / 最长 ${Math.max(...lens)} / 平均 ${avg}${targetHint}`);
      for (const c of stats) {
        if (SPECIAL_CHAPTER_RE.test(c.name) || c.num === 0) continue;
        if (targetChChars) {
          if (c.chars < targetChChars * 0.5) {
            warnings.push(
              `「${c.name}」仅 ${c.chars} 字，不足目标单章字数（${targetChChars}）一半，疑似未写完或偏短`,
            );
          }
        } else if (stats.length >= 2 && c.chars < avg * 0.5) {
          warnings.push(`「${c.name}」仅 ${c.chars} 字，不足平均一半，疑似未写完或水章`);
        }
      }
    }
  } else {
    warnings.push("未找到章节或正文文件（chapters/ 或 正文/ 下的 NNN-*.md / 第NNN章*.md，或短篇单正文文件）");
  }

  // 2. 档案齐全度
  const hasAny = (...rels) => rels.some((r) => fs.existsSync(path.join(book, r)));
  const summaryFiles = collectSummaryFiles(book);
  const hasSummaries = summaryFiles.length > 0;

  const required = {
    short: [
      ["settings.md", "设定.md", "archive.md", "档案.md"],
      ["outline.md", "大纲.md", "archive.md", "档案.md"],
    ],
    medium: [
      ["settings.md", "设定.md"],
      ["characters.md", "人物.md"],
      ["outline.md", "大纲.md"],
      ["tracking/foreshadowing.md", "追踪/伏笔.md"],
      ["tracking/progress.md", "追踪/进度.md"],
    ],
    long: [
      ["settings.md", "设定.md"],
      ["characters.md", "人物.md"],
      ["outline.md", "大纲.md"],
      ["tracking/foreshadowing.md", "追踪/伏笔.md"],
      ["tracking/timeline.md", "追踪/时间线.md"],
      ["tracking/progress.md", "追踪/进度.md"],
    ],
  }[tier];

  for (const group of required) {
    if (!hasAny(...group)) {
      errors.push(`缺少必备档案：${group[0]}`);
    }
  }
  if (tier === "long" && !hasSummaries) {
    errors.push("缺少必备档案：tracking/summaries.md（或 tracking/summaries/*.md）");
  }
  if (tier === "medium") {
    if (!hasAny("tracking/timeline.md", "追踪/时间线.md")) {
      warnings.push("中篇建议建立 tracking/timeline.md");
    }
    if (!hasSummaries) {
      warnings.push("中篇建议建立 tracking/summaries.md");
    }
  }

  // 3. 模板注释残留
  for (const [rel, cnt] of checkLeftoverComments(book, chapters)) {
    warnings.push(`「${rel}」残留 ${cnt} 处 <!-- --> 模板注释，请填写完毕后删除`);
  }

  // 4. 章节编号（单文件短篇不检查断号）
  if (chapters.length > 0 && !(chapters.length === 1 && chapters[0].single_file)) {
    const seen = new Map();
    for (const c of chapters) {
      if (seen.has(c.num)) {
        errors.push(`章号重复：第${c.num}章（${seen.get(c.num)} 与 ${c.name}）`);
      } else {
        seen.set(c.num, c.name);
      }
    }
    const positiveNums = [...seen.keys()].filter((n) => n > 0);
    if (positiveNums.length > 0) {
      const maxPos = Math.max(...positiveNums);
      const missing = [];
      for (let i = 1; i <= maxPos; i += 1) {
        if (!seen.has(i)) missing.push(i);
      }
      if (missing.length > 0) {
        warnings.push("章号断档：" + missing.map((n) => `第${n}章`).join("、") + "（有意留空可忽略）");
      }
    }
  }

  // 5. 伏笔表
  const fbText =
    readText(path.join(book, "tracking/foreshadowing.md")) ||
    readText(path.join(book, "追踪/伏笔.md")) ||
    readText(path.join(book, "outline.md")) ||
    readText(path.join(book, "大纲.md")) ||
    "";
  const fbTable = parseTables(fbText).find(
    (t) => t.header.includes("编号") && t.header.some((h) => h.includes("伏笔")),
  );
  let fbOpen = 0;
  let fbOverdue = 0;
  if (fbTable) {
    const { header } = fbTable;
    const col = (name) => header.findIndex((h) => h.includes(name));
    const [iId, iName, iPlant, iPlan, iImp, iStatus] = [
      col("编号"), col("伏笔"), col("埋点"), col("回收"), col("重要度"), col("状态"),
    ];
    for (const row of fbTable.rows) {
      const cell = (i) => (i >= 0 && i < row.length ? cleanMdInline(row[i]) : "");
      const fid = cell(iId) || "?";
      const status = cell(iStatus);
      if (!cell(iName)) {
        warnings.push(`伏笔 ${fid}：内容为空`);
        continue;
      }
      if (/已回收|弃用/.test(status)) continue;
      fbOpen += 1;
      if (!cell(iPlant)) warnings.push(`伏笔 ${fid}：缺埋点章`);
      if (!cell(iImp)) warnings.push(`伏笔 ${fid}：缺重要度`);
      const plan = parseTargetChapter(cell(iPlan));
      if (plan !== null && maxNum > plan) {
        fbOverdue += 1;
        const msg = `伏笔 ${fid}「${cell(iName)}」计划第${plan}章前回收，现已写到第${maxNum}章仍待回收`;
        if (cell(iImp).includes("主线")) {
          errors.push(msg + "（主线坑必收）");
        } else {
          warnings.push(msg);
        }
      }
    }
    infos.push(`伏笔：待回收 ${fbOpen} 条，其中逾期 ${fbOverdue} 条`);
  } else if (tier !== "short") {
    warnings.push("未找到伏笔表（tracking/foreshadowing.md 或大纲中的编号表）");
  }

  // 6. 设定与事实词典（支持独立 glossary.md 与 outline.md 内嵌表）
  const glossaryTables = [];
  for (const rel of ["glossary.md", "词典.md", "设定词典.md", "outline.md", "大纲.md"]) {
    const tText = readText(path.join(book, rel));
    if (!tText) continue;
    for (const tbl of parseTables(tText)) {
      if (
        tbl.header.some((h) => h.includes("名词") || h.includes("事实")) &&
        tbl.header.some((h) => h.includes("揭示"))
      ) {
        glossaryTables.push(tbl);
      }
    }
  }
  let gTotal = 0;
  let gOverdue = 0;
  for (const tbl of glossaryTables) {
    const { header } = tbl;
    const iTerm = header.findIndex((h) => h.includes("名词") || h.includes("事实"));
    const iKnown = header.findIndex((h) => h.includes("已知"));
    const iTruth = header.findIndex((h) => h.includes("真相"));
    const iPlan = header.findIndex((h) => h.includes("揭示"));
    for (const row of tbl.rows) {
      const gcell = (i) => (i >= 0 && i < row.length ? cleanMdInline(row[i]) : "");
      const term = gcell(iTerm);
      if (!term) continue;
      gTotal += 1;
      const planRaw = gcell(iPlan);
      if (/已揭示|已兑现|弃用|公开|无需/.test(planRaw)) continue;
      const plan = parseTargetChapter(planRaw);
      const known = gcell(iKnown);
      const truth = gcell(iTruth);
      if (plan !== null && maxNum > plan && truth && known !== truth) {
        gOverdue += 1;
        warnings.push(
          `词典「${term}」计划第${plan}章前揭示，现已写到第${maxNum}章，` +
          "请确认是否已兑现并更新「读者已知」或标记「已揭示/弃用」",
        );
      }
    }
  }
  if (glossaryTables.length > 0) {
    infos.push(`设定词典：已登记 ${gTotal} 条，其中待揭示逾期 ${gOverdue} 条`);
  }

  // 7. 进度同步与草稿状态识别
  const prog = readText(path.join(book, "tracking/progress.md")) || readText(path.join(book, "追踪/进度.md"));
  let progNum = null;
  let isDraft = false;
  if (prog && chapters.length > 0) {
    const chField = extractField(prog, "当前章节");
    const isSingle = chapters.length === 1 && chapters[0].single_file;
    if (chField) {
      const m = chField.match(/第?\s*(\d+)\s*章/);
      if (m) {
        progNum = Number.parseInt(m[1], 10);
        isDraft = /草稿/.test(chField);
        if (progNum !== maxNum) {
          warnings.push(`进度档写「第${progNum}章」，实际最新为第${maxNum}章，进度未同步`);
        }
      } else if (!isSingle) {
        warnings.push("进度档「当前章节」未识别到章号，请按「第 N 章（草稿/已定稿）」填写");
      }
    } else if (!isSingle) {
      warnings.push("进度档未填写「当前章节」");
    }
  }

  // 8. 章节摘要覆盖（长篇；兼容单文件与按卷分文件，宽容当前草稿章）
  if (tier === "long" && hasSummaries) {
    const covered = new Map();
    const sumRx = /^##\s*第\s*(\d+)\s*章[^\n]*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/gm;
    for (const sf of summaryFiles) {
      const sumText = readText(sf) || "";
      for (const m of sumText.matchAll(sumRx)) {
        const chN = Number.parseInt(m[1], 10);
        const chars = countChars(m[2]);
        covered.set(chN, Math.max(covered.get(chN) ?? 0, chars));
      }
    }
    for (const c of chapters) {
      if (c.num <= 0) continue;
      if (!covered.has(c.num)) {
        if (isDraft && progNum === c.num) {
          infos.push(`第${c.num}章为草稿态，定稿后再补正式摘要与长期档案`);
        } else {
          warnings.push(`第${c.num}章 缺摘要`);
        }
      } else if (covered.get(c.num) < 50) {
        warnings.push(`第${c.num}章 摘要过短（${covered.get(c.num)} 字），疑似占位`);
      }
    }
  }

  // 9. 活跃档案体积提醒（温和警告，不报错）
  for (const tip of checkArchiveBloat(book)) {
    warnings.push(tip);
  }

  // 10. AI 味扫描（启发式，仅提示）
  for (const c of stats) {
    if (!c.chars) continue;
    const density = (c.ai.total / c.chars) * 1000;
    if (density > 8) {
      const top = Object.entries(c.ai.hits)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([w, n]) => `${w}×${n}`)
        .join("、");
      warnings.push(
        `「${c.name}」AI 味标记词密度 ${density.toFixed(1)}/千字（${top}）` +
        "——按 craft.md 症状表人工复核，勿机械替换",
      );
    }
    if (c.ai.repeated.length > 0) {
      const rep = c.ai.repeated.map(([k, n]) => `「${k}…」×${n}`).join("、");
      warnings.push(`「${c.name}」叙事段首重复：${rep}（长短交错、单句成段做停顿）`);
    }
  }

  // 输出
  if (args.json) {
    console.log(
      JSON.stringify(
        {
          book,
          tier,
          totalChars: total,
          targetChapterChars: targetChChars,
          isDraft,
          chapters: stats.map((c) => ({
            rel: c.rel,
            num: c.num,
            name: c.name,
            chars: c.chars,
            ai: c.ai,
          })),
          errors,
          warnings,
          infos,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`== 小说体检：${book} ==`);
    for (const i of infos) console.log("  " + i);
    if (stats.length > 0) {
      console.log("-- 各章字数 --");
      for (const c of stats) {
        const label = c.single_file ? c.rel : `第${String(c.num).padStart(3, "0")}章`;
        console.log(`  ${label}  ${c.chars} 字  ${c.name}`);
      }
    }
    console.log(`-- 结果：${errors.length} 错误 / ${warnings.length} 警告 --`);
    for (const e of errors) console.log("  ❌ " + e);
    for (const w of warnings) console.log("  ⚠️  " + w);
    if (errors.length === 0 && warnings.length === 0) {
      console.log("  ✅ 全部通过");
    }
  }
  process.exit(errors.length > 0 ? 1 : 0);
}

function isDirectRun(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(metaUrl));
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(metaUrl));
  }
}

if (isDirectRun(import.meta.url)) {
  main();
}
