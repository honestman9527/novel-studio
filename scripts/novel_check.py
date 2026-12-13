#!/usr/bin/env python3
# /// script
# requires-python = ">=3.8"
# dependencies = []
# ///
"""novel_check.py — 通用中文小说项目体检（仅标准库，Python >= 3.8）

用法：
    python novel_check.py <书目录> [--tier short|medium|long] [--json]
    uv run --no-project novel_check.py <书目录> [--tier short|medium|long] [--json]

检查项（只报告，不改任何文件）：
    1. 字数统计：每章纯正文汉字数 + 全书累计，对照目标单章字数或均值查异常短章
    2. 档案齐全度：按篇幅档位核对必备档案（支持独立 glossary.md 与分卷 summaries/）
    3. 模板注释残留：提醒清理未删除的 <!-- --> 指导注释
    4. 章节编号：重号 / 断号（同时兼容短篇单正文文件）
    5. 伏笔表：字段缺失 / 逾期未收（支持范围与卷号，主线逾期为错误）
    6. 设定与事实词典：计划揭示章逾期提醒
    7. 章节摘要覆盖率（长篇，支持单文件与按卷分文件，宽容当前草稿章）
    8. 进度档与实际章节同步（兼容 Markdown 加粗与草稿状态识别）
    9. 活跃档案体积提醒：单份活跃档案偏胖时温和提示拆分或物理归档（仅警告，不阻断）
   10. AI 味启发式扫描：非重叠标记词密度 + 叙事段首重复（仅提示，文风以人工为准）

退出码：0 = 无错误（可能有警告）；1 = 有错误；2 = 参数/目录问题
档案文件名默认英文（settings.md / characters.md / outline.md / glossary.md / tracking/*.md / chapters/），
同时兼容中文旧名（设定.md / 人物.md / 大纲.md / 词典.md / 追踪/*.md / 正文/）。
"""
import argparse
import json
import re
import sys
from pathlib import Path

CJK = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff]")
COMMENT = re.compile(r"<!--[\s\S]*?-->")
HEADING_LINE = re.compile(r"^\s*#+\s+.*$", re.M)
TIER_NAMES = {"short": "短篇", "medium": "中篇", "long": "长篇"}

# 已知非正文档案文件名（小写），用于短篇单正文文件兜底识别时排除
KNOWN_ARCHIVE_NAMES = {
    "settings.md", "设定.md",
    "characters.md", "人物.md",
    "outline.md", "大纲.md",
    "glossary.md", "词典.md", "设定词典.md",
    "ideas.md", "灵感.md",
    "archive.md", "档案.md",
    "readme.md", "license.md", "chapter-template.md",
}
SINGLE_STORY_PREFERRED = {
    "story.md", "正文.md", "novel.md", "manuscript.md", "text.md", "draft.md",
}
SPECIAL_CHAPTER_RE = re.compile(r"(楔子|序章|序幕|引子|尾声|番外|后记)")
DIALOGUE_OPENERS = ('“', '「', '『', '"', "'", '‘')
ARCHIVE_BLOAT_CHARS = 12000
SUMMARY_SINGLE_FILE_MAX_CHAPTERS = 40

# 含常见完整组合词；编译为长度降序联合正则，单遍非重叠最长匹配避免子串重复计数
AI_MARKERS = [
    "眼中闪过一丝", "嘴角勾起一抹", "嘴角微微上扬",
    "然而", "与此同时", "值得一提的是", "不可否认", "毋庸置疑", "综上所述", "总而言之",
    "令人难以置信", "眼中闪过", "嘴角勾起", "勾起一抹", "闪过一丝", "空气仿佛", "时间仿佛",
    "不禁", "仿佛", "宛如", "犹如", "一丝", "一抹", "非常", "极其", "无比",
    "深深地", "缓缓地", "默默地", "轻轻地", "静静地", "淡淡的",
]
AI_COMBINED_RE = re.compile(
    "|".join(re.escape(w) for w in sorted(set(AI_MARKERS), key=len, reverse=True))
)
AI_REGEX = [
    ("不是…而是…", re.compile(r"不是[^。，！？\n]{1,12}而是")),
]


def strip_comments(text: str) -> str:
    return COMMENT.sub("", text)


