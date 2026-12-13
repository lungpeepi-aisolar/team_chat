# CHANGELOG — เลขาที่ประชุม (meeting-secretary)

## 1.0.0 — 2026-12-13 (โดย ลุงพี)

- เริ่มโปรแกรมใหม่ทั้งหมดใน `F:\LocalAI\teamchat\tools\meeting_secretary\`
- โหมด demo ออฟไลน์: อ่านบทถอด `.json`/`.md` → สรุป → สร้าง `.docx` + `.pdf` → ตรวจไฟล์กลับ
- โหมด online: ล็อกอิน Supabase Auth, ดึงบทถอดผ่าน `meeting_transcript_get`,
  อัปโหลด `.docx`/`.pdf` ผ่าน `/upload`, โพสต์แจ้งห้องผ่าน `op/send`
- สรุปด้วย Ollama local (ค่าเริ่มต้น `scb10x/typhoon2.5-qwen3-4b:latest`)
  และ fallback เป็นเทมเพลตจากบทถอดเมื่อ AI ใช้ไม่ได้/ตอบไม่เป็น JSON
- เอกสาร Word ฟอนต์ Sarabun และ PDF ฟอนต์ Tahoma ภาษาไทย
- รองรับ wrapper ของคำตอบเซิร์ฟเวอร์ และ transcript `.md` รูปแบบ `HH:MM ผู้พูด: ข้อความ`
- เพิ่ม `samples/sample-transcript.json`, `README.md`, `build_exe.bat` (PyInstaller onefile)
