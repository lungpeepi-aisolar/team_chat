# เลขาที่ประชุม (Meeting Secretary)

เครื่องมือบนเครื่อง "เลขาที่ประชุม" ของ TeamChat — ทำงาน**หลังจบการประชุม**:

1. ดึงบทถอดต้นฉบับ (ข้อความที่พิมพ์/พูดแล้วถอดสดเป็นข้อความ ไม่มีการอัดเสียง) จากเซิร์ฟเวอร์ TeamChat
2. สรุปเป็นบันทึกการประชุมภาษาไทย ด้วย Ollama ในเครื่อง (ถ้าใช้ไม่ได้จะใช้เทมเพลตสำรอง)
3. สร้างไฟล์ **Word (.docx)** และ **PDF**
4. อัปโหลดกลับเข้า Team Chat พร้อมโพสต์ข้อความแจ้งห้อง

ทั้งหมดอยู่ในโฟลเดอร์นี้โฟลเดอร์เดียว (`tools\meeting_secretary\`) — ไม่แก้ไฟล์อื่นของ TeamChat

---

## 1. สิ่งที่ต้องติดตั้งในเครื่องเลขา

| สิ่งที่ต้องมี | หมายเหตุ |
|---|---|
| Windows + คำสั่ง `py` | ใช้ Python 3.11 ขึ้นไป (ทดสอบกับ 3.14.5) |
| `python-docx` | `py -m pip install python-docx` |
| `reportlab` | `py -m pip install reportlab` |
| `requests` | `py -m pip install requests` |
| Ollama (ไม่บังคับแต่แนะนำ) | โปรแกรมสรุปในเครื่อง ฟรี ไม่ส่งข้อมูลออกอินเทอร์เน็ต |
| โมเดลสรุปภาษาไทย | ค่าเริ่มต้น `scb10x/typhoon2.5-qwen3-4b:latest` |

ติดตั้ง Ollama และโมเดล:

```bat
winget install Ollama.Ollama
ollama pull scb10x/typhoon2.5-qwen3-4b:latest
```

> ถ้าไม่มี Ollama หรือยังไม่ได้ติดตั้งโมเดล โปรแกรมยังทำงานได้ แต่จะสรุปแบบเทมเพลต
> (หยิบประโยคสำคัญจากบทถอดตรง ๆ) และพิมพ์เตือนบนหน้าจอ

**สเปกเครื่องขั้นต่ำเชิงคุณภาพ**

- CPU 4 คอร์ขึ้นไป, RAM 8 GB ขึ้นไป (แนะนำ 16 GB ถ้าเปิด Chrome/Word พร้อมกัน)
- พื้นที่ว่างอย่างน้อย 6 GB (โมเดล 4B ประมาณ 2.5 GB + ไฟล์ชั่วคราว)
- ไม่ต้องมี GPU ก็ใช้งานได้ (ช้าลงเล็กน้อย) — เครื่องที่มี RAM 8 GB ควรปิดโปรแกรมอื่นระหว่างสรุป
- ต้องเชื่อมต่ออินเทอร์เน็ตเฉพาะโหมด online (โหมด demo ใช้ได้ออฟไลน์)

---

## 2. โหมด demo (ออฟไลน์ ไม่ต้องเน็ต)

ใช้ทดสอบว่าเครื่องนี้สร้างเอกสารได้จริง:

```bat
cd /d F:\LocalAI\teamchat\tools\meeting_secretary
py meeting_secretary.py demo --transcript samples\sample-transcript.json --title "ประชุมทีมขายประจำสัปดาห์" --out-dir out
```

ผลลัพธ์จะอยู่ใน `out\`:

- `บันทึกการประชุม-<ชื่อเรื่อง>.docx`
- `บันทึกการประชุม-<ชื่อเรื่อง>.pdf`

ตัวเลือกเพิ่มเติม:

```bat
py meeting_secretary.py demo --transcript samples\sample-transcript.json --title "ประชุมทีม" --out-dir out --no-ai
py meeting_secretary.py demo --transcript notes.md --title "ประชุมทีม" --out-dir out --model qwen3:8b
py meeting_secretary.py --help
```

รูปแบบบทถอดที่รองรับ:

- JSON object `{"title": "...", "lines": [{"author","text","kind","at"}, ...]}`
- JSON เป็น list ของบรรทัดตรง ๆ
- ไฟล์ `.md`/`.txt` บรรทัดละ `HH:MM ผู้พูด: ข้อความ`

---

## 3. โหมด online (ดึงจาก TeamChat + อัปกลับ)

ต้องเตรียมค่าต่อไปนี้ (ห้ามเขียนรหัสผ่านลงไฟล์หรือส่งในแชท):

| ค่า | เอามาจากไหน |
|---|---|
| `--url` | Supabase Project URL เช่น `https://xxxx.supabase.co` (Project Settings → API) |
| `--anon-key` | Supabase **anon public** key (Project Settings → API) — ห้ามใช้ service_role |
| `--channel` | รหัสห้องแชท (`channel_id`) ที่จะโพสต์ผล — ดูจาก TeamChat หรือฐานข้อมูล `tc_channels` |
| `--folder` | รหัสโฟลเดอร์การประชุมบน Google Drive (`folder_id`) ของการประชุมรอบนั้น — ได้จากตอนเริ่มการประชุม/ลิงก์โฟลเดอร์ |
| `--title` | ชื่อการประชุมที่ต้องการให้แสดงบนเอกสาร |
| `TC_EMAIL` / `TC_PASSWORD` | อีเมลและรหัสผ่าน TeamChat ของเลขา (อ่านจาก env หรือโปรแกรมจะถามบนหน้าจอ) |

ตั้งค่า env ชั่วคราวในหน้าต่าง cmd (ตัวอย่าง — ใส่ค่าจริงเฉพาะเครื่องตัวเอง):

```bat
set TC_EMAIL=secretary@example.com
set TC_PASSWORD=********
```

รัน:

```bat
cd /d F:\LocalAI\teamchat\tools\meeting_secretary
py meeting_secretary.py online ^
  --url https://xxxx.supabase.co ^
  --anon-key "<ANON_KEY>" ^
  --channel "<CHANNEL_ID>" ^
  --folder "<MEETING_FOLDER_ID>" ^
  --title "ประชุมทีมขายประจำสัปดาห์"
```

ขั้นตอนที่โปรแกรมทำ:

1. ล็อกอิน Supabase Auth ด้วยอีเมล/รหัสผ่าน → ได้ `access_token`
2. เรียก Edge Function `teamchat` → `op/meeting_transcript_get`
   - ถ้า `status=live` จะเตือนว่ายังไม่จบการประชุม แต่ยังสรุปจากข้อมูลที่มีต่อ
3. สรุป + สร้าง `.docx`/`.pdf` ลง `out\`
4. อัปโหลดทั้งสองไฟล์ผ่าน `/upload` (multipart field `file` + `channel_id`)
   - ถ้าต้องการอัปเข้าโฟลเดอร์การประชุมด้วย ให้เพิ่ม `--meeting-folder "<MEETING_FOLDER_ID>"`
5. โพสต์ข้อความแจ้งห้องผ่าน `op/send` (`kind:'file'`, `body:'บันทึกการประชุม: <title>'`)
   - ถ้าโพสต์ข้อความพัง โปรแกรมจะเตือนแต่ไม่ล้มทั้งงาน (ไฟล์ยังอัปแล้ว)

หมายเหตุ: โปรแกรมนี้ **ไม่** เรียกจบการประชุมให้ — ให้เลขากดจบการประชุมใน TeamChat ก่อน แล้วจึงรัน
(หรือรันตอน live ได้ แต่ผลอาจไม่ครบ)

---

## 4. การสรุปด้วย Ollama

- ค่าเริ่มต้น: `http://127.0.0.1:11434` และโมเดล `scb10x/typhoon2.5-qwen3-4b:latest`
- เปลี่ยนโมเดลชั่วคราว: `set TC_SECRETARY_MODEL=qwen3:8b`
- เปลี่ยนที่อยู่ Ollama: `set TC_OLLAMA_URL=http://127.0.0.1:11434`
- บังคับใช้เทมเพลต (ไม่เรียก AI): เติม `--no-ai`
- โมเดลถูกสั่งให้ตอบ JSON ภาษาไทยเท่านั้น และห้ามแต่งชื่อ/ตัวเลข/วันที่ที่ไม่มีในบทถอด
- ถ้า Ollama ใช้ไม่ได้ หรือตอบไม่เป็น JSON โปรแกรมจะใช้เทมเพลตสำรองและพิมพ์เตือนชัดเจน

ข้อมูลการประชุมไม่ถูกส่งออกนอกเครื่องเมื่อใช้ Ollama local

---

## 5. สร้างไฟล์ .exe

ต้องติดตั้ง PyInstaller ก่อน (ครั้งเดียว):

```bat
py -m pip install --upgrade pyinstaller
```

แล้วรัน:

```bat
cd /d F:\LocalAI\teamchat\tools\meeting_secretary
build_exe.bat
```

ไฟล์ที่ได้: `dist\meeting-secretary.exe`

รันแบบเดียวกันกับ `py`:

```bat
dist\meeting-secretary.exe demo --transcript samples\sample-transcript.json --title "ประชุมทีม" --out-dir out
```

> `.exe` ยังต้องมี Ollama ในเครื่องถ้าต้องการสรุปด้วย AI และยังต้องมีอินเทอร์เน็ตสำหรับโหมด online
> ถ้า Windows Defender/SmartScreen เตือน ให้ตรวจไฟล์ก่อนอนุญาต (ไฟล์สร้างเองในเครื่อง)

---

## 6. โครงสร้างโฟลเดอร์

```
tools\meeting_secretary\
├─ meeting_secretary.py      โปรแกรมหลัก (ไฟล์เดียวจบ)
├─ samples\
│  └─ sample-transcript.json ตัวอย่างบทถอด 8 บรรทัด
├─ out\                       ไฟล์ผลลัพธ์ (สร้างอัตโนมัติ)
├─ build_exe.bat              สคริปต์สร้าง .exe
├─ README.md
├─ VERSION.json
└─ CHANGELOG.md
```

## 7. ความปลอดภัย

- ไม่มีรหัสผ่าน/API key ฝังในโค้ดหรือไฟล์ตัวอย่าง
- รหัสผ่านอ่านจาก env `TC_PASSWORD` หรือถามด้วย `getpass` (ไม่แสดงบนจอ)
- ไฟล์ผลลัพธ์เก็บในเครื่องและใน Google Drive ของบริษัทผ่าน TeamChat เท่านั้น
- ข้อความบนหน้าจอเป็นภาษาไทย และแจ้งข้อผิดพลาดทุกครั้ง (ไม่กลืน error)