def strip_headings(text: str) -> str:
    return HEADING_LINE.sub("", text)


def count_chars(text: str, *, exclude_headings: bool = False) -> int:
    clean = strip_comments(text)
    if exclude_headings:
        clean = strip_headings(clean)
    return len(CJK.findall(clean))


def read_text(path: Path):
    try:
        return path.read_text(encoding="utf-8")
    except OSError:
        return None


def clean_md_inline(s: str) -> str:
    """去除常见行内 Markdown 强调/代码标记，便于解析字段值"""
    return re.sub(r"[*_`~]", "", s).strip()


def extract_field(text: str, field_name: str):
    """从 Markdown 列表/键值行中提取指定字段值，忽略注释和加粗标记"""
    if not text:
        return None
    for raw in strip_comments(text).splitlines():
        line = re.sub(r"^\s*[-*+]\s*", "", raw).strip()
        if not line:
            continue
        cleaned = clean_md_inline(line)
        m = re.match(rf"^{re.escape(field_name)}\s*[：:]\s*(.*)$", cleaned)
        if m:
            val = m.group(1).strip()
            if val:
                return val
    return None


def parse_target_chapter(s):
    """解析计划回收/揭示章号：支持范围（取上界）、卷+章（忽略卷号）、单章与纯数字。
    若仅指定卷（如「第2卷末尾」）或文字描述（如「结局」），返回 None 避免误报。
    """
    text = clean_md_inline(strip_comments(str(s or "")))
    if not text:
        return None
    # 1. 明确含「章」的范围，例如「第30–50章」「第2卷 第30-50章」→ 取上界
    m_range = re.findall(r"第?\s*(\d+)\s*[-–—~～至到]\s*第?\s*(\d+)\s*章", text)
    if m_range:
        return int(m_range[-1][1])
    # 2. 明确含「章」的章号，例如「第50章前后」「第2卷第50章」「50章」→ 取最后一个章号
    m_ch = re.findall(r"第?\s*(\d+)\s*章", text)
    if m_ch:
        return int(m_ch[-1])
    # 3. 含「卷」但不含「章」，无法按章号精确判逾期
    if "卷" in text:
        return None
    # 4. 纯数字范围，例如「30-50」→ 取上界
    m_num_range = re.findall(r"(\d+)\s*[-–—~～至到]\s*(\d+)", text)
    if m_num_range:
        return int(m_num_range[-1][1])
    # 5. 纯数字或仅含数字的简写，例如「50」「约50」
    m_plain = re.fullmatch(r"[约大约近左右前后\s]*(\d+)[左右前后\s]*", text)
    if m_plain:
        return int(m_plain.group(1))
    return None


def parse_tables(md: str):
    """解析 Markdown 表格，返回 [{header: [...], rows: [[...]]}]"""
    tables, cur = [], None
    for line in strip_comments(md).splitlines():
        t = line.strip()
        if t.startswith("|") and t.endswith("|"):
            cells = [c.strip() for c in t[1:-1].split("|")]
            if all(re.fullmatch(r":?-{2,}:?", c) for c in cells):
                continue  # 分隔行
            if cur is None:
                cur = {"header": cells, "rows": []}
                tables.append(cur)
            else:
                cur["rows"].append(cells)
        else:
            cur = None
    return tables


def find_chapters(book: Path):
    """查找章节文件；若无分章命名，则兼容短篇单正文文件。"""
    for sub in ("chapters", "正文", "."):
        d = book / sub
        if not d.is_dir():
            continue
        files = []
        for f in sorted(d.glob("*.md")):
            m = re.search(r"第(\d+)章", f.name) or re.match(r"^(\d+)[-_.\s]", f.name)
            if m:
                files.append({
                    "path": f,
                    "rel": str(Path(sub) / f.name) if sub != "." else f.name,
                    "num": int(m.group(1)),
                    "name": f.name,
                    "single_file": False,
                })
        if files:
            return sorted(files, key=lambda c: (c["num"], c["name"]))

    # 兜底：chapters/ 或 正文/ 下的非模板 md，或根目录单篇短篇正文
    for sub in ("chapters", "正文"):
        d = book / sub
        if not d.is_dir():
            continue
        cands = [f for f in sorted(d.glob("*.md"))
                 if f.name.lower() != "chapter-template.md"]
        if cands:
            return [{
                "path": f,
                "rel": str(Path(sub) / f.name),
                "num": idx,
                "name": f.name,
                "single_file": len(cands) == 1,
            } for idx, f in enumerate(cands, start=1)]

    root_cands = [
        f for f in sorted(book.glob("*.md"))
        if f.name.lower() not in KNOWN_ARCHIVE_NAMES
    ]
    preferred = [f for f in root_cands if f.name.lower() in SINGLE_STORY_PREFERRED]
    chosen = preferred[:1] if preferred else (root_cands if len(root_cands) == 1 else [])
    if chosen:
        f = chosen[0]
        return [{
            "path": f,
            "rel": f.name,
            "num": 1,
            "name": f.name,
            "single_file": True,
        }]
    return []


