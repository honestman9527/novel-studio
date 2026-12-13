#!/usr/bin/env node
/**
 * novel_context.mjs — 长篇中文小说上下文按需打包助手（零依赖，仅 Node.js 内置模块，兼容 Node >= 18 / Bun / Deno）
 *
 * 定位：可选的省力工具，小书或前期无需使用；当长篇档案变胖、不想让 Agent
 * 反复翻阅几十个文件撑爆上下文时，一行命令把「下一章真正需要的上下文」精准打包出来。
 *
 * 用法：
 *     node novel_context.mjs <书目录> [--chapter N] [--chars 人物1,人物2]
 *                                     [--keywords 词1,词2] [--budget 15000]
 *                                     [--recent-budget 9000] [--json]
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import * as nc from "./novel_check.mjs";

export function splitCsv(val) {
  if (!val) return [];
  return String(val)
    .split(/[,，、;；\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function unique(arr) {
  return [...new Set(arr)];
}

export function parseH2Sections(md) {
  const clean = nc.stripComments(md);
  const matches = [...clean.matchAll(/^##\s+([^\n]+)$/gm)];
  const sections = [];
  for (let i = 0; i < matches.length; i += 1) {
    const start = matches[i].index;
    const end = i + 1 < matches.length ? matches[i + 1].index : clean.length;
    sections.push([nc.cleanMdInline(matches[i][1]), clean.slice(start, end).trim()]);
  }
  return sections;
}

export function trimTail(text, maxChars) {
  if (nc.countChars(text) <= maxChars) return text;
  const paras = text
    .trim()
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const kept = [];
  let acc = 0;
  for (let i = paras.length - 1; i >= 0; i -= 1) {
    const p = paras[i];
    const n = nc.countChars(p);
    if (kept.length > 0 && acc + n > maxChars) break;
    kept.push(p);
    acc += n;
  }
  kept.reverse();
  return "……（前文已按字数预算省略，以下为本章后段）……\n\n" + kept.join("\n\n");
}

export function trimHead(text, maxChars) {
  if (nc.countChars(text) <= maxChars) return text;
  const lines = [];
  let acc = 0;
  for (const line of nc.splitLines(text)) {
    const n = nc.countChars(line);
    if (lines.length > 0 && acc + n > maxChars) {
      lines.push("……（后续内容已按预算省略）……");
      break;
    }
    lines.push(line);
    acc += n;
  }
  return lines.join("\n");
}

export function formatTable(header, rows) {
  if (!rows || rows.length === 0) return "";
  const lines = [
    "| " + header.join(" | ") + " |",
    "| " + header.map(() => "---").join(" | ") + " |",
  ];
  for (const r of rows) {
    const padded = [...r];
    while (padded.length < header.length) padded.push("");
    lines.push("| " + padded.slice(0, header.length).join(" | ") + " |");
  }
  return lines.join("\n");
}

export function readFirst(book, ...rels) {
  for (const rel of rels) {
    const p = path.join(book, rel);
    if (nc.isFile(p)) {
      return [rel, nc.readText(p) || ""];
    }
  }
  return [null, ""];
}

export function extractOutlineSlice(outlineText, targetCh) {
  if (!outlineText) return ["", "", []];
  const clean = nc.stripComments(outlineText).trim();
  const tables = nc.parseTables(clean);
  const chTable = tables.find(
    (t) =>
      t.header.some((h) => h === "章" || h.includes("章")) &&
      t.header.some((h) => h.includes("事件") || h.includes("目标")),
  );

  let targetRowText = "";
  const autoChars = [];
  const nearRows = [];
  if (chTable) {
    const { header } = chTable;
    const iChRaw = header.findIndex((h) => h.includes("章"));
    const iCh = iChRaw >= 0 ? iChRaw : 0;
    const iChars = header.findIndex((h) => h.includes("人物") || h.includes("角色"));
    const iPov = header.findIndex((h) => h.toUpperCase().includes("POV"));
    for (const row of chTable.rows) {
      const num = iCh < row.length ? nc.parseTargetChapter(row[iCh]) : null;
      if (num === null) continue;
      if (Math.abs(num - targetCh) <= 2) nearRows.push(row);
      if (num === targetCh) {
        targetRowText = row.map((c) => nc.cleanMdInline(c)).join(" ");
        for (const idx of [iChars, iPov]) {
          if (idx >= 0 && idx < row.length) {
            autoChars.push(...splitCsv(nc.cleanMdInline(row[idx])));
          }
        }
      }
    }
  }

  if (nc.countChars(clean) <= 2500) {
    const sections = parseH2Sections(clean);
    const nonGlossary = sections.filter(([title]) => !title.includes("词典")).map(([, blk]) => blk);
    if (nonGlossary.length > 0 && sections.some(([t]) => t.includes("词典"))) {
      return [nonGlossary.join("\n\n"), targetRowText, unique(autoChars)];
    }
    return [clean, targetRowText, unique(autoChars)];
  }

  const parts = [];
  for (const [title, blk] of parseH2Sections(clean)) {
    if (["主线", "卷", "梗概", "简纲"].some((k) => title.includes(k))) {
      parts.push(blk);
    }
  }
  if (chTable && nearRows.length > 0) {
    parts.push("## 相关章纲（目标章前后）\n\n" + formatTable(chTable.header, nearRows));
  }
  return [parts.join("\n\n"), targetRowText, unique(autoChars)];
}

export function extractCharactersSlice(charText, wantedNames, recentBody) {
  if (!charText) return ["", { total: 0, included: 0 }];
  const clean = nc.stripComments(charText).trim();
  const sections = parseH2Sections(clean).filter(([title]) => !/已归档|退场|归档角色/.test(title));
  if (nc.countChars(clean) <= 2500 || sections.length === 0) {
    const activeText = sections.length > 0 ? sections.map(([, blk]) => blk).join("\n\n") : clean;
    return [activeText, { total: sections.length, included: sections.length }];
  }

  const cards = sections.map(([title, blk]) => {
    const name = title.split(/[·•|/（(\s]/)[0].trim();
    return [name, title, blk];
  });

  const wantedSet = new Set(wantedNames);
  let selected = [];
  for (const [name, title, blk] of cards) {
    let hit = false;
    for (const w of wantedSet) {
      if (title.includes(w) || (name && w.includes(name))) {
        hit = true;
        break;
      }
    }
    if (hit) selected.push([name, blk]);
  }

  if (selected.length === 0 && recentBody) {
    const scored = [];
    for (const [name, , blk] of cards) {
      if (name.length >= 2) {
        let cnt = 0;
        let idx = recentBody.indexOf(name);
        while (idx !== -1) {
          cnt += 1;
          idx = recentBody.indexOf(name, idx + name.length);
        }
        if (cnt >= 2) scored.push([cnt, name, blk]);
      }
    }
    scored.sort((a, b) => b[0] - a[0]);
    selected = scored.slice(0, 5).map(([, name, blk]) => [name, blk]);
  }

  if (selected.length === 0 && cards.length > 0) {
    selected = [[cards[0][0], cards[0][2]]];
  }

  return [selected.map(([, blk]) => blk).join("\n\n"), { total: cards.length, included: selected.length }];
}

export function extractForeshadowingSlice(book, targetCh) {
  const [, fbText] = readFirst(book, "tracking/foreshadowing.md", "追踪/伏笔.md", "outline.md", "大纲.md");
  if (!fbText) return ["", { total: 0, active: 0 }];

  const clean = nc.stripComments(fbText);
  const splitIdx = clean.search(/^##\s*已归档/m);
  const activePart = splitIdx >= 0 ? clean.slice(0, splitIdx) : clean;
  const fbTable = nc.parseTables(activePart).find(
    (t) => t.header.includes("编号") && t.header.some((h) => h.includes("伏笔")),
  );
  if (!fbTable) return ["", { total: 0, active: 0 }];

  const { header } = fbTable;
  const iName = header.findIndex((h) => h.includes("伏笔"));
  const iPlan = header.findIndex((h) => h.includes("回收"));
  const iImp = header.findIndex((h) => h.includes("重要度"));
  const iStatus = header.findIndex((h) => h.includes("状态"));

  const activeRows = [];
  let totalRows = 0;
  for (const row of fbTable.rows) {
    const name = iName >= 0 && iName < row.length ? nc.cleanMdInline(row[iName]) : "";
    if (!name) continue;
    totalRows += 1;
    const status = iStatus >= 0 && iStatus < row.length ? nc.cleanMdInline(row[iStatus]) : "";
    if (/已回收|弃用/.test(status)) continue;
    const plan = iPlan >= 0 && iPlan < row.length ? nc.parseTargetChapter(row[iPlan]) : null;
    const imp = iImp >= 0 && iImp < row.length ? nc.cleanMdInline(row[iImp]) : "";

    let pri;
    if (plan !== null && targetCh > plan) {
      pri = [0, plan];
    } else if (plan !== null && plan - targetCh <= 10) {
      pri = [1, plan];
    } else if (imp.includes("主线")) {
      pri = [2, plan || 9999];
    } else {
      pri = [3, plan || 9999];
    }
    activeRows.push([pri, row]);
  }

  activeRows.sort((a, b) => a[0][0] - b[0][0] || a[0][1] - b[0][1]);
  const chosen = activeRows.slice(0, 25).map(([, r]) => r);
  return [formatTable(header, chosen), { total: totalRows, active: activeRows.length }];
}

export function extractGlossarySlice(book, targetCh, contextProbe, keywords) {
  const tables = [];
  for (const rel of ["glossary.md", "词典.md", "设定词典.md", "outline.md", "大纲.md"]) {
    const tText = nc.readText(path.join(book, rel));
    if (!tText) continue;
    for (const tbl of nc.parseTables(tText)) {
      if (
        tbl.header.some((h) => h.includes("名词") || h.includes("事实")) &&
        tbl.header.some((h) => h.includes("揭示"))
      ) {
        tables.push(tbl);
      }
    }
  }
  if (tables.length === 0) return ["", { total: 0, included: 0 }];

  const { header } = tables[0];
  const allRows = [];
  for (const tbl of tables) {
    const iTermRaw = tbl.header.findIndex((h) => h.includes("名词") || h.includes("事实"));
    const iTerm = iTermRaw >= 0 ? iTermRaw : 0;
    for (const row of tbl.rows) {
      if (iTerm < row.length && nc.cleanMdInline(row[iTerm])) {
        allRows.push([tbl.header, row]);
      }
    }
  }

  if (allRows.length <= 20) {
    return [
      formatTable(header, allRows.map(([, r]) => r)),
      { total: allRows.length, included: allRows.length },
    ];
  }

  const kwSet = keywords.filter((k) => k.length >= 2);
  const chosen = [];
  for (const [hdr, row] of allRows) {
    const iTermRaw = hdr.findIndex((h) => h.includes("名词") || h.includes("事实"));
    const iTerm = iTermRaw >= 0 ? iTermRaw : 0;
    const iPlan = hdr.findIndex((h) => h.includes("揭示"));
    const term = nc.cleanMdInline(row[iTerm]);
    const planRaw = iPlan >= 0 && iPlan < row.length ? nc.cleanMdInline(row[iPlan]) : "";
    const plan = !/已揭示|已兑现|弃用/.test(planRaw) ? nc.parseTargetChapter(planRaw) : null;
    const rowJoined = row.map((c) => nc.cleanMdInline(c)).join(" ");

    const hitProbe = term.length >= 2 && contextProbe.includes(term);
    const hitKw = kwSet.some((k) => rowJoined.includes(k) || (term.length >= 2 && k.includes(term)));
    const nearReveal = plan !== null && plan - targetCh <= 5;
    if (hitProbe || hitKw || nearReveal) {
      chosen.push(row);
    }
  }

  const limited = chosen.slice(0, 25);
  return [formatTable(header, limited), { total: allRows.length, included: limited.length }];
}

export function extractTimelineSlice(tlText) {
  if (!tlText) return "";
  const clean = nc.stripComments(tlText).trim();
  if (nc.countChars(clean) <= 2500) return clean;

  const parts = [];
  for (const [title, blk] of parseH2Sections(clean)) {
    const lines = nc.splitLines(blk);
    const head = lines[0];
    const bodyLines = lines.slice(1).filter((l) => l.trim());
    if (title.includes("时间线")) {
      const countdowns = bodyLines.filter((l) => l.includes("倒计时"));
      const normals = bodyLines.filter((l) => !l.includes("倒计时"));
      const kept = [...normals.slice(-15), ...countdowns];
      parts.push([head, ...kept].join("\n"));
    } else if (title.includes("世界状态")) {
      parts.push([head, ...bodyLines.slice(-5)].join("\n"));
    } else {
      parts.push(blk);
    }
  }
  return parts.length > 0 ? parts.join("\n\n") : trimTail(clean, 2500);
}

export function loadAllSummaries(book) {
  const chMap = new Map();
  const volOverviews = [];
  const sumRx = /^(##\s*第\s*(\d+)\s*章[^\n]*)\n([\s\S]*?)(?=^##\s|(?![\s\S]))/gm;

  for (const sf of nc.collectSummaryFiles(book)) {
    const text = nc.stripComments(nc.readText(sf) || "");
    for (const [title, blk] of parseH2Sections(text)) {
      if (/卷.*(梗概|摘要|总结)|本卷/.test(title) && !/^第\s*\d+\s*章/.test(title)) {
        volOverviews.push(blk);
      }
    }
    for (const m of text.matchAll(sumRx)) {
      const chN = Number.parseInt(m[2], 10);
      chMap.set(chN, [m[1].trim(), m[3].trim()]);
    }
  }
  return [chMap, volOverviews];
}

export function packRecentChapters(chapters, chSummaries, recentBudget) {
  if (!chapters || chapters.length === 0) return [[], new Set()];
  const recent = chapters.slice(-3);
  const usedNums = new Set();
  let acc = 0;

  const picked = [];
  const rev = [...recent].reverse();
  for (let idx = 0; idx < rev.length; idx += 1) {
    const c = rev[idx];
    let raw = nc.stripComments(nc.readText(c.path) || "").trim();
    let n = nc.countChars(raw, { excludeHeadings: true });
    if (idx === 0) {
      if (n > Math.trunc(recentBudget * 1.3)) {
        raw = trimTail(raw, recentBudget);
        n = nc.countChars(raw, { excludeHeadings: true });
      }
      picked.push([c.num, `### ${c.rel}（最近正文字数：${n}）\n\n${raw}`]);
      usedNums.add(c.num);
      acc += n;
    } else if (acc + n <= recentBudget) {
      picked.push([c.num, `### ${c.rel}（正文字数：${n}）\n\n${raw}`]);
      usedNums.add(c.num);
      acc += n;
    } else if (chSummaries.has(c.num)) {
      const [hdr, sBody] = chSummaries.get(c.num);
      picked.push([c.num, `### ${hdr.replace(/^#+\s*/, "")}（大章预算降级为摘要）\n\n${sBody}`]);
      usedNums.add(c.num);
      acc += nc.countChars(sBody);
    }
  }

  picked.sort((a, b) => a[0] - b[0]);
  return [picked.map(([, b]) => b), usedNums];
}

export function retrieveRelatedSummaries(chSummaries, excludeNums, keywords, maxChars) {
  if (!chSummaries || chSummaries.size === 0 || !keywords || keywords.length === 0 || maxChars < 300) {
    return [];
  }
  const kws = keywords.filter((k) => k.length >= 2);
  if (kws.length === 0) return [];

  const scored = [];
  for (const [num, [hdr, body]] of chSummaries.entries()) {
    if (excludeNums.has(num)) continue;
    let score = 0;
    for (const k of kws) {
      if (body.includes(k) || hdr.includes(k)) score += 1;
    }
    if (score > 0) scored.push([score, num, hdr, body]);
  }
  scored.sort((a, b) => b[0] - a[0] || b[1] - a[1]);

  const results = [];
  let acc = 0;
  for (const [, , hdr, body] of scored.slice(0, 6)) {
    const n = nc.countChars(body);
    if (results.length > 0 && acc + n > maxChars) break;
    results.push(`### ${hdr.replace(/^#+\s*/, "")}\n\n${body}`);
    acc += n;
  }
  return results;
}

