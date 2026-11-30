/* ฟังก์ชันล้วน (ไม่แตะ DOM) – ใช้ทั้งในเบราว์เซอร์และทดสอบด้วย node */
(function (root) {
  const R = 6371000;
  const toRad = d => (d * Math.PI) / 180;
  const toDeg = r => (r * 180) / Math.PI;

  function haversine(lat1, lng1, lat2, lng2) {
    const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  function bearing(lat1, lng1, lat2, lng2) {
    const y = Math.sin(toRad(lng2 - lng1)) * Math.cos(toRad(lat2));
    const x = Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
      Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lng2 - lng1));
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
  }

  function destination(lat, lng, brgDeg, dist) {
    const b = toRad(brgDeg), d = dist / R, p1 = toRad(lat), l1 = toRad(lng);
    const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
    const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1),
      Math.cos(d) - Math.sin(p1) * Math.sin(p2));
    return { lat: toDeg(p2), lng: ((toDeg(l2) + 540) % 360) - 180 };
  }

  function iou(a, b) {
    const x1 = Math.max(a.x1, b.x1), y1 = Math.max(a.y1, b.y1);
    const x2 = Math.min(a.x2, b.x2), y2 = Math.min(a.y2, b.y2);
    const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    const ua = (a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter;
    return ua <= 0 ? 0 : inter / ua;
  }

  function nms(boxes, thr) {
    const sorted = boxes.slice().sort((a, b) => b.score - a.score);
    const keep = [];
    for (const b of sorted) {
      if (keep.every(k => k.cls !== b.cls || iou(k, b) < thr)) keep.push(b);
    }
    return keep;
  }

  /**
   * ถอดผลลัพธ์ YOLOv8/YOLO11 แบบมาตรฐาน
   * dims = [1, 4+nc, N] (ปกติ) หรือ [1, N, 4+nc] (transposed)
   * คืนกล่องในพิกัดพิกเซลของภาพ input (xyxy)
   */
  function decodeYolo(data, dims, confThr) {
    if (dims.length !== 3) throw new Error('รูปแบบเอาต์พุตไม่รองรับ: [' + dims + ']');
    let C, N, get;
    if (dims[1] < dims[2]) { C = dims[1]; N = dims[2]; get = (i, c) => data[c * N + i]; }
    else { N = dims[1]; C = dims[2]; get = (i, c) => data[i * C + c]; }
    const nc = C - 4;
    if (nc < 1) throw new Error('เอาต์พุตไม่ใช่โมเดลตรวจจับวัตถุ');
    const out = [];
    for (let i = 0; i < N; i++) {
      let best = 0, cls = 0;
      for (let c = 0; c < nc; c++) {
        const s = get(i, 4 + c);
        if (s > best) { best = s; cls = c; }
      }
      if (best < confThr) continue;
      const cx = get(i, 0), cy = get(i, 1), w = get(i, 2), h = get(i, 3);
      out.push({ x1: cx - w / 2, y1: cy - h / 2, x2: cx + w / 2, y2: cy + h / 2, score: best, cls });
    }
    return out;
  }

  /** แปลงกล่องจากพิกัด input (letterbox) กลับเป็นพิกัดวิดีโอ */
  function unletterbox(b, lb, vw, vh) {
    const f = v => v;
    const x1 = Math.min(vw, Math.max(0, (f(b.x1) - lb.dx) / lb.scale));
    const y1 = Math.min(vh, Math.max(0, (f(b.y1) - lb.dy) / lb.scale));
    const x2 = Math.min(vw, Math.max(0, (f(b.x2) - lb.dx) / lb.scale));
    const y2 = Math.min(vh, Math.max(0, (f(b.y2) - lb.dy) / lb.scale));
    return Object.assign({}, b, { x1, y1, x2, y2 });
  }

  function letterbox(vw, vh, S) {
    const scale = Math.min(S / vw, S / vh);
    const nw = Math.round(vw * scale), nh = Math.round(vh * scale);
    return { scale, nw, nh, dx: (S - nw) >> 1, dy: (S - nh) >> 1 };
  }

  /** ระดับความรุนแรง 1-3 */
  function severity(o) {
    const area = o.area || 0, g = o.g || 0;
    if (o.src === 'bump' && !o.hit) return g > 0.8 ? 3 : g > 0.55 ? 2 : 1;
    let s = area > 0.08 ? 3 : area > 0.03 ? 2 : 1;
    if (o.hit) s = Math.max(s, g > 0.7 ? 3 : 2);
    return s;
  }

  /** รัศมีหมุดตามระดับซูม: ซูมออก -> เล็กลง */
  function radiusFor(zoom, sev) {
    const base = Math.min(16, Math.max(2, 1.2 * (zoom - 9) + 3));
    return Math.max(2, base * (0.8 + 0.15 * (sev || 1)));
  }

  /** เกณฑ์ตรวจแรงกระแทก: ยิ่งเร็ว ยิ่งต้องแรงกว่าจึงนับ */
  function bumpThreshold(baseG, speedKmh) {
    const k = Math.min(1.6, Math.max(0.7, (speedKmh || 0) / 30));
    return baseG * k;
  }

  const api = { haversine, bearing, destination, iou, nms, decodeYolo, letterbox, unletterbox, severity, radiusFor, bumpThreshold };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Pothole = api;
})(typeof window !== 'undefined' ? window : globalThis);