def detect_tier(book: Path, total: int, flag):
    if flag:
        return flag, "命令行指定"
    for name in ("settings.md", "设定.md", "archive.md", "档案.md"):
        settings = read_text(book / name)
        if not settings:
            continue
        val = extract_field(settings, "篇幅档位")
        if val:
            m = re.search(r"(短篇|中篇|长篇)", val)
            if m:
                return {"短篇": "short", "中篇": "medium", "长篇": "long"}[m.group(1)], name
    tier = "short" if total <= 30000 else "medium" if total <= 100000 else "long"
    return tier, f"按累计字数推断（{total} 字）"


def detect_target_chapter_chars(book: Path):
    """尝试从 settings.md 读取目标单章字数下限（如 3000-4000 返回 3000）。"""
    def parse_num_token(num_s: str, unit: str) -> int:
        v = float(num_s)
        if unit == "万":
            return int(v * 10000)
        if unit == "千":
            return int(v * 1000)
        return int(v)

    for name in ("settings.md", "设定.md", "archive.md", "档案.md"):
        settings = read_text(book / name)
        if not settings:
            continue
        val = extract_field(settings, "单章字数")
        if not val:
            # 兼容旧版写在同一行：「篇幅档位：长篇；目标总字数 50 万、单章字数 3000」
            tier_line = extract_field(settings, "篇幅档位") or ""
            m_inline = re.search(r"单章字数\s*[：:约]?\s*([^\n；;]+)", tier_line)
            val = m_inline.group(1) if m_inline else None
        if not val:
            continue
        nums = [
            parse_num_token(n, u)
            for n, u in re.findall(r"(\d+(?:\.\d+)?)\s*([万千])?", val)
        ]
        # 过滤掉极小的无意义数字
        valid = [n for n in nums if n >= 200]
        if valid:
            return min(valid)
    return None


def extract_character_names(book: Path):
    """提取主要角色姓名，用于在段首重复检测中降低主角名误报。"""
    names = set()
    for rel in ("characters.md", "人物.md"):
        text = read_text(book / rel)
        if not text:
            continue
        for m in re.finditer(r"^##\s+([^\n·•|/（(]+)", strip_comments(text), re.M):
            name = clean_md_inline(m.group(1)).strip()
            if 2 <= len(name) <= 4 and name not in ("姓名", "主角", "配角", "反派"):
                names.add(name[:2])
    return names


def ai_scan(text: str, char_prefixes=None):
    body = strip_headings(strip_comments(text))
    hits, total = {}, 0
    for m in AI_COMBINED_RE.finditer(body):
        w = m.group(0)
        hits[w] = hits.get(w, 0) + 1
        total += 1
    for label, rx in AI_REGEX:
        n = len(rx.findall(body))
        if n:
            hits[label] = hits.get(label, 0) + n
            total += n

    char_prefixes = char_prefixes or set()
    starts = {}
    narrative_paras = 0
    for p in re.split(r"\n\s*\n", body):
        p = p.strip()
        if not p or p[0] in DIALOGUE_OPENERS:
            continue
        if count_chars(p) >= 10:
            narrative_paras += 1
            k = p[:2]
            starts[k] = starts.get(k, 0) + 1

    repeated = []
    if narrative_paras >= 8:
        for k, n in starts.items():
            ratio = n / narrative_paras
            min_hits = 6 if k in char_prefixes else 4
            min_ratio = 0.18 if k in char_prefixes else 0.12
            if n >= min_hits and ratio >= min_ratio:
                repeated.append((k, n))
        repeated.sort(key=lambda x: -x[1])
        repeated = repeated[:5]
    return {"total": total, "hits": hits, "repeated": repeated}


