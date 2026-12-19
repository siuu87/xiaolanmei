#!/usr/bin/env python3
"""
把三份历史备份里的「记忆类」数据导入小蓝莓 /api/memories。

用法：
    python3 scripts/import-memory-backups.py --dry-run   # 只统计+样本，不写入
    python3 scripts/import-memory-backups.py --base http://39.107.61.179   # 实际导入

规则：
  - 按正文去重（去空白/标点后取指纹），保留 importance 最高的一条
  - 只导 importance >= 0.5
  - 分类映射到后端允许的 fact / event / relation
  - 聊天记录（8.5万条消息）不进记忆，单独留档为 jsonl
"""
import argparse, json, re, sys, unicodedata
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError

DESKTOP = Path("C:/Users/25815/Desktop")
FILES = {
    "ombre": DESKTOP / "memory_backup_2026-11-23_23-28-52.json",
    "operit": DESKTOP / "chat_backup_2026-11-23_23-29-45.json",
    "older": DESKTOP / "轻量级备份_2026-10-12.json",
}

def norm(s: str) -> str:
    """正文指纹：NFKC + 去所有非文字数字 + 小写"""
    s = unicodedata.normalize("NFKC", s or "")
    return "".join(ch for ch in s.lower() if ch.isalnum())

def pick_category(*texts) -> str:
    t = " ".join(x for x in texts if x)
    if re.search(r"关系|唯一|喜欢|爱|恋|陪伴|承诺|伴侣|在一起", t):
        return "relation"
    if re.search(r"事件|发生|那天|某天|搬家|医院|旅行|考试|第一次|日期|之后", t):
        return "event"
    return "fact"

def clean(text: str, limit: int = 1500) -> str:
    text = re.sub(r"\s+", " ", (text or "")).strip()
    return text[:limit]

def collect(only_baiqi=True):
    """返回 [(content, importance, source, related, category)]"""
    out = []

    # 1) Ombre Brain 记忆库 —— 只留提到「白起」的
    d = json.load(open(FILES["ombre"], encoding="utf-8"))
    for m in d.get("memories", []):
        title = clean(m.get("title", ""), 200)
        body = clean(m.get("content", ""), 1500)
        if not body:
            continue
        tags = m.get("tagNames") or []
        hay = title + body + " ".join(str(t) for t in tags) + str(m.get("folderPath") or "")
        if only_baiqi and "白起" not in hay:
            continue
        content = (title + "｜" + body) if title and title not in body else body
        related = clean(" / ".join([str(m.get("folderPath") or "")] + [str(t) for t in tags[:3]]), 120)
        out.append((content, float(m.get("importance", 0.5) or 0.5), "ombre", related,
                    pick_category(title, body)))

    # 2) 旧 App 全量备份 —— 只取「白起」的记忆类字段
    d = json.load(open(FILES["older"], encoding="utf-8"))
    char_names = {c.get("id"): c.get("name", "") for c in d.get("characters", [])}
    baiqi_ids = {cid for cid, name in char_names.items() if "白起" in name}
    for key in ("coreMemories", "episodicMemories"):
        for m in d.get(key, []):
            if only_baiqi and m.get("characterId") not in baiqi_ids:
                continue
            fact = clean(m.get("fact", ""), 1500)
            if not fact:
                continue
            who = char_names.get(m.get("characterId", ""), "")
            out.append((fact, float(m.get("importance", 0.6) or 0.6), "older:" + key, who,
                        pick_category(fact)))
    for m in d.get("memorySummaries", []):
        if only_baiqi and m.get("characterId") not in baiqi_ids:
            continue
        s = clean(m.get("summary", ""), 1500)
        if s:
            out.append((s, float(m.get("importance", 0.7) or 0.7), "older:summary",
                        m.get("date", ""), "event"))
    for m in d.get("characterDiaries", []):
        if only_baiqi and m.get("characterId") not in baiqi_ids:
            continue
        c = clean(m.get("content", ""), 1500)
        if c:
            out.append((f"日记 {m.get('date','')}：{c}", 0.5, "older:diary",
                        char_names.get(m.get("characterId", ""), ""), "event"))
    # worldbook 体量大且是设定/提示词，不当记忆导入；只统计
    # innerThoughts / memoryEvents 同理，属于流水，不塞上下文

    # 3) Operit 聊天记录 —— 正文太长且是逐条对话，不做记忆；留档另处理
    return out

def dedupe(rows, min_imp=0.5):
    seen = {}
    for content, imp, src, rel, cat in rows:
        if imp < min_imp:
            continue
        key = norm(content)
        if len(key) < 6:
            continue
        if key not in seen or imp > seen[key][1]:
            seen[key] = (content, imp, src, rel, cat)
    return sorted(seen.values(), key=lambda x: -x[1])

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--base", default="http://39.107.61.179")
    ap.add_argument("--min-imp", type=float, default=0.5)
    ap.add_argument("--limit", type=int, default=0, help="只导前 N 条（测试用）")
    args = ap.parse_args()

    rows = collect()
    final = dedupe(rows, args.min_imp)
    if args.limit:
        final = final[:args.limit]

    from collections import Counter
    print(f"抽取原始条目: {len(rows)}")
    print(f"去重+importance>={args.min_imp} 后: {len(final)}")
    print("来源分布:", dict(Counter(r[2] for r in final)))
    print("分类分布:", dict(Counter(r[4] for r in final)))
    print("\n前 5 条样本:")
    for c, imp, src, rel, cat in final[:5]:
        print(f"  [{cat}|{imp}|{src}|{rel}] {c[:100]}")

    if args.dry_run:
        print("\n[dry-run] 未写入")
        return

    ok = fail = 0
    url = args.base.rstrip("/") + "/api/memories"
    for i, (content, imp, src, rel, cat) in enumerate(final, 1):
        payload = {"content": content, "importance": round(imp, 2), "source": src,
                   "relatedEntity": rel or None, "category": cat, "active": True}
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        req = Request(url, data=data, method="POST",
                      headers={"Content-Type": "application/json; charset=utf-8"})
        try:
            with urlopen(req, timeout=30) as r:
                if r.status == 201:
                    ok += 1
                else:
                    fail += 1
        except (HTTPError, URLError) as e:
            fail += 1
            if fail <= 3:
                print(f"  [err {i}] {e}", file=sys.stderr)
        if i % 100 == 0:
            print(f"  进度 {i}/{len(final)}  成功 {ok} 失败 {fail}")

    print(f"\n导入完成：成功 {ok} 失败 {fail}")

if __name__ == "__main__":
    main()
