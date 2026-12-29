# แสดงพื้นที่ใน GTA VI ด้วย Xbox Presence

ถ้าใช้ [Xbox ใน Home Assistant](https://www.home-assistant.io/integrations/xbox/) อยู่แล้ว คุณเปิดข้อมูลเสริมในหน้ารายละเอียด **F6** ได้ ฟีเจอร์นี้ปิดไว้โดยค่าเริ่มต้น

Home Assistant อัปเดต Presence ทุก 30 วินาที ข้อมูลจึงอาจช้ากว่าภาพเกม และไม่ได้บอกว่าตัวละครกำลังเดินหรือขับรถ PadBridge ใช้ข้อมูลนี้เพื่อแสดงผลเท่านั้น ไม่มีผลกับปุ่ม W หรือการสลับโหมด

## เปิดใช้ใน macOS จากโฟลเดอร์โปรเจกต์

1. ใน Home Assistant เปิด **Settings → Devices & services → Xbox** เลือกบัญชีของคุณ แล้วดูรหัสเอนทิตีของ **Now playing**, **Status** และ **In game** ถ้ามี ให้ใช้บัญชีเดียวกันทั้งหมด
2. สร้าง [Long-lived access token](https://contributors.home-assistant.io/core/internals/auth-api/#long-lived-access-tokens) ใน **Profile → Security** ของ Home Assistant ใช้บัญชีที่มีสิทธิ์เท่าที่จำเป็น เก็บโทเคนไว้เป็นความลับ อย่าใส่ในโค้ด โปรไฟล์ หรือแชต
3. ปิด PadBridge แล้วเปิด Terminal ด้วย zsh เปลี่ยน URL และรหัสเอนทิตีในตัวอย่างให้ตรงกับเครื่องของคุณ ถ้าไม่มี **In game** ให้ลบบรรทัด `PADBRIDGE_HA_INGAME` ออก วางโทเคนเมื่อ Terminal ถาม ตัวอักษรจะไม่แสดงขณะพิมพ์

```zsh
(
  export PADBRIDGE_HA_URL=https://ha.example.com
  export PADBRIDGE_HA_TITLE=sensor.me_now_playing
  export PADBRIDGE_HA_STATUS=sensor.me_status
  export PADBRIDGE_HA_INGAME=binary_sensor.me_in_game
  read -rs 'PADBRIDGE_HA_TOKEN?Home Assistant token > ' || exit 1
  echo
  export PADBRIDGE_HA_TOKEN
  npm start
)
```

ใช้ URL หลักของ Home Assistant ที่คุณเชื่อถือ เช่น `https://ha.example.com:8123` โดยไม่ใส่พาธหรือข้อมูลล็อกอิน โปรแกรมไม่ตามลิงก์เปลี่ยนเส้นทาง และอนุญาต HTTP เฉพาะ `localhost`, `127.0.0.1` และ `[::1]` บนเครื่องเดียวกัน

## ตรวจผล

เข้า GTA VI ผ่าน Remote Play เปิดการควบคุมด้วย F8 แล้วกด F6 จนเห็นรายละเอียด ถ้า [Xbox แสดงสถานะ](https://leonidanotebook.com/harness/) ว่า `Grand Theft Auto VI - Exploring Key Lento` จะเห็น `Key Lento` เมื่อยืนยันเกมได้แต่ไม่รู้จักพื้นที่หรือภาษาที่ใช้ จะแสดงเพียง `GTA VI`

ถ้าไม่เห็นข้อมูล ให้ตรวจค่า **Now playing** กับ **Status** ใน Home Assistant ถ้าระบุ **In game** ค่าต้องเป็น `on` ด้วย เมื่อออฟไลน์ อ่านข้อมูลไม่ได้ หรือรอนานเกิน 3 วินาที แอปจะข้ามข้อมูลรอบนั้น

PadBridge อ่านเฉพาะเอนทิตีที่ระบุผ่าน [Home Assistant REST API](https://contributors.home-assistant.io/core/internals/rest-api/#get-apistatesentity_id) และส่งไปยังหน้าต่างเกมเฉพาะชื่อเกมหรือชื่อพื้นที่ที่รองรับ ตัวอย่างข้างต้นตั้งค่าเฉพาะการเปิดแอปครั้งนี้ เปิดด้วย `npm start` ตามปกติเพื่อปิดฟีเจอร์ และเพิกถอนโทเคนใน Home Assistant เมื่อเลิกใช้