def collect_summary_files(book: Path):
    """收集章节摘要文件：兼容单文件 tracking/summaries.md 与按卷目录 tracking/summaries/*.md。"""
    files = []
    for rel in ("tracking/summaries.md", "追踪/章节摘要.md"):
        p = book / rel
        if p.is_file():
            files.append(p)
    for rel_dir in ("tracking/summaries", "追踪/章节摘要"):
        d = book / rel_dir
        if d.is_dir():
            files.extend(sorted(d.glob("*.md")))
    return files


def check_leftover_comments(book: Path, chapters):
    """扫描已存在的档案与正文文件，提示未删除的模板注释。"""
    targets = []
    seen = set()
    archive_rels = (
        "settings.md", "设定.md", "characters.md", "人物.md",
        "outline.md", "大纲.md", "glossary.md", "词典.md", "设定词典.md",
        "archive.md", "档案.md", "ideas.md", "灵感.md",
        "tracking/foreshadowing.md", "追踪/伏笔.md",
        "tracking/timeline.md", "追踪/时间线.md",
        "tracking/progress.md", "追踪/进度.md",
    )
    for rel in archive_rels:
        p = book / rel
        if p.is_file() and p.resolve() not in seen:
            seen.add(p.resolve())
            targets.append((rel, p))
    for p in collect_summary_files(book):
        if p.resolve() not in seen:
            seen.add(p.resolve())
            targets.append((str(p.relative_to(book)).replace("\\", "/"), p))
    for c in chapters:
        p = c["path"]
        if p.resolve() not in seen:
            seen.add(p.resolve())
            targets.append((c["rel"].replace("\\", "/"), p))

    leftovers = []
    for label, p in targets:
        text = read_text(p) or ""
        cnt = len(COMMENT.findall(text))
        if cnt:
            leftovers.append((label, cnt))
    return leftovers


def check_archive_bloat(book: Path):
    """宽松检查活跃档案体量，避免中短篇受扰；仅在确实偏胖时给出温和的拆档/打包提示。"""
    tips = []
    # 单文件摘要检查
    for rel in ("tracking/summaries.md", "追踪/章节摘要.md"):
        p = book / rel
        if not p.is_file():
            continue
        text = read_text(p) or ""
        n_chars = count_chars(text)
        n_chs = len(re.findall(r"^##\s*第\s*\d+\s*章", strip_comments(text), re.M))
        if n_chars > ARCHIVE_BLOAT_CHARS or n_chs > SUMMARY_SINGLE_FILE_MAX_CHAPTERS:
            tips.append(
                f"「{rel}」体量偏大（约 {n_chars} 字 / {n_chs} 章），"
                "可按卷拆到 tracking/summaries/vol-01.md 等以减轻上下文负担"
            )

    file_hints = [
        (("outline.md", "大纲.md"), "可将设定词典迁至 glossary.md 或把往卷章纲移入 archive/"),
        (("characters.md", "人物.md"), "卷末可顺手将长期退场配角迁到独立 archive/ 文件（同文件末尾归档仍占读取体积）"),
        (("tracking/foreshadowing.md", "追踪/伏笔.md"), "卷末可顺手把已回收/弃用伏笔迁到 tracking/archive/ 保持活跃表轻快"),
        (("tracking/timeline.md", "追踪/时间线.md"), "卷末可把往卷流水账和已公开旧秘密迁到 tracking/archive/，仅留当前卷与最新快照"),
        (("glossary.md", "词典.md", "设定词典.md"), "写新章前可用 scripts/novel_context.py（或 novel_context.mjs）按需切片读取，避免整表塞入上下文"),
    ]
    for rels, hint in file_hints:
        for rel in rels:
            p = book / rel
            if not p.is_file():
                continue
            n_chars = count_chars(read_text(p) or "")
            if n_chars > ARCHIVE_BLOAT_CHARS:
                tips.append(f"「{rel}」已达约 {n_chars} 字，{hint}")
            break
    return tips


