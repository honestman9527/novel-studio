#!/usr/bin/env python3
"""novel_check.py — 通用中文小说项目体检（仅标准库，Python >= 3.8）

用法：
    python novel_check.py <书目录> [--tier short|medium|long] [--json]

检查项（只报告，不改任何文件）：
    1. 字数统计：每章汉字数 + 全书累计
    2. 档案齐全度：按篇幅档位核对必备档案
    3. 章节编号：重号 / 断号
    4. 伏笔表：字段缺失 / 逾期未收（主线逾期为错误）
    5. 章节摘要覆盖率（长篇）
    6. 进度档与实际章节是否同步
    7. AI 味启发式扫描：标记词密度 + 段首重复（仅提示，文风判断仍以人工为准）

退出码：0 = 无错误（可能有警告）；1 = 有错误；2 = 参数/目录问题
档案文件名默认英文（settings.md / characters.md / outline.md / tracking/*.md / chapters/），
同时兼容中文旧名（设定.md / 人物.md / 大纲.md / 追踪/*.md / 正文/）。
"""
import argparse
import json
import re
import sys
from pathlib import Path

CJK = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff]")
COMMENT = re.compile(r"<!--[\s\S]*?-->")
TIER_NAMES = {"short": "短篇", "medium": "中篇", "long": "长篇"}

AI_MARKERS = [
    "然而", "与此同时", "值得一提的是", "不可否认", "毋庸置疑", "综上所述", "总而言之",
    "令人难以置信", "眼中闪过", "嘴角勾起", "勾起一抹", "闪过一丝", "空气仿佛", "时间仿佛",
    "不禁", "仿佛", "宛如", "犹如", "一丝", "一抹", "非常", "极其", "无比",
    "深深地", "缓缓地", "默默地", "轻轻地", "静静地", "淡淡的",
]
AI_REGEX = [re.compile(r"不是[^。，！？]{1,12}而是")]


def strip_comments(text: str) -> str:
    return COMMENT.sub("", text)


def count_chars(text: str) -> int:
    return len(CJK.findall(strip_comments(text)))


def read_text(path: Path):
    try:
        return path.read_text(encoding="utf-8")
    except OSError:
        return None


def first_num(s):
    m = re.search(r"\d+", str(s or ""))
    return int(m.group()) if m else None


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
    for sub in ("chapters", "正文", "."):
        d = book / sub
        if not d.is_dir():
            continue
        files = []
        for f in sorted(d.glob("*.md")):
            m = re.search(r"第(\d+)章", f.name) or re.match(r"^(\d+)[-_.\s]", f.name)
            if m:
                files.append({"path": f, "rel": str(Path(sub) / f.name),
                              "num": int(m.group(1)), "name": f.name})
        if files:
            return sorted(files, key=lambda c: c["num"])
    return []


def detect_tier(book: Path, total: int, flag):
    if flag:
        return flag, "命令行指定"
    for name in ("settings.md", "设定.md", "archive.md", "档案.md"):
        settings = read_text(book / name) or ""
        m = re.search(r"篇幅档位[：:]\s*(短篇|中篇|长篇)", settings)
        if m:
            return {"短篇": "short", "中篇": "medium", "长篇": "long"}[m.group(1)], name
    tier = "short" if total <= 30000 else "medium" if total <= 100000 else "long"
    return tier, f"按累计字数推断（{total} 字）"


