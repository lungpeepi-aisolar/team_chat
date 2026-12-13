# -*- coding: utf-8 -*-
"""
เลขาที่ประชุม (Meeting Secretary) — TeamChat
------------------------------------------------
เครื่องมือบนเครื่องเลขา: ดึงบทถอดการประชุมจาก TeamChat → สรุปเป็นบันทึกการประชุมภาษาไทย
→ สร้างไฟล์ Word (.docx) และ PDF → อัปกลับเข้า Team Chat

รันด้วยคำสั่ง `py` บน Windows เท่านั้น (ดูตัวอย่าง: py meeting_secretary.py --help)

โหมด demo (ออฟไลน์ ไม่ต้องเน็ต):
  py meeting_secretary.py demo --transcript samples\\sample-transcript.json --title "ประชุมทีม" --out-dir out

โหมด online:
  py meeting_secretary.py online --url https://xxx.supabase.co --anon-key <ANON_KEY> ^
      --channel <CHANNEL_ID> --folder <MEETING_FOLDER_ID> --title "ประชุมทีม"

หมายเหตุความปลอดภัย: โปรแกรมนี้ไม่เก็บรหัสผ่าน/คีย์ใด ๆ ลงไฟล์
อีเมล/รหัสผ่านอ่านจาก env TC_EMAIL / TC_PASSWORD หรือถามบนหน้าจอ
"""

from __future__ import annotations

import argparse
import getpass
import json
import os
import re
import sys
import traceback
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple
from xml.sax.saxutils import escape as xml_escape

# ----------------------------------------------------------------------------
# ค่าคงที่
# ----------------------------------------------------------------------------
APP_NAME = "เลขาที่ประชุม"
VERSION = "1.0.0"
SCRIPT_DIR = Path(__file__).resolve().parent
DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434"
DEFAULT_MODEL = "scb10x/typhoon2.5-qwen3-4b:latest"
OLLAMA_TIMEOUT = 300  # วินาที (โมเดล 4B บนเครื่องทั่วไปอาจใช้เวลาสรุปไม่นาน)
HTTP_TIMEOUT = 180
DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
PDF_MIME = "application/pdf"
FONT_DIR = Path(r"C:\Windows\Fonts")
PDF_FONT = FONT_DIR / "tahoma.ttf"
PDF_FONT_BOLD = FONT_DIR / "tahomabd.ttf"
INVALID_FILENAME_CHARS = re.compile(r'[\\/:*?"<>|\r\n\t]+')


def _setup_console() -> None:
    """พยายามตั้ง console เป็น UTF-8 เพื่อให้ภาษาไทยแสดงผลได้ทุกเครื่อง"""
    for stream_name in ("stdout", "stderr"):
        stream = getattr(sys, stream_name, None)
        if stream is None:
            continue
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


def info(msg: str) -> None:
    print(msg, flush=True)


def warn(msg: str) -> None:
    print("⚠ " + msg, file=sys.stderr, flush=True)


def error(msg: str) -> None:
    print("✖ " + msg, file=sys.stderr, flush=True)


def die(msg: str, code: int = 1) -> "NoReturn":  # type: ignore[name-defined]
    error(msg)
    raise SystemExit(code)


def fmt_bytes(n: int) -> str:
    if n < 1024:
        return f"{n} ไบต์"
    if n < 1024 * 1024:
        return f"{n / 1024:.1f} KB"
    return f"{n / (1024 * 1024):.2f} MB"


def sanitize_filename(title: str) -> str:
    name = INVALID_FILENAME_CHARS.sub("-", (title or "").strip())
    name = re.sub(r"\s+", " ", name).strip(" .-")
    if not name:
        name = "ไม่ระบุชื่อ"
    return name[:80]


# ----------------------------------------------------------------------------
# เวลา / วันที่
# ----------------------------------------------------------------------------
def parse_dt(value: Any) -> Optional[datetime]:
    if value is None:
        return None
    s = str(value).strip()
    if not s:
        return None
    t = s.replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(t)
    except ValueError:
        m = re.match(r"^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})", t)
        if not m:
            return None
        try:
            dt = datetime(int(m.group(1)), int(m.group(2)), int(m.group(3)),
                          int(m.group(4)), int(m.group(5)))
        except ValueError:
            return None
    if dt.tzinfo is not None:
        try:
            dt = dt.astimezone()
        except Exception:
            dt = dt.replace(tzinfo=None)
    return dt


def thai_datetime(dt: datetime) -> str:
    return f"{dt.day:02d}/{dt.month:02d}/{dt.year + 543} {dt.hour:02d}:{dt.minute:02d}"


def short_time(value: Any) -> str:
    dt = parse_dt(value)
    if dt is not None:
        return f"{dt.hour:02d}:{dt.minute:02d}"
    s = str(value or "").strip()
    return s if s else "—"


def meeting_window(lines: List[Dict[str, Any]]) -> str:
    """ช่วงเวลาประชุมจากบรรทัดแรกและบรรทัดล่าสุด"""
    stamps = [parse_dt(ln.get("at")) for ln in lines]
    stamps = [x for x in stamps if x is not None]
    if stamps:
        first, last = stamps[0], stamps[-1]
        if first.date() == last.date():
            return f"{thai_datetime(first)} – {last.hour:02d}:{last.minute:02d} น."
        return f"{thai_datetime(first)} – {thai_datetime(last)}"
    raw_first = str(lines[0].get("at") or "").strip() if lines else ""
    raw_last = str(lines[-1].get("at") or "").strip() if lines else ""
    if raw_first or raw_last:
        return f"{raw_first or 'ไม่ระบุ'} – {raw_last or 'ไม่ระบุ'}"
    return "ไม่ระบุ"


# ----------------------------------------------------------------------------
# อ่าน/แปลงบทถอด
# ----------------------------------------------------------------------------
def _coerce_line(raw: Any, index: int) -> Optional[Dict[str, Any]]:
    if isinstance(raw, str):
        text = raw.strip()
        if not text:
            return None
        return {"author": "ไม่ระบุตัวผู้พูด", "text": text, "kind": "typed", "at": ""}
    if not isinstance(raw, dict):
        return None
    author = str(raw.get("author") or raw.get("name") or raw.get("speaker") or
                 raw.get("user_name") or "ไม่ระบุตัวผู้พูด").strip()
    text = str(raw.get("text") or raw.get("body") or raw.get("message") or "").strip()
    if not text:
        return None
    kind = str(raw.get("kind") or "typed").strip() or "typed"
    at = raw.get("at") or raw.get("time") or raw.get("created_at") or raw.get("ts") or ""
    return {"author": author or "ไม่ระบุตัวผู้พูด", "text": text, "kind": kind, "at": str(at)}


def _extract_lines(payload: Any, depth: int = 0) -> Optional[List[Any]]:
    """ทนทานต่อ wrapper เช่น {data:{...}}, {result:{...}}, {transcript:{...}}"""
    if depth > 4:
        return None
    if isinstance(payload, list):
        return payload
    if isinstance(payload, dict):
        for key in ("lines", "transcript", "rows", "items"):
            value = payload.get(key)
            if isinstance(value, list):
                return value
        for key in ("data", "result", "payload", "meeting"):
            if key in payload:
                found = _extract_lines(payload[key], depth + 1)
                if found is not None:
                    return found
    return None


def normalize_lines(payload: Any) -> List[Dict[str, Any]]:
    raw_lines = _extract_lines(payload)
    if raw_lines is None:
        raise ValueError("รูปแบบบทถอดไม่ถูกต้อง: ไม่พบรายการ lines")
    out: List[Dict[str, Any]] = []
    for i, raw in enumerate(raw_lines):
        ln = _coerce_line(raw, i)
        if ln is not None:
            out.append(ln)
    return out


