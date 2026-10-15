# Give & Take — Admin

เว็บหลังบ้านของแอป Give & Take (React + Vite + Tailwind v4 + Firebase)

## เริ่มใช้งาน

```bash
npm install
cp .env.example .env.local   # ใส่ค่า Firebase web config ของโปรเจกต์
npm run dev
```

ค่าใน `.env.local` ดูได้จาก Firebase console › Project settings › Your apps (Web)
ไฟล์นี้ไม่ถูกเก็บใน git

## สิทธิ์เข้าใช้งาน

ล็อกอินได้เฉพาะบัญชีที่ `users/{uid}.role == 'admin'` (ใช้เงื่อนไขเดียวกับ `firestore.rules` ของแอป)

## หน้า

| หน้า | ใช้ทำอะไร |
|---|---|
| ภาพรวม | สถิติ, ประกาศและธุรกรรมล่าสุด |
| รายงานจากผู้ใช้ | ตรวจรายงาน (พร้อมหลักฐาน) แล้วยกเลิก / ระงับประกาศ / ระงับบัญชี |
| ผู้ใช้ | ดูโปรไฟล์ สิ่งของ รีวิว, ยืนยันตัวตน, ระงับบัญชี (3/7/30 วัน หรือถาวร) |
| สิ่งของ | ตรวจและระงับประกาศ |
| ประวัติการจัดการ | ทุกการกระทำของผู้ดูแล (จาก `admin_actions`) |

การระงับ/ปลดระงับ/ยกเลิกรายงานทั้งหมดทำผ่าน Cloud Function `adminModerate`
(อยู่ในโปรเจกต์แอป `functions/reports.js`) ซึ่งบันทึกประวัติและแจ้งเตือนผู้เกี่ยวข้องให้

## คำสั่ง

- `npm run dev` — เปิดเซิร์ฟเวอร์สำหรับพัฒนา
- `npm run build` — build สำหรับ deploy
- `npm run lint` — ตรวจโค้ด