def main():
    # Windows 控制台默认 GBK，强制 UTF-8 输出避免 UnicodeEncodeError
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description="通用中文小说项目体检（只报告，不改文件）")
    ap.add_argument("book", nargs="?", default=".", help="书目录")
    ap.add_argument("--tier", choices=["short", "medium", "long"], help="篇幅档位（默认自动检测）")
    ap.add_argument("--json", action="store_true", help="输出 JSON")
    args = ap.parse_args()

    book = Path(args.book).resolve()
    if not book.is_dir():
        print(f"目录不存在：{book}", file=sys.stderr)
        sys.exit(2)

    errors, warnings, infos = [], [], []
    chapters = find_chapters(book)
    char_prefixes = extract_character_names(book)
    total = 0
    stats = []
    for c in chapters:
        text = read_text(c["path"]) or ""
        n = count_chars(text, exclude_headings=True)
        total += n
        stats.append({**c, "chars": n, "ai": ai_scan(text, char_prefixes)})
    max_num = max((c["num"] for c in chapters), default=0)
    tier, tier_source = detect_tier(book, total, args.tier)
    target_ch_chars = detect_target_chapter_chars(book)

    # 1. 字数
    infos.append(f"档位：{TIER_NAMES[tier]}（{tier_source}）")
    if len(chapters) == 1 and chapters[0].get("single_file"):
        infos.append(f"正文文件：{chapters[0]['rel']}；累计汉字：{total}")
    else:
        infos.append(f"章节数：{len(chapters)}；累计汉字：{total}")
    if stats:
        lens = [c["chars"] for c in stats]
        avg = round(total / len(stats))
        if not (len(stats) == 1 and stats[0].get("single_file")):
            target_hint = f"（目标单章下限 {target_ch_chars}）" if target_ch_chars else ""
            infos.append(f"单章字数：最短 {min(lens)} / 最长 {max(lens)} / 平均 {avg}{target_hint}")
            for c in stats:
                if SPECIAL_CHAPTER_RE.search(c["name"]) or c["num"] == 0:
                    continue
                if target_ch_chars:
                    if c["chars"] < target_ch_chars * 0.5:
                        warnings.append(
                            f"「{c['name']}」仅 {c['chars']} 字，不足目标单章字数（{target_ch_chars}）一半，疑似未写完或偏短"
                        )
                elif len(stats) >= 2 and c["chars"] < avg * 0.5:
                    warnings.append(f"「{c['name']}」仅 {c['chars']} 字，不足平均一半，疑似未写完或水章")
    else:
        warnings.append("未找到章节或正文文件（chapters/ 或 正文/ 下的 NNN-*.md / 第NNN章*.md，或短篇单正文文件）")

    # 2. 档案齐全度
    def has_any(*rels):
        return any((book / r).exists() for r in rels)

    summary_files = collect_summary_files(book)
    has_summaries = bool(summary_files)

    required = {
        "short": [("settings.md", "设定.md", "archive.md", "档案.md"),
                  ("outline.md", "大纲.md", "archive.md", "档案.md")],
        "medium": [("settings.md", "设定.md"), ("characters.md", "人物.md"),
                   ("outline.md", "大纲.md"), ("tracking/foreshadowing.md", "追踪/伏笔.md"),
                   ("tracking/progress.md", "追踪/进度.md")],
        "long": [("settings.md", "设定.md"), ("characters.md", "人物.md"),
                 ("outline.md", "大纲.md"), ("tracking/foreshadowing.md", "追踪/伏笔.md"),
                 ("tracking/timeline.md", "追踪/时间线.md"), ("tracking/progress.md", "追踪/进度.md")],
    }[tier]
    for group in required:
        if not has_any(*group):
            errors.append(f"缺少必备档案：{group[0]}")
    if tier == "long" and not has_summaries:
        errors.append("缺少必备档案：tracking/summaries.md（或 tracking/summaries/*.md）")
    if tier == "medium":
        if not has_any("tracking/timeline.md", "追踪/时间线.md"):
            warnings.append("中篇建议建立 tracking/timeline.md")
        if not has_summaries:
            warnings.append("中篇建议建立 tracking/summaries.md")

    # 3. 模板注释残留
    for rel, cnt in check_leftover_comments(book, chapters):
        warnings.append(f"「{rel}」残留 {cnt} 处 <!-- --> 模板注释，请填写完毕后删除")

    # 4. 章节编号（单文件短篇不检查断号）
    if chapters and not (len(chapters) == 1 and chapters[0].get("single_file")):
        seen = {}
        for c in chapters:
            if c["num"] in seen:
                errors.append(f"章号重复：第{c['num']}章（{seen[c['num']]} 与 {c['name']}）")
            else:
                seen[c["num"]] = c["name"]
        positive_nums = [n for n in seen if n > 0]
        if positive_nums:
            missing = [i for i in range(1, max(positive_nums) + 1) if i not in seen]
            if missing:
                warnings.append("章号断档：" + "、".join(f"第{n}章" for n in missing) + "（有意留空可忽略）")

    # 5. 伏笔表
    fb_text = (read_text(book / "tracking/foreshadowing.md") or read_text(book / "追踪/伏笔.md")
               or read_text(book / "outline.md") or read_text(book / "大纲.md") or "")
    fb_table = next((t for t in parse_tables(fb_text)
                     if "编号" in t["header"] and any("伏笔" in h for h in t["header"])), None)
    fb_open = fb_overdue = 0
    if fb_table:
        header = fb_table["header"]

        def col(name):
            return next((i for i, h in enumerate(header) if name in h), -1)

        i_id, i_name, i_plant, i_plan, i_imp, i_status = (
            col("编号"), col("伏笔"), col("埋点"), col("回收"), col("重要度"), col("状态"))
        for row in fb_table["rows"]:
            def cell(i):
                return clean_md_inline(row[i]) if 0 <= i < len(row) else ""
            fid = cell(i_id) or "?"
            status = cell(i_status)
            if not cell(i_name):
                warnings.append(f"伏笔 {fid}：内容为空")
                continue
            if re.search(r"已回收|弃用", status):
                continue
            fb_open += 1
            if not cell(i_plant):
                warnings.append(f"伏笔 {fid}：缺埋点章")
            if not cell(i_imp):
                warnings.append(f"伏笔 {fid}：缺重要度")
            plan = parse_target_chapter(cell(i_plan))
            if plan is not None and max_num > plan:
                fb_overdue += 1
                msg = f"伏笔 {fid}「{cell(i_name)}」计划第{plan}章前回收，现已写到第{max_num}章仍待回收"
                if "主线" in cell(i_imp):
                    errors.append(msg + "（主线坑必收）")
                else:
                    warnings.append(msg)
        infos.append(f"伏笔：待回收 {fb_open} 条，其中逾期 {fb_overdue} 条")
    elif tier != "short":
        warnings.append("未找到伏笔表（tracking/foreshadowing.md 或大纲中的编号表）")

    # 6. 设定与事实词典（支持独立 glossary.md 与 outline.md 内嵌表）
    glossary_tables = []
    for rel in ("glossary.md", "词典.md", "设定词典.md", "outline.md", "大纲.md"):
        t_text = read_text(book / rel)
        if not t_text:
            continue
        for tbl in parse_tables(t_text):
            if any(("名词" in h or "事实" in h) for h in tbl["header"]) and any("揭示" in h for h in tbl["header"]):
                glossary_tables.append(tbl)
    g_total = g_overdue = 0
    for tbl in glossary_tables:
        header = tbl["header"]
        i_term = next((i for i, h in enumerate(header) if "名词" in h or "事实" in h), -1)
        i_known = next((i for i, h in enumerate(header) if "已知" in h), -1)
        i_truth = next((i for i, h in enumerate(header) if "真相" in h), -1)
        i_plan = next((i for i, h in enumerate(header) if "揭示" in h), -1)
        for row in tbl["rows"]:
            def gcell(i):
                return clean_md_inline(row[i]) if 0 <= i < len(row) else ""
            term = gcell(i_term)
            if not term:
                continue
            g_total += 1
            plan_raw = gcell(i_plan)
            if re.search(r"已揭示|已兑现|弃用|公开|无需", plan_raw):
                continue
            plan = parse_target_chapter(plan_raw)
            known, truth = gcell(i_known), gcell(i_truth)
            if plan is not None and max_num > plan and truth and known != truth:
                g_overdue += 1
                warnings.append(
                    f"词典「{term}」计划第{plan}章前揭示，现已写到第{max_num}章，"
                    "请确认是否已兑现并更新「读者已知」或标记「已揭示/弃用」"
                )
    if glossary_tables:
        infos.append(f"设定词典：已登记 {g_total} 条，其中待揭示逾期 {g_overdue} 条")

    # 7. 进度同步与草稿状态识别
    prog = read_text(book / "tracking/progress.md") or read_text(book / "追踪/进度.md")
    prog_num = None
    is_draft = False
    if prog and chapters:
        ch_field = extract_field(prog, "当前章节")
        if ch_field:
            m = re.search(r"第?\s*(\d+)\s*章", ch_field)
            if m:
                prog_num = int(m.group(1))
                is_draft = bool(re.search(r"草稿", ch_field))
                if prog_num != max_num:
                    warnings.append(f"进度档写「第{prog_num}章」，实际最新为第{max_num}章，进度未同步")
            elif not (len(chapters) == 1 and chapters[0].get("single_file")):
                warnings.append("进度档「当前章节」未识别到章号，请按「第 N 章（草稿/已定稿）」填写")
        elif not (len(chapters) == 1 and chapters[0].get("single_file")):
            warnings.append("进度档未填写「当前章节」")

    # 8. 章节摘要覆盖（长篇；兼容单文件与按卷分文件，宽容当前草稿章）
    if tier == "long" and has_summaries:
        covered = {}
        for sf in summary_files:
            sum_text = read_text(sf) or ""
            for m in re.finditer(r"^##\s*第\s*(\d+)\s*章[^\n]*\n([\s\S]*?)(?=^##\s|\Z)", sum_text, re.M):
                ch_n = int(m.group(1))
                covered[ch_n] = max(covered.get(ch_n, 0), count_chars(m.group(2)))
        for c in chapters:
            if c["num"] <= 0:
                continue
            n = covered.get(c["num"])
            if n is None:
                if is_draft and prog_num == c["num"]:
                    infos.append(f"第{c['num']}章为草稿态，定稿后再补正式摘要与长期档案")
                else:
                    warnings.append(f"第{c['num']}章 缺摘要")
            elif n < 50:
                warnings.append(f"第{c['num']}章 摘要过短（{n} 字），疑似占位")

    # 9. 活跃档案体积提醒（温和警告，不报错）
    for tip in check_archive_bloat(book):
        warnings.append(tip)

    # 10. AI 味扫描（启发式，仅提示）
    for c in stats:
        if not c["chars"]:
            continue
        density = c["ai"]["total"] / c["chars"] * 1000
        if density > 8:
            top = "、".join(f"{w}×{n}" for w, n in
                            sorted(c["ai"]["hits"].items(), key=lambda x: -x[1])[:5])
            warnings.append(f"「{c['name']}」AI 味标记词密度 {density:.1f}/千字（{top}）"
                            "——按 craft.md 症状表人工复核，勿机械替换")
        if c["ai"]["repeated"]:
            rep = "、".join(f"「{k}…」×{n}" for k, n in c["ai"]["repeated"])
            warnings.append(f"「{c['name']}」叙事段首重复：{rep}（长短交错、单句成段做停顿）")

    # 输出
    if args.json:
        print(json.dumps({
            "book": str(book),
            "tier": tier,
            "totalChars": total,
            "targetChapterChars": target_ch_chars,
            "isDraft": is_draft,
            "chapters": [{"rel": c["rel"], "num": c["num"], "name": c["name"],
                          "chars": c["chars"], "ai": c["ai"]} for c in stats],
            "errors": errors,
            "warnings": warnings,
            "infos": infos,
        }, ensure_ascii=False, indent=2))
    else:
        print(f"== 小说体检：{book} ==")
        for i in infos:
            print("  " + i)
        if stats:
            print("-- 各章字数 --")
            for c in stats:
                label = c["rel"] if c.get("single_file") else f"第{c['num']:03d}章"
                print(f"  {label}  {c['chars']} 字  {c['name']}")
        print(f"-- 结果：{len(errors)} 错误 / {len(warnings)} 警告 --")
        for e in errors:
            print("  ❌ " + e)
        for w in warnings:
            print("  ⚠️  " + w)
        if not errors and not warnings:
            print("  ✅ 全部通过")
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