MD_LINE_RE = re.compile(r"^\s*\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\s+([^:：]{1,60}?)\s*[:：]\s*(.*\S)\s*$")


def parse_transcript_file(path: Path) -> Tuple[List[Dict[str, Any]], str]:
    """คืน (lines, ชื่อเรื่องที่พบถ้ามี)"""
    if not path.exists():
        die(f"ไม่พบไฟล์บทถอด: {path}")
    if path.stat().st_size == 0:
        die(f"ไฟล์บทถอดว่างเปล่า: {path}")
    suffix = path.suffix.lower()
    if suffix == ".json":
        try:
            payload = json.loads(path.read_text(encoding="utf-8-sig"))
        except UnicodeDecodeError:
            payload = json.loads(path.read_text(encoding="utf-8", errors="replace"))
        except json.JSONDecodeError as exc:
            die(f"อ่าน JSON ไม่ได้: {path} — {exc}")
        title = ""
        if isinstance(payload, dict):
            title = str(payload.get("title") or "").strip()
        try:
            lines = normalize_lines(payload)
        except ValueError as exc:
            die(str(exc))
        return lines, title

    # .md / .txt — บรรทัด "HH:MM ผู้พูด: ข้อความ"
    text = path.read_text(encoding="utf-8-sig", errors="replace")
    lines: List[Dict[str, Any]] = []
    for raw_line in text.splitlines():
        s = raw_line.strip()
        if not s or s.startswith("#"):
            continue
        m = MD_LINE_RE.match(s)
        if m:
            lines.append({"author": m.group(2).strip(), "text": m.group(3).strip(),
                          "kind": "typed", "at": m.group(1)})
        else:
            lines.append({"author": "ไม่ระบุตัวผู้พูด", "text": s, "kind": "typed", "at": ""})
    return lines, ""


def participants_of(lines: List[Dict[str, Any]]) -> List[str]:
    seen = set()
    out: List[str] = []
    for ln in lines:
        name = str(ln.get("author") or "").strip()
        if not name or name in ("ไม่ระบุตัวผู้พูด", "ไม่ระบุ", "ระบบ", "system"):
            continue
        if name not in seen:
            seen.add(name)
            out.append(name)
    return out


def secretary_of(lines: List[Dict[str, Any]]) -> str:
    """หา 'เลขาที่ประชุม' จากบรรทัดที่มีคำว่า เลขา/ผู้บันทึก (ถ้ามี)"""
    for ln in lines:
        text = str(ln.get("text") or "")
        if "เลขาที่ประชุม" in text or "ผู้บันทึก" in text:
            name = str(ln.get("author") or "").strip()
            if name:
                return name
    return ""


# ----------------------------------------------------------------------------
# สรุปเนื้อหา: Ollama local + fallback เทมเพลต
# ----------------------------------------------------------------------------
SYSTEM_PROMPT = (
    "คุณเป็นเลขาที่ประชุมมืออาชีพ ทำงานภาษาไทยเท่านั้น\n"
    "กติกาเคร่งครัด:\n"
    "1) สรุปจากบทถอดที่ให้มาเท่านั้น ห้ามแต่งชื่อคน ตัวเลข วันที่ หรือข้อเท็จจริงที่ไม่มีในบทถอด\n"
    "2) ถ้าข้อมูลใดไม่มีในบทถอด ให้ใช้สตริงว่างหรือ 'ไม่ระบุ'\n"
    "3) ตอบเป็น JSON อย่างเดียว ไม่ต้องมีคำอธิบายหรือเครื่องหมาย ```\n"
    "รูปแบบ JSON: "
    '{"title":str,"summary":str,"agenda":[str],"resolutions":[str],'
    '"actions":[{"who":str,"what":str,"due":str}],"notes":[str]}'
)


def _requests_module():
    try:
        import requests  # type: ignore
        return requests
    except Exception as exc:  # pragma: no cover
        die("ต้องติดตั้งไลบรารี requests ก่อน (py -m pip install requests) — "
            f"รายละเอียด: {exc}")


def ollama_model_available(model: str) -> Tuple[bool, str]:
    """ตรวจ GET /api/tags ว่ามีโมเดลที่ต้องการหรือไม่"""
    requests = _requests_module()
    base = os.environ.get("TC_OLLAMA_URL", DEFAULT_OLLAMA_URL).rstrip("/")
    try:
        resp = requests.get(base + "/api/tags", timeout=3)
        resp.raise_for_status()
        data = resp.json()
    except Exception as exc:
        return False, f"เชื่อมต่อ Ollama ไม่ได้ ({base}) — {exc}"
    names = [str(m.get("name") or m.get("model") or "") for m in (data.get("models") or [])]
    if not names:
        return False, "Ollama ตอบแต่ยังไม่มีโมเดลติดตั้ง"
    if model in names:
        return True, ""
    base_name = model.split(":")[0]
    for n in names:
        if n == model or n.split(":")[0] == base_name:
            return True, ""
    return False, f"ไม่พบโมเดล '{model}' ใน Ollama (มี: {', '.join(names[:6])}{' ...' if len(names) > 6 else ''})"


def _extract_json_object(text: str) -> Optional[Dict[str, Any]]:
    s = (text or "").strip()
    s = re.sub(r"^```[a-zA-Z]*\s*", "", s)
    s = re.sub(r"\s*```$", "", s).strip()
    start = s.find("{")
    if start < 0:
        return None
    depth = 0
    in_str = False
    escaped = False
    for i in range(start, len(s)):
        ch = s[i]
        if in_str:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                candidate = s[start:i + 1]
                try:
                    obj = json.loads(candidate)
                except json.JSONDecodeError:
                    return None
                return obj if isinstance(obj, dict) else None
    return None


def _str_list(value: Any, limit: int = 30) -> List[str]:
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, list):
        return []
    out: List[str] = []
    for item in value:
        if isinstance(item, str) and item.strip():
            out.append(item.strip())
        elif isinstance(item, dict):
            text = item.get("text") or item.get("what") or ""
            if str(text).strip():
                out.append(str(text).strip())
        if len(out) >= limit:
            break
    return out


def normalize_summary(obj: Dict[str, Any], fallback_title: str) -> Optional[Dict[str, Any]]:
    """ตรวจ/ทำความสะอาด JSON ที่โมเดลตอบ — คืน None ถ้าใช้ไม่ได้จริง ๆ"""
    if not isinstance(obj, dict):
        return None
    summary = str(obj.get("summary") or "").strip()
    agenda = _str_list(obj.get("agenda"))
    resolutions = _str_list(obj.get("resolutions"))
    notes = _str_list(obj.get("notes"))
    actions: List[Dict[str, str]] = []
    raw_actions = obj.get("actions")
    if isinstance(raw_actions, list):
        for item in raw_actions[:30]:
            if isinstance(item, dict):
                who = str(item.get("who") or "").strip()
                what = str(item.get("what") or item.get("task") or "").strip()
                due = str(item.get("due") or item.get("when") or "").strip()
                if what:
                    actions.append({"who": who or "ไม่ระบุ", "what": what,
                                    "due": due or "ไม่ระบุ"})
            elif isinstance(item, str) and item.strip():
                actions.append({"who": "ไม่ระบุ", "what": item.strip(), "due": "ไม่ระบุ"})
    if not (summary or agenda or resolutions or actions or notes):
        return None
    return {
        "title": str(obj.get("title") or fallback_title).strip() or fallback_title,
        "summary": summary,
        "agenda": agenda,
        "resolutions": resolutions,
        "actions": actions,
        "notes": notes,
    }


SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?])\s+|\n+")
KEY_AGENDA = ("วาระ", "เรื่อง", "พิจารณา", "รายงาน", "นำเสนอ", "หารือ", "แผน", "โครงการ", "งบประมาณ")
KEY_RESOLUTION = ("มติ", "ที่ประชุม", "เห็นชอบ", "อนุมัติ", "ตกลง", "สรุปว่า", "มีมติ", "ไม่เห็นชอบ")
KEY_ACTION = ("มอบหมาย", "รับผิดชอบ", "ดำเนินการ", "ต้อง", "ให้", "จะ", "ติดตาม", "ประสาน", "จัดทำ")
KEY_NOTE = ("?", "？", "ยัง", "ค้าง", "รอ", "ติดตาม", "ข้อสังเกต", "ต้องตรวจ", "ข้อกังวล", "ไม่แน่ใจ")
DUE_RE = re.compile(r"(ภายใน[^,;\n]{1,40}|ก่อน[^,;\n]{1,40}|วันที่[^,;\n]{1,40}|สัปดาห์หน้า|เดือนหน้า)")


def _sentences(lines: List[Dict[str, Any]]) -> List[Tuple[Dict[str, Any], str]]:
    out: List[Tuple[Dict[str, Any], str]] = []
    for ln in lines:
        for sentence in SENTENCE_SPLIT_RE.split(str(ln.get("text") or "")):
            s = sentence.strip(" \t-•")
            if len(s) < 8:
                continue
            out.append((ln, s))
    return out


def template_summary(lines: List[Dict[str, Any]], title: str) -> Dict[str, Any]:
    """สรุปแบบไม่ใช้ AI: ดึงประโยคสำคัญจากต้นฉบับตรง ๆ"""
    names = participants_of(lines)
    sents = _sentences(lines)
    used: set = set()

    def pick(keys: Tuple[str, ...], limit: int) -> List[Tuple[Dict[str, Any], str]]:
        chosen: List[Tuple[Dict[str, Any], str]] = []
        for item in sents:
            if len(chosen) >= limit:
                break
            ln, s = item
            key = (str(ln.get("at")), s)
            if key in used:
                continue
            if any(k in s for k in keys):
                used.add(key)
                chosen.append(item)
        return chosen

    agenda_items = pick(KEY_AGENDA, 8)
    if not agenda_items:
        agenda_items = [(ln, s) for ln, s in sents[:5]]
        used.update((str(ln.get("at")), s) for ln, s in agenda_items)
    resolution_items = pick(KEY_RESOLUTION, 6)
    action_items = pick(KEY_ACTION, 8)
    note_items = pick(KEY_NOTE, 6)

    agenda = [f"{short_time(ln.get('at'))} {ln.get('author')}: {s}" for ln, s in agenda_items]
    resolutions = [f"{short_time(ln.get('at'))} {ln.get('author')}: {s}" for ln, s in resolution_items]
    notes = [f"{short_time(ln.get('at'))} {ln.get('author')}: {s}" for ln, s in note_items]
    actions: List[Dict[str, str]] = []
    for ln, s in action_items:
        m = DUE_RE.search(s)
        actions.append({
            "who": str(ln.get("author") or "ไม่ระบุ"),
            "what": s,
            "due": m.group(1).strip() if m else "ไม่ระบุ",
        })

    if not agenda and lines:
        agenda = [f"เนื้อหาตามบทถอด {len(lines)} บรรทัด (ไม่พบประโยคสำคัญที่ชัดเจน)"]
    if not resolutions:
        resolutions = ["ไม่พบมติที่ชัดเจนในบทถอด"]
    if not actions:
        actions = [{"who": "ไม่ระบุ", "what": "ไม่พบงานที่มอบหมายชัดเจนในบทถอด", "due": "ไม่ระบุ"}]
    if not notes:
        notes = ["ไม่มีประเด็นค้างที่ระบุในบทถอด"]

    summary = (
        f"การประชุมเรื่อง “{title}” มีผู้เข้าร่วม {len(names)} คน "
        f"และมีบทถอดความยาว {len(lines)} บรรทัด "
        f"ช่วงเวลา {meeting_window(lines)} "
    )
    if sents:
        highlights = " / ".join(s for _, s in sents[:3])
        summary += f"เนื้อหาหลักที่ปรากฏในบทถอด ได้แก่ {highlights}"
    summary = summary.rstrip() + " (สรุปแบบเทมเพลตจากบทถอดต้นฉบับ ไม่ได้ใช้ AI)"

    return {"title": title, "summary": summary, "agenda": agenda,
            "resolutions": resolutions, "actions": actions, "notes": notes}


def summarize_with_ollama(lines: List[Dict[str, Any]], title: str, model: str) -> Dict[str, Any]:
    requests = _requests_module()
    base = os.environ.get("TC_OLLAMA_URL", DEFAULT_OLLAMA_URL).rstrip("/")
    transcript_text = "\n".join(
        f"[{short_time(ln.get('at'))}] {ln.get('author')}: {ln.get('text')}" for ln in lines
    )
    if len(transcript_text) > 30000:
        transcript_text = transcript_text[:30000] + "\n... (ตัดทอนเนื่องจากยาวเกินไป)"
    user_prompt = (
        f"ชื่อการประชุม: {title}\n"
        f"ผู้เข้าร่วมที่พบในบทถอด: {', '.join(participants_of(lines)) or 'ไม่ระบุ'}\n"
        f"ช่วงเวลา: {meeting_window(lines)}\n\n"
        "บทถอดการประชุม:\n" + transcript_text + "\n\n"
        "จงสรุปเป็นบันทึกการประชุมภาษาไทยตามรูปแบบ JSON ที่กำหนด "
        "โดย agenda = วาระการพิจารณา, resolutions = มติที่ประชุม, "
        "actions = งานที่มอบหมาย (who/what/due), notes = ข้อสังเกต/ประเด็นค้าง "
        "และ summary = สรุปภาพรวม 2-4 ประโยค"
    )
    payload = {
        "model": model,
        "stream": False,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": user_prompt},
        ],
        "options": {"temperature": 0.2, "num_ctx": 8192},
    }
    info(f"→ กำลังสรุปด้วย Ollama โมเดล {model} ...")
    resp = requests.post(base + "/api/chat", json=payload, timeout=OLLAMA_TIMEOUT)
    if resp.status_code >= 400:
        raise RuntimeError(f"Ollama ตอบ HTTP {resp.status_code}: {resp.text[:500]}")
    try:
        data = resp.json()
    except Exception as exc:
        raise RuntimeError(f"Ollama ตอบไม่ใช่ JSON: {exc} — {resp.text[:300]}")
    content = ""
    if isinstance(data, dict):
        msg = data.get("message")
        if isinstance(msg, dict):
            content = str(msg.get("content") or "")
        if not content:
            content = str(data.get("response") or "")
    if not content.strip():
        raise RuntimeError("Ollama ตอบข้อความว่าง")

    parsed = _extract_json_object(content)
    normalized = normalize_summary(parsed, title) if parsed else None
    if normalized is not None:
        info("→ สรุปด้วย AI สำเร็จ (พบ JSON ที่ใช้ได้)")
        return normalized
    warn("โมเดลตอบแต่ไม่ใช่ JSON ที่ใช้ได้ — ใช้เทมเพลตสำรองและเก็บข้อความดิบไว้ในช่องสรุป")
    fallback = template_summary(lines, title)
    raw = content.strip()
    fallback["summary"] = (
        fallback["summary"] + "\n\n[ข้อความดิบจากโมเดล — อ่านเป็น JSON ไม่ได้]\n" + raw[:4000]
    )
    fallback["_raw_model_text"] = raw
    return fallback


