# PotholeScan – เว็บแอปตรวจจับหลุมบนถนน (PWA)

HTML/JS ธรรมดา ไม่ต้อง build · กล้อง + YOLO (ONNX Runtime Web: WebGPU → fallback WASM) · GPS · Accelerometer · Wake Lock · Leaflet + OSM

## สิ่งที่ต้องเตรียมเอง: โมเดล
ใส่ไฟล์โมเดลที่เทรนให้ตรวจ "หลุม" ไว้ที่ `models/pothole.onnx` (ไม่ได้แถมมาให้)

```bash
yolo export model=best.pt format=onnx imgsz=640 opset=12 simplify=True
# เครื่องเก่า: imgsz=320 แล้วตั้งขนาดภาพในแอปให้ตรงกัน
```
รองรับเอาต์พุตมาตรฐาน YOLOv8n / YOLO11n (`[1, 4+nc, N]`) ถ้าไม่มีไฟล์ แอปยังทำงานแบบเซ็นเซอร์อย่างเดียว และเลือกไฟล์ .onnx จากเครื่องได้ที่หน้าเริ่มหรือแท็บ "บันทึก"
(หมายเหตุ: Ultralytics ใช้ไลเซนส์ AGPL-3.0)

## ทดสอบจาก Windows → iPhone
```bash
python -m http.server 8080          # หรือ npx serve
cloudflared tunnel --url http://localhost:8080   # หรือ ngrok http 8080
```
เปิด URL https ที่ได้บน iPhone · ถ้าไม่มี Mac ให้เปิด `?debug=1` (ฝัง eruda ดู console บนมือถือ)

## Deploy
อัปโหลดทั้งโฟลเดอร์ขึ้น GitHub Pages / Vercel / Firebase Hosting (ต้อง HTTPS) แล้วบน iPhone: Share → Add to Home Screen เพื่อให้ถามสิทธิ์น้อยลง

## ตรงกับโน้ต 30/11/69
| โน้ต | ในแอป |
|---|---|
| เว็บแอป รันบนมือถือ | PWA + manifest + service worker |
| OpenStreetMap + Leaflet | แท็บ "แผนที่" (`app.js` → `initMap`) |
| Wake Lock ไม่ให้จอดับ | `lockScreen()` ขอใหม่เมื่อกลับมาหน้าแอป |
| ค่า G จาก accelerometer | `onMotion` ตรวจแรงสะบัด (หน่วย G) ยืนยันหลุมที่กล้องเห็น |
| ความเร็วรถสัมพันธ์กับหลุม | เกณฑ์ G สูงขึ้นตามความเร็ว · ไม่บันทึกถ้าช้ากว่าเกณฑ์ · ตำแหน่งหลุมเลื่อนไปข้างหน้า 4 ม. + ความเร็ว×0.3 วิ |
| ซูมออก หลุมเล็กลง | `radiusFor(zoom)` ใน `lib.js` |
| โมเดล YOLO | `detectOnce()` letterbox → ONNX → NMS |

## ปรับจูน (แท็บ "บันทึก")
ความมั่นใจ, FPS (เครื่องก่อน iPhone 12: 2–3 FPS + 320 px), ยืนยันกี่เฟรม, เกณฑ์ G, ความเร็วต่ำสุด (ตั้ง 0 เพื่อทดสอบบนโต๊ะ)

## ข้อจำกัด
- ต้องเปิดหน้าจอค้าง ปิดจอ/สลับแอปแล้วกล้องกับ GPS หยุด
- ข้อมูลเก็บใน localStorage ของเครื่อง ส่งออก GeoJSON/CSV ได้
- ไทล์ OSM สาธารณะเหมาะกับงานเบา ถ้าใช้จริงจังควรใช้ผู้ให้บริการไทล์ของตัวเอง
- ยังไม่ได้ทดสอบบนอุปกรณ์จริง (ทดสอบเฉพาะไวยากรณ์และตรรกะ decode/NMS/พิกัดด้วย node)
