#!/usr/bin/env python3
"""
从 Operit 备份的 system「对话摘要」里提炼白起记忆，导入小蓝莓 /api/memories。

来源：chat_backup_2026-11-23_23-29-45.json 的 388 条 system 消息。
只取结构化字段（核心任务状态 / 互动情节与设定 / 关键信息与上下文 / 对话历程与概要），
在「对话回顾」处截断（那段是逐条聊天原文，不进记忆）。
按项目符号（- / 数字. / 中文段落）拆成一条条，保留成人向原文，不加过滤。
跟线上已有记忆做指纹去重，避免重复导入。

用法：
    python3 scripts/import-memory-operit.py --dry-run
    python3 scripts/import-memory-operit.py --base http://39.107.61.179 --limit 3
    python3 scripts/import-memory-operit.py --base http://39.107.61.179
"""
import argparse, importlib.util, json, re, sys
from collections import Counter
from pathlib import Path
from urllib.request import Request, urlopen

_BASE = Path(__file__).with_name("import-memory-backups.py")
_spec = importlib.util.spec_from_file_location("import_memory_backups", _BASE)
_m = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_m)
FILES, norm, clean, pick_category, dedupe = (
    _m.FILES, _m.norm, _m.clean, _m.pick_category, _m.dedupe
)

FIELDS = ["核心任务状态", "互动情节与设定", "关键信息与上下文", "对话历程与概要"]
FIELD_SOURCE = {
    "核心任务状态": "operit:task",
    "互动情节与设定": "operit:interaction",
    "关键信息与上下文": "operit:context",
    "对话历程与概要": "operit:history",
}
CUT_MARKS = ["对话回顾：", "对话回顾:", "==========对话回顾", "对话回顾 "]


def sections(text):
    parts = re.split(r"【([^】]{2,14})】", text)
    return {parts[i]: parts[i + 1].strip() for i in range(1, len(parts), 2)}


def split_items(text):
    """把一段摘要拆成一条条：优先项目符号，其次中文句号"""
    # 去掉"对话回顾"及之后
    for mark in CUT_MARKS:
        idx = text.find(mark)
        if idx > 0:
            text = text[:idx]
        elif idx == 0:
            return []
    text = re.sub(r"\s*={5,}\s*", " ", text).strip()
    if not text:
        return []

    # 项目符号切分：- **标题**：内容 / 1. 内容 / 1）内容
    items = re.split(r"(?:(?<=^)|(?<=\s))[-•]\s+(?=\*\*|\S)|(?:(?<=^)|(?<=\s))\d+[.、）]\s+(?=\S)", text)
    items = [clean(x, 1200) for x in items if x and len(clean(x, 1200)) >= 12]

    # 若项目符号没切开（整段就是一条长文），按中文句号切
    if len(items) <= 1 and len(text) > 180:
        chunks = re.split(r"(?<=[。！？])", text)
        buf, cur = [], ""
        for ch in chunks:
            if len(cur) + len(ch) > 500 and cur:
                buf.append(cur.strip())
                cur = ch
            else:
                cur += ch
        if cur.strip():
            buf.append(cur.strip())
        items = [clean(x, 1200) for x in buf if len(clean(x, 1200)) >= 12]
    return items


def collect():
    d = json.load(open(FILES["operit"], encoding="utf-8"))
    out = []
    seen_sum = set()
    for ch in d.get("chats", []):
        if ch.get("characterCardName") != "白起":
            continue
        for m in ch.get("messages", []):
            bm = m.get("baseMessage", {})
            if not (bm.get("sender") in ("system", "summary") or bm.get("roleName") == "system"):
                continue
            text = bm.get("content", "")
            # 摘要去重（同一摘要在多轮重复出现）
            key = re.sub(r"\s+", "", text)[:500]
            if key in seen_sum:
                continue
            seen_sum.add(key)

            sec = sections(text)
            for field in FIELDS:
                body = sec.get(field, "")
                if len(body) < 30:
                    continue
                items = split_items(body)
                # 任务状态 / 互动设定：开头概述段落几乎每条摘要都重复（"当前处于…任务状态为"），
                # 信息价值低。只保留带 **加粗小标题** 的具体条目。
                if field in ("核心任务状态", "互动情节与设定"):
                    items = [x for x in items if re.search(r"\*\*[^*]{2,30}\*\*", x)
                             or re.match(r"^(已完成的动作|下一步|最近一次|现实设定为)", x)]
                for item in items:
                    out.append((item, 0.7, FIELD_SOURCE[field], f"Operit 白起 · {field}",
                                pick_category(item)))
    return out, len(seen_sum)


def existing_fingerprints(base):
    try:
        with urlopen(base.rstrip("/") + "/api/memories", timeout=30) as r:
            data = json.loads(r.read().decode("utf-8"))
        return {norm(x.get("content", "")) for x in data}
    except Exception as e:
        print(f"[warn] 读取线上记忆失败: {e}", file=sys.stderr)
        return set()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--base", default="http://39.107.61.179")
    ap.add_argument("--min-imp", type=float, default=0.5)
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()

    rows, nsum = collect()
    final = dedupe(rows, args.min_imp)
    have = existing_fingerprints(args.base)
    fresh = [r for r in final if norm(r[0]) not in have]

    print(f"摘要去重后: {nsum} 条")
    print(f"抽取条目: {len(rows)}")
    print(f"内部去重+importance>={args.min_imp}: {len(final)}")
    print(f"线上已有 {len(have)} 条，排除重复后待导: {len(fresh)}")
    print("来源分布:", dict(Counter(r[2] for r in fresh)))
    print("分类分布:", dict(Counter(r[4] for r in fresh)))

    print("\n前 6 条样本:")
    for c, imp, src, rel, cat in fresh[:6]:
        print(f"  [{cat}|{imp}|{src}] {c[:140]}")

    if args.dry_run:
        print("\n[dry-run] 未写入")
        return

    if args.limit:
        fresh = fresh[:args.limit]
        print(f"\n[limit] 只导前 {len(fresh)} 条")

    ok = fail = 0
    url = args.base.rstrip("/") + "/api/memories"
    for i, (content, imp, src, rel, cat) in enumerate(fresh, 1):
        payload = {"content": content, "importance": round(imp, 2), "source": src,
                   "relatedEntity": rel or None, "category": cat, "active": True}
        req = Request(url, data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                      method="POST", headers={"Content-Type": "application/json; charset=utf-8"})
        try:
            with urlopen(req, timeout=30) as r:
                if r.status == 201:
                    ok += 1
                else:
                    fail += 1
        except Exception as e:
            fail += 1
            if fail <= 3:
                print(f"  [err {i}] {e}", file=sys.stderr)
        if i % 100 == 0:
            print(f"  进度 {i}/{len(fresh)}  成功 {ok} 失败 {fail}")
    print(f"\n导入完成：成功 {ok} 失败 {fail}")


if __name__ == "__main__":
    main()