def build_summary(lines: List[Dict[str, Any]], title: str, model: str,
                  use_ai: bool = True) -> Dict[str, Any]:
    if not use_ai:
        info("→ ใช้โหมดเทมเพลต (ปิด AI ตามคำสั่ง --no-ai)")
        return template_summary(lines, title)
    available, reason = ollama_model_available(model)
    if not available:
        warn(f"Ollama ใช้ไม่ได้: {reason}")
        warn("กำลังใช้โหมดสำรอง (เทมเพลตจากบทถอด) — ผลสรุปจะหยาบกว่า AI")
        return template_summary(lines, title)
    try:
        return summarize_with_ollama(lines, title, model)
    except Exception as exc:
        warn(f"สรุปด้วย Ollama ไม่สำเร็จ: {exc}")
        warn("กำลังใช้โหมดสำรอง (เทมเพลตจากบทถอด)")
        return template_summary(lines, title)


# ----------------------------------------------------------------------------
# สร้าง Word (.docx)
# ----------------------------------------------------------------------------
def _set_docx_run_font(run, size: float = 11, bold: bool = False, color: Optional[str] = None):
    from docx.shared import Pt
    from docx.oxml.ns import qn
    run.font.name = "Sarabun"
    run.font.size = Pt(size)
    run.font.bold = bold
    if color:
        from docx.shared import RGBColor
        run.font.color.rgb = RGBColor.from_string(color)
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = rpr.makeelement(qn("w:rFonts"), {})
        rpr.append(rfonts)
    for attr in ("w:ascii", "w:hAnsi", "w:eastAsia", "w:cs"):
        rfonts.set(qn(attr), "Sarabun")


def _docx_setup(document) -> None:
    from docx.shared import Pt, Cm
    from docx.oxml.ns import qn
    from docx.enum.text import WD_ALIGN_PARAGRAPH

    for section in document.sections:
        section.top_margin = Cm(2.2)
        section.bottom_margin = Cm(2.0)
        section.left_margin = Cm(2.2)
        section.right_margin = Cm(2.2)

    normal = document.styles["Normal"]
    normal.font.name = "Sarabun"
    normal.font.size = Pt(11)
    rpr = normal.element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = rpr.makeelement(qn("w:rFonts"), {})
        rpr.append(rfonts)
    for attr in ("w:ascii", "w:hAnsi", "w:eastAsia", "w:cs"):
        rfonts.set(qn(attr), "Sarabun")

    for style_name, size in (("Heading 1", 15), ("Heading 2", 12.5), ("Title", 20)):
        try:
            st = document.styles[style_name]
            st.font.name = "Sarabun"
            st.font.size = Pt(size)
            srpr = st.element.get_or_add_rPr()
            srfonts = srpr.find(qn("w:rFonts"))
            if srfonts is None:
                srfonts = srpr.makeelement(qn("w:rFonts"), {})
                srpr.append(srfonts)
            for attr in ("w:ascii", "w:hAnsi", "w:eastAsia", "w:cs"):
                srfonts.set(qn(attr), "Sarabun")
        except Exception:
            pass


def _docx_para(document, text: str, size: float = 11, bold: bool = False,
               align: Optional[str] = None, space_after: float = 6,
               color: Optional[str] = None):
    from docx.shared import Pt
    p = document.add_paragraph()
    if align == "center":
        from docx.enum.text import WD_ALIGN_PARAGRAPH
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_after = Pt(space_after)
    run = p.add_run(text)
    _set_docx_run_font(run, size=size, bold=bold, color=color)
    return p


def _docx_heading(document, text: str, level: int = 1):
    from docx.shared import Pt
    p = document.add_heading(level=level)
    p.paragraph_format.space_before = Pt(10 if level == 1 else 6)
    p.paragraph_format.space_after = Pt(4)
    run = p.add_run(text)
    _set_docx_run_font(run, size=15 if level == 1 else 12.5, bold=True, color="1F3864")
    return p


def _docx_bullets(document, items: List[str]) -> None:
    for item in items:
        p = document.add_paragraph(style="List Bullet")
        p.paragraph_format.space_after = 2
        run = p.add_run(item)
        _set_docx_run_font(run, size=11)


def _docx_info_table(document, rows: List[Tuple[str, str]]) -> None:
    from docx.shared import Cm
    table = document.add_table(rows=0, cols=2)
    table.style = "Table Grid"
    table.autofit = False
    for label, value in rows:
        cells = table.add_row().cells
        cells[0].width = Cm(4.2)
        cells[1].width = Cm(12.0)
        p0 = cells[0].paragraphs[0]
        r0 = p0.add_run(label)
        _set_docx_run_font(r0, size=10.5, bold=True)
        p1 = cells[1].paragraphs[0]
        r1 = p1.add_run(value)
        _set_docx_run_font(r1, size=10.5)
    document.add_paragraph()


def _docx_actions_table(document, actions: List[Dict[str, str]]) -> None:
    from docx.shared import Cm
    table = document.add_table(rows=1, cols=3)
    table.style = "Table Grid"
    table.autofit = False
    widths = (Cm(4.2), Cm(9.3), Cm(3.2))
    headers = ("ผู้รับผิดชอบ", "งาน", "กำหนดส่ง")
    for i, (cell, text) in enumerate(zip(table.rows[0].cells, headers)):
        cell.width = widths[i]
        run = cell.paragraphs[0].add_run(text)
        _set_docx_run_font(run, size=10.5, bold=True)
    for action in actions:
        cells = table.add_row().cells
        values = (action.get("who", "ไม่ระบุ"), action.get("what", ""),
                  action.get("due", "ไม่ระบุ"))
        for i, (cell, text) in enumerate(zip(cells, values)):
            cell.width = widths[i]
            run = cell.paragraphs[0].add_run(str(text))
            _set_docx_run_font(run, size=10)
    document.add_paragraph()


def write_docx(path: Path, title: str, lines: List[Dict[str, Any]],
               summary: Dict[str, Any]) -> int:
    from docx import Document

    document = Document()
    _docx_setup(document)
    document.core_properties.title = f"บันทึกการประชุม - {title}"
    document.core_properties.author = APP_NAME
    document.core_properties.subject = "บันทึกการประชุมจาก TeamChat"

    _docx_para(document, "บันทึกการประชุม", size=20, bold=True, align="center", space_after=2)
    _docx_para(document, title, size=16, bold=True, align="center", space_after=14,
               color="1F3864")

    names = participants_of(lines)
    secretary = secretary_of(lines)
    info_rows = [
        ("วันเวลา", meeting_window(lines)),
        ("ผู้เข้าร่วม", ", ".join(names) if names else "ไม่ระบุ"),
    ]
    if secretary:
        info_rows.append(("เลขาที่ประชุม", secretary))
    info_rows.append(("จำนวนบทถอด", f"{len(lines)} บรรทัด"))
    _docx_info_table(document, info_rows)

    _docx_heading(document, "สรุปภาพรวม")
    _docx_para(document, summary.get("summary") or "ไม่ระบุ", space_after=8)

    _docx_heading(document, "วาระการพิจารณา")
    agenda = summary.get("agenda") or ["ไม่ระบุ"]
    _docx_bullets(document, agenda)

    _docx_heading(document, "มติที่ประชุม")
    resolutions = summary.get("resolutions") or ["ไม่ระบุ"]
    _docx_bullets(document, resolutions)

    _docx_heading(document, "งานที่มอบหมาย")
    _docx_actions_table(document, summary.get("actions") or [])

    _docx_heading(document, "ข้อสังเกต / ประเด็นค้าง")
    notes = summary.get("notes") or ["ไม่ระบุ"]
    _docx_bullets(document, notes)

    document.add_page_break()
    _docx_heading(document, "ภาคผนวก: บทถอดฉบับเต็ม")
    _docx_para(document, f"เรียงตามเวลา {meeting_window(lines)} · {len(lines)} บรรทัด",
               size=9.5, color="595959", space_after=6)
    for ln in lines:
        text = f"{short_time(ln.get('at'))} {ln.get('author')}: {ln.get('text')}"
        _docx_para(document, text, size=9, space_after=2)

    path.parent.mkdir(parents=True, exist_ok=True)
    document.save(str(path))
    return path.stat().st_size


