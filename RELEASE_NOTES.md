เล่น GTA VI บน Xbox หรือ PlayStation 5 ผ่าน Remote Play ด้วยคีย์บอร์ดและเมาส์ โดยแปลงเป็นจอยเสมือน

## ดาวน์โหลด

| เครื่อง | ไฟล์ |
|---|---|
| Mac ชิป Apple | `PadBridge-3.0.0-mac-arm64.dmg` |
| Windows 64-bit | `PadBridge-3.0.0-win-x64.exe` |
| Linux 64-bit | ไฟล์ `.AppImage` (บน Ubuntu รุ่นใหม่ต้องมี FUSE 2: `sudo apt install libfuse2t64`) |

แอปยังไม่ได้เซ็นใบรับรอง ครั้งแรกระบบจะเตือน: บน Mac ไปที่ System Settings > Privacy & Security แล้วกด Open Anyway ส่วน Windows กด More info > Run anyway

## ใหม่ในรุ่นถัดไป

- **ติดตั้งตัวเชื่อม PlayStation จากในแอปได้แล้ว บน Windows** ที่หน้าแรกเลือก **PlayStation** แล้วกด **ติดตั้งตัวเชื่อม** แอปโหลดไฟล์ 99 MB แล้วติดตั้งให้เอง เดิมต้องให้ GitHub build ด้วยบัญชีของตัวเองแล้วแตกไฟล์เอง ใครติดตั้งตัวเชื่อมไว้แล้วใช้ต่อได้เลย และใครเล่นกับ Xbox อย่างเดียวไม่ต้องทำอะไร
- **ตัวเชื่อมคือ chiaki-ng ซึ่งไม่ใช่ของ Sony** การใช้กับบัญชี PSN อาจขัดกับข้อตกลงของ Sony ผู้เล่นตัดสินใจและรับความเสี่ยงเอง
- **บน Mac ยังต้อง build ตัวเชื่อมเองหนึ่งครั้ง** ขั้นตอนอยู่ใน [README](https://github.com/avetavos/padbridge#playstation-mac-กับ-windows)

ไฟล์ `PlayStation-connector-source-code.tar` ในหน้านี้คือซอร์สของโปรแกรมในตัวเชื่อม ตามสัญญาอนุญาตของมัน ผู้เล่นไม่ต้องโหลด
