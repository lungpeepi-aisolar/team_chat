@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ============================================
echo  สร้างไฟล์ .exe สำหรับ "เลขาที่ประชุม"
echo ============================================

where py >nul 2>&1
if errorlevel 1 (
  echo [ผิดพลาด] ไม่พบคำสั่ง py ในเครื่องนี้
  echo กรุณาติดตั้ง Python 3.11 ขึ้นไป แล้วเลือก "Add python.exe to PATH"
  echo ดาวน์โหลด: https://www.python.org/downloads/windows/
  exit /b 1
)

py -c "import PyInstaller" >nul 2>&1
if errorlevel 1 (
  echo [ผิดพลาด] ยังไม่ได้ติดตั้ง PyInstaller
  echo ติดตั้งด้วยคำสั่ง:
  echo     py -m pip install --upgrade pyinstaller
  echo แล้วรัน build_exe.bat ใหม่
  exit /b 1
)

py -c "import docx, reportlab, requests" >nul 2>&1
if errorlevel 1 (
  echo [ผิดพลาด] ยังขาดไลบรารีที่โปรแกรมต้องใช้
  echo ติดตั้งด้วยคำสั่ง:
  echo     py -m pip install python-docx reportlab requests
  exit /b 1
)

if not exist "meeting_secretary.py" (
  echo [ผิดพลาด] ไม่พบไฟล์ meeting_secretary.py ในโฟลเดอร์นี้
  exit /b 1
)

echo.
echo กำลังสร้าง .exe ด้วย PyInstaller (อาจใช้เวลา 1-2 นาที) ...
py -m PyInstaller --noconfirm --onefile --name meeting-secretary meeting_secretary.py
if errorlevel 1 (
  echo.
  echo [ผิดพลาด] PyInstaller สร้างไฟล์ไม่สำเร็จ — ดูข้อความด้านบน
  exit /b 1
)

if not exist "dist\meeting-secretary.exe" (
  echo [ผิดพลาด] ไม่พบ dist\meeting-secretary.exe หลังสร้างเสร็จ
  exit /b 1
)

echo.
echo ✓ สร้างเสร็จ: %CD%\dist\meeting-secretary.exe
echo ทดลองรัน:
echo     dist\meeting-secretary.exe demo --transcript samples\sample-transcript.json --title "ประชุมทีม" --out-dir out
echo.
endlocal