# ----------------------------------------------------------------------------
# สร้าง PDF (reportlab)
# ----------------------------------------------------------------------------
PDF_FONTS_REGISTERED = False


def _register_pdf_fonts() -> Tuple[str, str, List[str]]:
    """คืน (font_name, bold_name, คำเตือน)"""
    global PDF_FONTS_REGISTERED
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont

    warnings: List[str] = []
    if not PDF_FONTS_REGISTERED:
        if PDF_FONT.exists() and PDF_FONT_BOLD.exists():
            try:
                pdfmetrics.registerFont(TTFont("Tahoma", str(PDF_FONT)))
                pdfmetrics.registerFont(TTFont("Tahoma-Bold", str(PDF_FONT_BOLD)))
                try:
                    from reportlab.pdfbase.pdfmetrics import registerFontFamily
                    registerFontFamily("Tahoma", normal="Tahoma", bold="Tahoma-Bold",
                                       italic="Tahoma", boldItalic="Tahoma-Bold")
                except Exception:
                    pass
                PDF_FONTS_REGISTERED = True
            except Exception as exc:
                warnings.append(f"ลงทะเบียนฟอนต์ไทยไม่สำเร็จ: {exc}")
        else:
            missing = [str(p) for p in (PDF_FONT, PDF_FONT_BOLD) if not p.exists()]
            warnings.append("ไม่พบไฟล์ฟอนต์ไทย: " + ", ".join(missing))
    if PDF_FONTS_REGISTERED:
        return "Tahoma", "Tahoma-Bold", warnings
    warnings.append("จะใช้ฟอนต์ Helvetica แทน — ข้อความภาษาไทยใน PDF อาจแสดงไม่ถูกต้อง")
    return "Helvetica", "Helvetica-Bold", warnings