function printUsage() {
  console.log(
`usage: novel_context.mjs [-h] [--chapter CHAPTER] [--chars CHARS]
                         [--keywords KEYWORDS] [--budget BUDGET]
                         [--recent-budget RECENT_BUDGET] [--json]
                         [book]

长篇中文小说上下文按需打包助手（只读，不改文件）

positional arguments:
  book                  书目录

options:
  -h, --help            show this help message and exit
  --chapter CHAPTER     目标要写的章号（默认：最新已有章 + 1）
  --chars CHARS         本章出场人物，逗号分隔（可选，未填自动推断）
  --keywords KEYWORDS   额外检索关键词，逗号分隔（可选）
  --budget BUDGET       上下文总汉字预算（默认 15000）
  --recent-budget RECENT_BUDGET
                        最近正文总字数预算（默认 9000）
  --json                输出 JSON`,
  );
}

function parseIntArg(flag, raw) {
  if (raw === undefined || !/^-?\d+$/.test(String(raw))) {
    console.error(`参数错误：${flag} 需要整数，收到：${raw ?? "(空)"}`);
    process.exit(2);
  }
  return Number.parseInt(raw, 10);
}

function parseCliArgs(argv) {
  const args = {
    book: ".",
    chapter: null,
    chars: "",
    keywords: "",
    budget: 15000,
    recentBudget: 9000,
    json: false,
    help: false,
  };
  const positional = [];

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const readVal = () => (a.includes("=") ? a.slice(a.indexOf("=") + 1) : argv[++i]);
    if (a === "-h" || a === "--help") {
      args.help = true;
    } else if (a === "--json") {
      args.json = true;
    } else if (a === "--chapter" || a.startsWith("--chapter=")) {
      args.chapter = parseIntArg("--chapter", readVal());
    } else if (a === "--chars" || a.startsWith("--chars=")) {
      const v = readVal();
      if (v === undefined) {
        console.error("参数错误：--chars 缺少取值");
        process.exit(2);
      }
      args.chars = v;
    } else if (a === "--keywords" || a.startsWith("--keywords=")) {
      const v = readVal();
      if (v === undefined) {
        console.error("参数错误：--keywords 缺少取值");
        process.exit(2);
      }
      args.keywords = v;
    } else if (a === "--budget" || a.startsWith("--budget=")) {
      args.budget = parseIntArg("--budget", readVal());
    } else if (a === "--recent-budget" || a.startsWith("--recent-budget=")) {
      args.recentBudget = parseIntArg("--recent-budget", readVal());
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
  if (!nc.isDir(book)) {
    console.error(`目录不存在：${book}`);
    process.exit(2);
  }

  const chapters = nc.findChapters(book);
  const latestNum = chapters.reduce((acc, c) => Math.max(acc, c.num), 0);
  const targetCh = args.chapter !== null ? args.chapter : latestNum + 1;

  const [settingsRel, settingsText] = readFirst(book, "settings.md", "设定.md", "archive.md", "档案.md");
  const [progRel, progText] = readFirst(book, "tracking/progress.md", "追踪/进度.md");
  const [outlineRel, outlineText] = readFirst(book, "outline.md", "大纲.md");
  const [charRel, charText] = readFirst(book, "characters.md", "人物.md");
  const [tlRel, tlText] = readFirst(book, "tracking/timeline.md", "追踪/时间线.md");

  const [chSummaries, volOverviews] = loadAllSummaries(book);
  const recentBody =
    chapters.length > 0 ? nc.stripComments(nc.readText(chapters[chapters.length - 1].path) || "") : "";

  const [outlineSlice, targetRowText, autoChars] = extractOutlineSlice(outlineText, targetCh);
  const wantedChars = unique([...splitCsv(args.chars), ...autoChars]);
  const [charSlice, charMeta] = extractCharactersSlice(charText, wantedChars, recentBody);
  const [fbSlice, fbMeta] = extractForeshadowingSlice(book, targetCh);

  const extraKws = splitCsv(args.keywords);
  const allKeywords = unique([...wantedChars, ...extraKws]);
  const contextProbe = [targetRowText, recentBody.slice(0, 4000), progText].join("\n");
  const [glossarySlice, glossaryMeta] = extractGlossarySlice(book, targetCh, contextProbe, allKeywords);
  const tlSlice = extractTimelineSlice(tlText);
  const [recentBlocks, recentNums] = packRecentChapters(chapters, chSummaries, args.recentBudget);

  const sections = [];
  if (settingsText) {
    sections.push(["设定与文风锚点", settingsRel, trimHead(nc.stripComments(settingsText).trim(), 3500)]);
  }
  if (progText) {
    sections.push(["当前进度", progRel, nc.stripComments(progText).trim()]);
  }
  if (outlineSlice) {
    sections.push(["大纲与目标章纲", outlineRel, outlineSlice]);
  }
  if (volOverviews.length > 0) {
    sections.push(["往卷梗概", "tracking/summaries", volOverviews.join("\n\n")]);
  }
  if (charSlice) {
    sections.push(["出场 / 活跃人物卡", charRel, charSlice]);
  }
  if (fbSlice) {
    sections.push(["待回收活跃伏笔", "foreshadowing", fbSlice]);
  }
  if (glossarySlice) {
    sections.push(["相关设定词典", "glossary", glossarySlice]);
  }
  if (tlSlice) {
    sections.push(["时间线 / 知情人 / 世界状态", tlRel, tlSlice]);
  }
  if (recentBlocks.length > 0) {
    sections.push(["最近章节衔接", "chapters", recentBlocks.join("\n\n")]);
  }

  let usedChars = sections.reduce((sum, [, , body]) => sum + nc.countChars(body), 0);
  const remain = Math.max(0, args.budget - usedChars);
  const relatedSums = retrieveRelatedSummaries(chSummaries, recentNums, allKeywords, remain);
  if (relatedSums.length > 0) {
    sections.push(["命中的相关早期摘要", "summaries", relatedSums.join("\n\n")]);
    usedChars += relatedSums.reduce((sum, b) => sum + nc.countChars(b), 0);
  }

  const meta = {
    book,
    targetChapter: targetCh,
    totalChars: usedChars,
    budget: args.budget,
    overBudget: usedChars > args.budget,
    characters: charMeta,
    foreshadowing: fbMeta,
    glossary: glossaryMeta,
    matchedEarlySummaries: relatedSums.length,
  };

  if (args.json) {
    console.log(
      JSON.stringify(
        {
          meta,
          sections: sections.map(([title, source, content]) => ({
            title,
            source,
            chars: nc.countChars(content),
            content,
          })),
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`# 第 ${targetCh} 章写作上下文包（${path.basename(book)}）\n`);
    for (const [title, src, body] of sections) {
      console.log(`## ${title}  \`[${src}]\`\n`);
      console.log(body);
      console.log();
    }
    console.log("---");
    const status = !meta.overBudget
      ? "预算内"
      : `略超预算 ${args.budget}，可按需调小 --recent-budget 或精简设定`;
    console.log(
      `> 打包统计：约 ${usedChars} 汉字（${status}）；` +
      `人物 ${charMeta.included}/${charMeta.total}、` +
      `活跃伏笔 ${fbMeta.active}/${fbMeta.total}、` +
      `词典 ${glossaryMeta.included}/${glossaryMeta.total}、` +
      `命中早期摘要 ${relatedSums.length} 篇`,
    );
  }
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
