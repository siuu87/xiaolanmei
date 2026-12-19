#!/usr/bin/env python3
"""
补导白起相关的「内心想法 / 记忆事件 / 短信」三类到我站 /api/memories。
论坛（forumPosts / forumReplies）按用户要求不导；聊天记录/timeLine 依旧不进记忆。

复用 import-memory-backups.py 的 norm / clean / pick_category / dedupe。

用法：
    python3 scripts/import-memory-extra.py --dry-run
    python3 scripts/import-memory-extra.py --base http://39.107.61.179 --limit 3   # 试导
    python3 scripts/import-memory-extra.py --base http://39.107.61.179             # 全量
"""
import argparse, importlib.util, json, sys
from collections import Counter
from datetime import datetime, timezone, timedelta
from pathlib import Path
from urllib.request import Request, urlopen

# 复用主脚本的工具函数（文件名含连字符，用 importlib 按路径加载）
_BASE = Path(__file__).with_name("import-memory-backups.py")
_spec = importlib.util.spec_from_file_location("import_memory_backups", _BASE)
_m = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_m)
FILES, norm, clean, pick_category, dedupe = (
    _m.FILES, _m.norm, _m.clean, _m.pick_category, _m.dedupe
)

TZ8 = timezone(timedelta(hours=8))

def date_of(ts):
    try:
        return datetime.fromtimestamp(float(ts) / 1000, TZ8).strftime("%Y-%m-%d")
    except Exception:
        return ""

def collect():
    """返回 [(content, importance, source, related, category)] —— 只白起"""
    d = json.load(open(FILES["older"], encoding="utf-8"))
    chars = {c.get("id"): c.get("name", "") for c in d.get("characters", [])}
    bq = {cid for cid, name in chars.items() if "白起" in name}
    out = []

    # 1) 内心想法：白起第一人称独白
    for m in d.get("innerThoughts", []):
        if m.get("characterId") not in bq:
            continue
        c = clean(m.get("content", ""), 1500)
        if not c:
            continue
        out.append((c, 0.6, "older:innerThought",
                    "白起 内心想法 " + date_of(m.get("timestamp")), pick_category(c)))

    # 2) 记忆事件：只取结构化事件（点赞/评论等），跳过 message 类型
    #    —— message 是逐条聊天原文（白起 6330 条），属于刻意排除的聊天记录，不进记忆
    for m in d.get("memoryEvents", []):
        ids = m.get("characterIds") or []
        if not (set(ids) & bq):
            continue
        if m.get("eventType") == "message":
            continue
        ed = m.get("eventData")
        if isinstance(ed, dict):
            txt = clean(ed.get("content", ""), 1500)
            if ed.get("hasImage") and not txt:
                continue
        else:
            txt = clean(ed, 1500)
        if not txt:
            continue
        etype = str(m.get("eventType") or "事件")
        out.append((txt, float(m.get("importance", 0.6) or 0.6), "older:memoryEvent",
                    f"白起 {etype} {date_of(m.get('timestamp'))}", pick_category(txt)))

    # 3) 短信：38 条全部白起
    for m in d.get("smsMessages", []):
        if m.get("characterId") not in bq:
            continue
        c = clean(m.get("content", ""), 1500)
        if not c:
            continue
        out.append((c, 0.5, "older:sms", "白起 短信 " + date_of(m.get("timestamp")), "event"))

    # 论坛 forumPosts / forumReplies —— 用户要求去掉，明确不导
    return out

def existing_fingerprints(base):
    """拉取线上已有记忆的指纹，避免重复导入"""
    url = base.rstrip("/") + "/api/memories"
    try:
        with urlopen(url, timeout=30) as r:
            data = json.loads(r.read().decode("utf-8"))
        return {norm(x.get("content", "")) for x in data}
    except Exception as e:
        print(f"[warn] 读取线上已有记忆失败，跳过去重比对: {e}", file=sys.stderr)
        return set()

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--base", default="http://39.107.61.179")
    ap.add_argument("--min-imp", type=float, default=0.5)
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()

    rows = collect()
    final = dedupe(rows, args.min_imp)

    # 跟线上已有记忆去重
    have = existing_fingerprints(args.base)
    fresh = [r for r in final if norm(r[0]) not in have]
    print(f"抽取白起三类: {len(rows)} 条")
    print(f"内部去重+importance>={args.min_imp}: {len(final)} 条")
    print(f"线上已有 {len(have)} 条，排除重复后待导: {len(fresh)} 条")
    print("来源分布:", dict(Counter(r[2] for r in fresh)))
    print("分类分布:", dict(Counter(r[4] for r in fresh)))

    print("\n前 6 条样本:")
    for c, imp, src, rel, cat in fresh[:6]:
        print(f"  [{cat}|{imp}|{src}|{rel}] {c[:110]}")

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

    print(f"\n补导完成：成功 {ok} 失败 {fail}")

if __name__ == "__main__":
    main()