def write_pdf(path: Path, title: str, lines: List[Dict[str, Any]],
              summary: Dict[str, Any]) -> Tuple[int, List[str]]:
    from reportlab.lib import colors
    from reportlab.lib.enums import TA_CENTER, TA_LEFT
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import cm
    from reportlab.platypus import (KeepTogether, Paragraph, SimpleDocTemplate,
                                    Spacer, Table, TableStyle)

    font_name, font_bold, warnings = _register_pdf_fonts()
    for w in warnings:
        warn(w)

    styles = {
        "title": ParagraphStyle("title", fontName=font_bold, fontSize=19, leading=24,
                                alignment=TA_CENTER, textColor=colors.HexColor("#1F3864"),
                                spaceAfter=4, wordWrap="CJK"),
        "subtitle": ParagraphStyle("subtitle", fontName=font_bold, fontSize=14, leading=19,
                                   alignment=TA_CENTER, textColor=colors.HexColor("#1F3864"),
                                   spaceAfter=14, wordWrap="CJK"),
        "h1": ParagraphStyle("h1", fontName=font_bold, fontSize=12.5, leading=17,
                             textColor=colors.HexColor("#1F3864"), spaceBefore=12,
                             spaceAfter=5, wordWrap="CJK"),
        "body": ParagraphStyle("body", fontName=font_name, fontSize=10.5, leading=16,
                               alignment=TA_LEFT, spaceAfter=5, wordWrap="CJK"),
        "bullet": ParagraphStyle("bullet", fontName=font_name, fontSize=10.5, leading=15.5,
                                 leftIndent=16, bulletIndent=4, spaceAfter=3, wordWrap="CJK"),
        "small": ParagraphStyle("small", fontName=font_name, fontSize=9, leading=13,
                                textColor=colors.HexColor("#595959"), spaceAfter=2,
                                wordWrap="CJK"),
        "cell": ParagraphStyle("cell", fontName=font_name, fontSize=9.5, leading=13,
                               wordWrap="CJK"),
        "cellb": ParagraphStyle("cellb", fontName=font_bold, fontSize=9.5, leading=13,
                                wordWrap="CJK"),
        "note": ParagraphStyle("note", fontName=font_name, fontSize=8.5, leading=12,
                               textColor=colors.HexColor("#666666"), spaceAfter=2,
                               wordWrap="CJK"),
    }

    def P(text: str, style: str = "body") -> Paragraph:
        return Paragraph(xml_escape(str(text)).replace("\n", "<br/>"), styles[style])

    def bullets(items: Iterable[str]) -> List[Any]:
        out: List[Any] = []
        for item in items:
            out.append(Paragraph(xml_escape(str(item)).replace("\n", "<br/>"),
                                 styles["bullet"], bulletText="•"))
        return out

    names = participants_of(lines)
    secretary = secretary_of(lines)
    story: List[Any] = [
        P("บันทึกการประชุม", "title"),
        P(title, "subtitle"),
    ]
    info_data = [
        [P("วันเวลา", "cellb"), P(meeting_window(lines), "cell")],
        [P("ผู้เข้าร่วม", "cellb"), P(", ".join(names) if names else "ไม่ระบุ", "cell")],
    ]
    if secretary:
        info_data.append([P("เลขาที่ประชุม", "cellb"), P(secretary, "cell")])
    info_data.append([P("จำนวนบทถอด", "cellb"), P(f"{len(lines)} บรรทัด", "cell")])
    info_table = Table(info_data, colWidths=[3.6 * cm, 13.2 * cm])
    info_table.setStyle(TableStyle([
        ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#B4C6E7")),
        ("BACKGROUND", (0, 0), (0, -1), colors.HexColor("#EDF2FA")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ("LEFTPADDING", (0, 0), (-1, -1), 6),
    ]))
    story += [info_table, Spacer(1, 8)]

    story.append(P("สรุปภาพรวม", "h1"))
    story.append(P(summary.get("summary") or "ไม่ระบุ"))

    story.append(P("วาระการพิจารณา", "h1"))
    story += bullets(summary.get("agenda") or ["ไม่ระบุ"])

    story.append(P("มติที่ประชุม", "h1"))
    story += bullets(summary.get("resolutions") or ["ไม่ระบุ"])

    story.append(P("งานที่มอบหมาย", "h1"))
    actions = summary.get("actions") or []
    action_rows: List[List[Any]] = [[
        P("ผู้รับผิดชอบ", "cellb"), P("งาน", "cellb"), P("กำหนดส่ง", "cellb")
    ]]
    for action in actions:
        action_rows.append([
            P(action.get("who", "ไม่ระบุ"), "cell"),
            P(action.get("what", ""), "cell"),
            P(action.get("due", "ไม่ระบุ"), "cell"),
        ])
    if len(action_rows) == 1:
        action_rows.append([P("ไม่ระบุ", "cell"), P("ไม่พบงานที่มอบหมาย", "cell"),
                            P("ไม่ระบุ", "cell")])
    actions_table = Table(action_rows, colWidths=[3.6 * cm, 10.0 * cm, 3.2 * cm], repeatRows=1)
    actions_table.setStyle(TableStyle([
        ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#B4C6E7")),
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#D9E2F3")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ("LEFTPADDING", (0, 0), (-1, -1), 5),
    ]))
    story.append(actions_table)

    story.append(P("ข้อสังเกต / ประเด็นค้าง", "h1"))
    story += bullets(summary.get("notes") or ["ไม่ระบุ"])

    story.append(P("ภาคผนวก: บทถอดฉบับเต็ม", "h1"))
    story.append(P(f"เรียงตามเวลา {meeting_window(lines)} · {len(lines)} บรรทัด", "note"))
    for ln in lines:
        text = f"{short_time(ln.get('at'))} {ln.get('author')}: {ln.get('text')}"
        story.append(P(text, "small"))

    def on_page(canvas, doc):
        canvas.saveState()
        canvas.setFont(font_name, 8)
        canvas.setFillColor(colors.HexColor("#666666"))
        canvas.drawRightString(A4[0] - 2 * cm, 1.2 * cm, f"หน้า {doc.page}")
        canvas.drawString(2 * cm, 1.2 * cm, "บันทึกการประชุม · TeamChat")
        canvas.restoreState()

    path.parent.mkdir(parents=True, exist_ok=True)
    doc = SimpleDocTemplate(
        str(path), pagesize=A4,
        leftMargin=2 * cm, rightMargin=2 * cm, topMargin=2 * cm, bottomMargin=1.9 * cm,
        title=f"บันทึกการประชุม - {title}", author=APP_NAME,
    )
    doc.build(story, onFirstPage=on_page, onLaterPages=on_page)
    return path.stat().st_size, warnings


# ----------------------------------------------------------------------------
# สร้างเอกสารทั้งชุด + ตรวจสอบไฟล์
# ----------------------------------------------------------------------------
def build_documents(out_dir: Path, title: str, lines: List[Dict[str, Any]],
                    summary: Dict[str, Any]) -> Tuple[Path, Path]:
    base = f"บันทึกการประชุม-{sanitize_filename(title)}"
    docx_path = out_dir / f"{base}.docx"
    pdf_path = out_dir / f"{base}.pdf"
    out_dir.mkdir(parents=True, exist_ok=True)

    docx_size = write_docx(docx_path, title, lines, summary)
    info(f"✓ สร้าง Word: {docx_path} ({fmt_bytes(docx_size)})")

    pdf_size, warnings = write_pdf(pdf_path, title, lines, summary)
    info(f"✓ สร้าง PDF: {pdf_path} ({fmt_bytes(pdf_size)})")

    verify_documents(docx_path, pdf_path)
    return docx_path, pdf_path


def verify_documents(docx_path: Path, pdf_path: Path) -> None:
    """เปิดอ่านกลับเพื่อยืนยันว่าไฟล์ใช้งานได้จริง"""
    ok = True
    try:
        from docx import Document
        doc = Document(str(docx_path))
        paragraphs = [p.text.strip() for p in doc.paragraphs if p.text.strip()]
        headings = [p.text.strip() for p in doc.paragraphs if p.style.name.startswith("Heading")]
        if not paragraphs:
            error("ตรวจ DOCX ไม่ผ่าน: ไม่พบข้อความในเอกสาร")
            ok = False
        else:
            info(f"  ตรวจ DOCX: เปิดอ่านได้ · ย่อหน้า {len(paragraphs)} · "
                 f"หัวข้อ {len(headings)} · หัวข้อแรก “{paragraphs[0]}” · "
                 f"ตาราง {len(doc.tables)}")
            if paragraphs[0] != "บันทึกการประชุม":
                warn(f"หัวข้อแรกของ DOCX ไม่ใช่ “บันทึกการประชุม” (พบ “{paragraphs[0]}”)")
    except Exception as exc:
        error(f"ตรวจ DOCX ไม่ผ่าน: {exc}")
        ok = False

    try:
        size = pdf_path.stat().st_size
        with pdf_path.open("rb") as fh:
            head = fh.read(5)
        if size <= 0 or head != b"%PDF-":
            error(f"ตรวจ PDF ไม่ผ่าน: ขนาด {size} ไบต์, ขึ้นต้น {head!r}")
            ok = False
        else:
            info(f"  ตรวจ PDF: เปิดอ่านได้ · ขึ้นต้น {head.decode('ascii', 'replace')} · "
                 f"ขนาด {size} ไบต์")
    except Exception as exc:
        error(f"ตรวจ PDF ไม่ผ่าน: {exc}")
        ok = False
    if not ok:
        raise RuntimeError("ไฟล์ที่สร้างไม่ผ่านการตรวจสอบ")


def report_summary(summary: Dict[str, Any], lines: List[Dict[str, Any]]) -> None:
    info("")
    info("──────── สรุปที่นำไปใช้สร้างเอกสาร ────────")
    info(f"ผู้เข้าร่วม: {', '.join(participants_of(lines)) or 'ไม่ระบุ'}")
    info(f"ช่วงเวลา: {meeting_window(lines)}")
    info(f"วาระ {len(summary.get('agenda') or [])} ข้อ · "
         f"มติ {len(summary.get('resolutions') or [])} ข้อ · "
         f"งานมอบหมาย {len(summary.get('actions') or [])} รายการ")
    info("─────────────────────────────────────────")


# ----------------------------------------------------------------------------
# โหมด demo
# ----------------------------------------------------------------------------
def cmd_demo(args: argparse.Namespace) -> int:
    info(f"=== {APP_NAME} v{VERSION} · โหมด demo (ออฟไลน์) ===")
    transcript = Path(args.transcript).expanduser()
    if not transcript.is_absolute():
        transcript = (Path.cwd() / transcript).resolve()
    out_dir = Path(args.out_dir).expanduser()
    if not out_dir.is_absolute():
        out_dir = (Path.cwd() / out_dir).resolve()

    info(f"อ่านบทถอด: {transcript}")
    lines, found_title = parse_transcript_file(transcript)
    if not lines:
        die("บทถอดไม่มีข้อความบรรทัดใดเลย — ไม่สามารถสรุปได้")
    title = (args.title or found_title or "ประชุมไม่ระบุชื่อ").strip()
    info(f"ชื่อการประชุม: {title}")
    info(f"บทถอด {len(lines)} บรรทัด · ผู้พูดไม่ซ้ำ {len(participants_of(lines))} คน · "
         f"ช่วงเวลา {meeting_window(lines)}")

    model = args.model or os.environ.get("TC_SECRETARY_MODEL", DEFAULT_MODEL)
    summary = build_summary(lines, title, model, use_ai=not args.no_ai)
    report_summary(summary, lines)

    docx_path, pdf_path = build_documents(out_dir, title, lines, summary)
    info("")
    info("✓ เสร็จสิ้น (demo) — ไฟล์ผลลัพธ์:")
    info(f"  Word: {docx_path}")
    info(f"  PDF : {pdf_path}")
    return 0


# ----------------------------------------------------------------------------
# HTTP helpers สำหรับโหมด online
# ----------------------------------------------------------------------------
def _unwrap(payload: Any) -> Any:
    """แกะ wrapper ที่พบบ่อย: {data:...}, {result:...}, {ok:true, data:...}"""
    cur = payload
    for _ in range(4):
        if isinstance(cur, dict):
            for key in ("data", "result", "payload"):
                if key in cur and isinstance(cur[key], (dict, list)):
                    cur = cur[key]
                    break
            else:
                return cur
        else:
            return cur
    return cur


def _http_error_text(resp) -> str:
    try:
        body = resp.text
    except Exception:
        body = ""
    body = (body or "").strip()
    try:
        obj = json.loads(body)
        for key in ("error", "message", "msg"):
            if isinstance(obj, dict) and obj.get(key):
                return str(obj[key])
    except Exception:
        pass
    return body[:500] if body else "(ไม่มีข้อความตอบกลับ)"


def _auth_headers(anon_key: str, token: str) -> Dict[str, str]:
    return {
        "Authorization": f"Bearer {token}",
        "apikey": anon_key,
        "Content-Type": "application/json",
    }


def login_supabase(url: str, anon_key: str, email: str, password: str) -> str:
    requests = _requests_module()
    endpoint = url.rstrip("/") + "/auth/v1/token?grant_type=password"
    info(f"→ ล็อกอิน TeamChat ในชื่อ {email} ...")
    try:
        resp = requests.post(endpoint, headers={"apikey": anon_key, "Content-Type": "application/json"},
                             json={"email": email, "password": password}, timeout=60)
    except Exception as exc:
        die(f"เชื่อมต่อเซิร์ฟเวอร์ล็อกอินไม่ได้: {exc}")
    if resp.status_code >= 400:
        die(f"ล็อกอินไม่สำเร็จ (HTTP {resp.status_code}): {_http_error_text(resp)}")
    try:
        data = resp.json()
    except Exception as exc:
        die(f"เซิร์ฟเวอร์ล็อกอินตอบไม่ใช่ JSON: {exc}")
    token = str((data or {}).get("access_token") or "").strip()
    if not token:
        die("ล็อกอินสำเร็จแต่ไม่พบ access_token ในคำตอบ")
    user = (data or {}).get("user") or {}
    label = user.get("email") or user.get("user_metadata", {}).get("name") or email
    info(f"✓ ล็อกอินสำเร็จ: {label}")
    return token


def fetch_transcript(url: str, anon_key: str, token: str, channel: str,
                     folder: str) -> Dict[str, Any]:
    requests = _requests_module()
    endpoint = url.rstrip("/") + "/functions/v1/teamchat/op/meeting_transcript_get"
    info(f"→ ดึงบทถอดการประชุม (channel={channel}, folder={folder}) ...")
    try:
        resp = requests.post(endpoint, headers=_auth_headers(anon_key, token),
                             json={"channel_id": channel, "folder_id": folder}, timeout=HTTP_TIMEOUT)
    except Exception as exc:
        die(f"เรียก meeting_transcript_get ไม่สำเร็จ: {exc}")
    if resp.status_code >= 400:
        die(f"ดึงบทถอดไม่สำเร็จ (HTTP {resp.status_code}): {_http_error_text(resp)}")
    try:
        payload = resp.json()
    except Exception as exc:
        die(f"meeting_transcript_get ตอบไม่ใช่ JSON: {exc}")
    data = _unwrap(payload)
    lines = normalize_lines(data if isinstance(data, (dict, list)) else payload)
    status = ""
    title = ""
    source = data if isinstance(data, dict) else {}
    for key in ("status", "title"):
        if key in source:
            value = source.get(key)
        else:
            value = payload.get(key) if isinstance(payload, dict) else ""
        if key == "status":
            status = str(value or "")
        else:
            title = str(value or "")
    return {"title": title, "status": status, "lines": lines}


def upload_file(url: str, anon_key: str, token: str, channel: str,
                file_path: Path, folder_id: str = "") -> Dict[str, Any]:
    requests = _requests_module()
    endpoint = url.rstrip("/") + "/functions/v1/teamchat/upload"
    mime = DOCX_MIME if file_path.suffix.lower() == ".docx" else PDF_MIME
    data = {"channel_id": channel}
    if folder_id:
        data["folder_id"] = folder_id
    info(f"→ อัปโหลด {file_path.name} ({fmt_bytes(file_path.stat().st_size)}) ...")
    try:
        with file_path.open("rb") as fh:
            resp = requests.post(
                endpoint,
                headers={"Authorization": f"Bearer {token}", "apikey": anon_key},
                files={"file": (file_path.name, fh, mime)},
                data=data,
                timeout=HTTP_TIMEOUT,
            )
    except Exception as exc:
        die(f"อัปโหลด {file_path.name} ไม่สำเร็จ: {exc}")
    if resp.status_code >= 400:
        die(f"อัปโหลด {file_path.name} ไม่สำเร็จ (HTTP {resp.status_code}): "
            f"{_http_error_text(resp)}")
    try:
        payload = resp.json()
    except Exception as exc:
        die(f"อัปโหลด {file_path.name} แต่คำตอบไม่ใช่ JSON: {exc}")
    result = _unwrap(payload)
    if not isinstance(result, dict):
        die(f"อัปโหลด {file_path.name} แต่คำตอบรูปแบบไม่ถูกต้อง: {str(payload)[:300]}")
    if isinstance(payload, dict) and payload.get("error"):
        die(f"อัปโหลด {file_path.name} ไม่สำเร็จ: {payload.get('error')}")
    info(f"✓ อัปโหลดแล้ว: {result.get('name') or file_path.name} "
         f"(drive_id={result.get('drive_id') or 'ไม่ระบุ'})")
    return result


def post_meeting_message(url: str, anon_key: str, token: str, channel: str,
                         title: str, docx_result: Dict[str, Any],
                         pdf_result: Dict[str, Any]) -> None:
    requests = _requests_module()
    endpoint = url.rstrip("/") + "/functions/v1/teamchat/op/send"
    body = {
        "channel_id": channel,
        "kind": "file",
        "body": f"บันทึกการประชุม: {title}",
        "data": {
            "title": title,
            "meeting": True,
            "docx": docx_result,
            "pdf": pdf_result,
        },
    }
    info("→ โพสต์ข้อความแจ้งห้อง ...")
    try:
        resp = requests.post(endpoint, headers=_auth_headers(anon_key, token),
                             json=body, timeout=60)
        if resp.status_code >= 400:
            warn(f"โพสต์ข้อความไม่สำเร็จ (HTTP {resp.status_code}): {_http_error_text(resp)}")
            warn("ไฟล์ถูกอัปโหลดแล้ว แต่ข้อความแจ้งห้องไม่ได้ถูกส่ง")
            return
        info("✓ โพสต์ข้อความแจ้งห้องแล้ว")
    except Exception as exc:
        warn(f"โพสต์ข้อความไม่สำเร็จ: {exc}")
        warn("ไฟล์ถูกอัปโหลดแล้ว แต่ข้อความแจ้งห้องไม่ได้ถูกส่ง")


# ----------------------------------------------------------------------------
# โหมด online
# ----------------------------------------------------------------------------
def cmd_online(args: argparse.Namespace) -> int:
    info(f"=== {APP_NAME} v{VERSION} · โหมด online ===")
    url = (args.url or "").strip()
    anon_key = (args.anon_key or "").strip()
    if not url.startswith("http"):
        die("--url ต้องเป็น URL ของ Supabase เช่น https://xxxx.supabase.co")
    if not anon_key:
        die("ต้องระบุ --anon-key (anon key ของ Supabase)")

    email = os.environ.get("TC_EMAIL", "").strip()
    password = os.environ.get("TC_PASSWORD", "")
    if not email:
        try:
            email = input("อีเมล TeamChat: ").strip()
        except EOFError:
            email = ""
    if not password:
        try:
            password = getpass.getpass("รหัสผ่าน TeamChat: ")
        except (EOFError, KeyboardInterrupt):
            password = ""
    if not email or not password:
        die("ไม่มีอีเมลหรือรหัสผ่าน — ตั้ง env TC_EMAIL/TC_PASSWORD หรือกรอกบนหน้าจอ")

    out_dir = Path(args.out_dir).expanduser()
    if not out_dir.is_absolute():
        out_dir = (Path.cwd() / out_dir).resolve()

    token = login_supabase(url, anon_key, email, password)

    meeting = fetch_transcript(url, anon_key, token, args.channel, args.folder)
    status = (meeting.get("status") or "").strip().lower()
    if status == "live":
        warn("การประชุมนี้ยังไม่จบ (status=live) — จะสรุปจากบทถอดที่มีอยู่ ณ ตอนนี้")
        warn("ถ้าต้องการผลที่สมบูรณ์ ควรรอให้จบการประชุมก่อนแล้วรันใหม่")
    lines = meeting.get("lines") or []
    if not lines:
        die("บทถอดว่างเปล่า — ไม่มีข้อความให้สรุป (อาจยังไม่มีการบันทึกหรือโฟลเดอร์ไม่ถูกต้อง)")
    title = (args.title or meeting.get("title") or "").strip() or "ประชุมไม่ระบุชื่อ"
    info(f"ชื่อการประชุม: {title}")
    info(f"บทถอด {len(lines)} บรรทัด · ผู้พูดไม่ซ้ำ {len(participants_of(lines))} คน · "
         f"ช่วงเวลา {meeting_window(lines)}")

    model = args.model or os.environ.get("TC_SECRETARY_MODEL", DEFAULT_MODEL)
    summary = build_summary(lines, title, model, use_ai=not args.no_ai)
    report_summary(summary, lines)

    info("")
    out_dir.mkdir(parents=True, exist_ok=True)
    docx_path, pdf_path = build_documents(out_dir, title, lines, summary)

    info("")
    upload_folder = (args.meeting_folder or "").strip()
    docx_result = upload_file(url, anon_key, token, args.channel, docx_path, upload_folder)
    pdf_result = upload_file(url, anon_key, token, args.channel, pdf_path, upload_folder)
    post_meeting_message(url, anon_key, token, args.channel, title, docx_result, pdf_result)

    info("")
    info("✓ เสร็จสิ้น (online) — อัปโหลดบันทึกการประชุมกลับเข้า Team Chat แล้ว")
    info(f"  Word: {docx_path}")
    info(f"  PDF : {pdf_path}")
    return 0


# ----------------------------------------------------------------------------
# CLI
# ----------------------------------------------------------------------------
def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="meeting_secretary.py",
        description=f"{APP_NAME} v{VERSION} — สรุปบทถอดการประชุม TeamChat เป็นบันทึกการประชุม "
                    "(.docx/.pdf) และอัปกลับเข้าห้องแชท",
        epilog=(
            "ตัวอย่าง:\n"
            "  py meeting_secretary.py demo --transcript samples\\sample-transcript.json "
            "--title \"ประชุมทีม\" --out-dir out\n"
            "  py meeting_secretary.py online --url https://xxx.supabase.co --anon-key <ANON_KEY> "
            "--channel <CHANNEL_ID> --folder <MEETING_FOLDER_ID> --title \"ประชุมทีม\"\n"
            "\nอีเมล/รหัสผ่านอ่านจาก env TC_EMAIL / TC_PASSWORD (ถ้าไม่มีจะถามบนหน้าจอ)\n"
            "โมเดลสรุปใช้ env TC_SECRETARY_MODEL (ค่าเริ่มต้น " + DEFAULT_MODEL + ")"
        ),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("--version", action="version", version=f"{APP_NAME} {VERSION}")
    sub = parser.add_subparsers(dest="command", metavar="โหมด", title="โหมดการทำงาน")

    demo = sub.add_parser(
        "demo",
        help="สรุปจากไฟล์บทถอดในเครื่อง (ออฟไลน์ ไม่ต้องเน็ต)",
        description="โหมด demo: อ่านบทถอดจากไฟล์ .json/.md แล้วสร้าง .docx/.pdf ในโฟลเดอร์ที่กำหนด",
    )
    demo.add_argument("--transcript", required=True,
                      help="ไฟล์บทถอด (.json หรือ .md) เช่น samples\\sample-transcript.json")
    demo.add_argument("--title", required=True, help="ชื่อการประชุม (ใช้เป็นชื่อเอกสารและชื่อไฟล์)")
    demo.add_argument("--out-dir", default="out", help="โฟลเดอร์ปลายทางของไฟล์ .docx/.pdf (ค่าเริ่มต้น: out)")
    demo.add_argument("--model", default="", help=f"โมเดล Ollama (ค่าเริ่มต้นจาก env หรือ {DEFAULT_MODEL})")
    demo.add_argument("--no-ai", action="store_true", help="บังคับใช้โหมดเทมเพลต ไม่เรียก Ollama")
    demo.set_defaults(func=cmd_demo)

    online = sub.add_parser(
        "online",
        help="ดึงบทถอดจาก TeamChat, สร้างเอกสาร แล้วอัปกลับเข้าห้อง",
        description="โหมด online: ล็อกอิน Supabase, ดึงบทถอด, สรุป, สร้าง .docx/.pdf และอัปกลับ Team Chat",
    )
    online.add_argument("--url", required=True, help="URL ของ Supabase เช่น https://xxxx.supabase.co")
    online.add_argument("--anon-key", required=True, help="anon key ของ Supabase (ไม่ใช่ service key)")
    online.add_argument("--channel", required=True, help="รหัสห้องแชท (channel_id) ที่จะโพสต์ผล")
    online.add_argument("--folder", required=True, help="รหัสโฟลเดอร์การประชุม (folder_id) บน Google Drive")
    online.add_argument("--title", required=True, help="ชื่อการประชุม (ใช้เป็นชื่อเอกสาร)")
    online.add_argument("--meeting-folder", default="",
                        help="ถ้าระบุ จะส่ง folder_id นี้ตอนอัปโหลด (ปกติใช้ค่าเดียวกับ --folder)")
    online.add_argument("--out-dir", default="out",
                        help="โฟลเดอร์เก็บไฟล์ชั่วคราวก่อนอัปโหลด (ค่าเริ่มต้น: out)")
    online.add_argument("--model", default="", help=f"โมเดล Ollama (ค่าเริ่มต้นจาก env หรือ {DEFAULT_MODEL})")
    online.add_argument("--no-ai", action="store_true", help="บังคับใช้โหมดเทมเพลต ไม่เรียก Ollama")
    online.set_defaults(func=cmd_online)
    return parser


def main(argv: Optional[List[str]] = None) -> int:
    _setup_console()
    parser = build_parser()
    args = parser.parse_args(argv)
    if not getattr(args, "command", None):
        parser.print_help()
        return 0
    try:
        return int(args.func(args) or 0)
    except SystemExit:
        raise
    except KeyboardInterrupt:
        error("ผู้ใช้ยกเลิกการทำงาน (Ctrl+C)")
        return 130
    except Exception as exc:
        error(f"เกิดข้อผิดพลาด: {exc}")
        if os.environ.get("TC_SECRETARY_DEBUG"):
            traceback.print_exc()
        else:
            print("  (ตั้ง env TC_SECRETARY_DEBUG=1 เพื่อดูรายละเอียด stack trace)",
                  file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