def ai_scan(text: str):
    body = strip_comments(text)
    hits, total = {}, 0
    for w in AI_MARKERS:
        n = body.count(w)
        if n:
            hits[w] = n
            total += n
    for rx in AI_REGEX:
        n = len(rx.findall(body))
        if n:
            hits["不是…而是…"] = hits.get("不是…而是…", 0) + n
            total += n
    starts = {}
    for p in re.split(r"\n\s*\n", body):
        p = p.strip()
        if count_chars(p) >= 10:
            k = p[:2]
            starts[k] = starts.get(k, 0) + 1
    repeated = sorted(((k, n) for k, n in starts.items() if n >= 4),
                      key=lambda x: -x[1])[:5]
    return {"total": total, "hits": hits, "repeated": repeated}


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
    total = 0
    stats = []
    for c in chapters:
        text = read_text(c["path"]) or ""
        n = count_chars(text)
        total += n
        stats.append({**c, "chars": n, "ai": ai_scan(text)})
    max_num = max((c["num"] for c in chapters), default=0)
    tier, tier_source = detect_tier(book, total, args.tier)

    # 1. 字数
    infos.append(f"档位：{TIER_NAMES[tier]}（{tier_source}）")
    infos.append(f"章节数：{len(chapters)}；累计汉字：{total}")
    if stats:
        lens = [c["chars"] for c in stats]
        avg = round(total / len(stats))
        infos.append(f"单章字数：最短 {min(lens)} / 最长 {max(lens)} / 平均 {avg}")
        for c in stats:
            if c["chars"] < avg * 0.5:
                warnings.append(f"「{c['name']}」仅 {c['chars']} 字，不足平均一半，疑似未写完或水章")
    else:
        warnings.append("未找到章节文件（chapters/ 或 正文/ 下的 NNN-*.md / 第NNN章*.md）")

    # 2. 档案齐全度
    def has_any(*rels):
        return any((book / r).exists() for r in rels)

    required = {
        "short": [("settings.md", "设定.md", "archive.md", "档案.md"),
                  ("outline.md", "大纲.md", "archive.md", "档案.md")],
        "medium": [("settings.md", "设定.md"), ("characters.md", "人物.md"),
                   ("outline.md", "大纲.md"), ("tracking/foreshadowing.md", "追踪/伏笔.md"),
                   ("tracking/progress.md", "追踪/进度.md")],
        "long": [("settings.md", "设定.md"), ("characters.md", "人物.md"),
                 ("outline.md", "大纲.md"), ("tracking/foreshadowing.md", "追踪/伏笔.md"),
                 ("tracking/timeline.md", "追踪/时间线.md"), ("tracking/progress.md", "追踪/进度.md"),
                 ("tracking/summaries.md", "追踪/章节摘要.md")],
    }[tier]
    for group in required:
        if not has_any(*group):
            errors.append(f"缺少必备档案：{group[0]}")
    if tier == "medium":
        if not has_any("tracking/timeline.md", "追踪/时间线.md"):
            warnings.append("中篇建议建立 tracking/timeline.md")
        if not has_any("tracking/summaries.md", "追踪/章节摘要.md"):
            warnings.append("中篇建议建立 tracking/summaries.md")

    # 3. 章节编号
    seen = {}
    for c in chapters:
        if c["num"] in seen:
            errors.append(f"章号重复：第{c['num']}章（{seen[c['num']]} 与 {c['name']}）")
        else:
            seen[c["num"]] = c["name"]
    if chapters:
        missing = [i for i in range(1, max_num + 1) if i not in seen]
        if missing:
            warnings.append("章号断档：" + "、".join(f"第{n}章" for n in missing) + "（有意留空可忽略）")

    # 4. 伏笔表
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
                return row[i] if 0 <= i < len(row) else ""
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
            plan = first_num(cell(i_plan))
            if plan is not None and max_num > plan:
                fb_overdue += 1
                msg = f"伏笔 {fid}「{cell(i_name)}」计划第{plan}章回收，现已写到第{max_num}章仍待回收"
                if "主线" in cell(i_imp):
                    errors.append(msg + "（主线坑必收）")
                else:
                    warnings.append(msg)
        infos.append(f"伏笔：待回收 {fb_open} 条，其中逾期 {fb_overdue} 条")
    elif tier != "short":
        warnings.append("未找到伏笔表（tracking/foreshadowing.md 或大纲中的编号表）")

    # 5. 章节摘要覆盖（长篇）
    sum_path = next((book / p for p in ("tracking/summaries.md", "追踪/章节摘要.md")
                     if (book / p).exists()), None)
    if tier == "long" and sum_path:
        sum_text = read_text(sum_path) or ""
        covered = {}
        for m in re.finditer(r"^##\s*第(\d+)章[^\n]*\n([\s\S]*?)(?=^##\s|\Z)", sum_text, re.M):
            covered[int(m.group(1))] = count_chars(m.group(2))
        for c in chapters:
            n = covered.get(c["num"])
            if n is None:
                warnings.append(f"第{c['num']}章 缺摘要")
            elif n < 50:
                warnings.append(f"第{c['num']}章 摘要过短（{n} 字），疑似占位")

    # 6. 进度同步
    prog = read_text(book / "tracking/progress.md") or read_text(book / "追踪/进度.md")
    if prog and chapters:
        m = re.search(r"当前章节[：:][^\n]*?第\s*(\d+)\s*章", prog)
        if m and int(m.group(1)) != max_num:
            warnings.append(f"进度档写「第{m.group(1)}章」，实际最新为第{max_num}章，进度未同步")

    # 7. AI 味扫描（启发式，仅提示）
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
            warnings.append(f"「{c['name']}」段首重复：{rep}（长短交错、单句成段做停顿）")

    # 输出
    if args.json:
        print(json.dumps({
            "book": str(book), "tier": tier, "totalChars": total,
            "chapters": [{"rel": c["rel"], "num": c["num"], "name": c["name"],
                          "chars": c["chars"], "ai": c["ai"]} for c in stats],
            "errors": errors, "warnings": warnings, "infos": infos,
        }, ensure_ascii=False, indent=2))
    else:
        print(f"== 小说体检：{book} ==")
        for i in infos:
            print("  " + i)
        if stats:
            print("-- 各章字数 --")
            for c in stats:
                print(f"  第{c['num']:03d}章  {c['chars']} 字  {c['name']}")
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