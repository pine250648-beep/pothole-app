(() => {
'use strict';
const P = window.Pothole;
const $ = s => document.querySelector(s);
const G0 = 9.80665;

/* ---------- ตั้งค่า / ที่เก็บข้อมูล ---------- */
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const DEF = { conf: 0.4, fps: 3, size: 640, streak: 2, bump: 0.45, minSpeed: 5, modelUrl: 'models/pothole.onnx' };
const cfg = Object.assign({}, DEF, store.get('cfg', {}));
let records = store.get('records', []);
const saveCfg = () => store.set('cfg', cfg);
const saveRecords = () => store.set('records', records);

/* ---------- สถานะ ---------- */
let running = false, session = null, inputName = '', outName = '', backend = '-';
let pos = null, prevPos = null, speedKmh = null, heading = null;
let streak = 0, lastDetAt = 0, fpsEMA = 0;
let map, meMarker, layer, follow = true;
const markers = new Map();
let wakeLock = null;

const video = $('#video'), overlay = $('#overlay'), octx = overlay.getContext('2d');
const off = document.createElement('canvas'), offCtx = off.getContext('2d', { willReadFrequently: true });
let f32 = null;

/* ---------- ตรวจความพร้อมของเครื่อง ---------- */
function mark(id, ok) { const el = $(id); el.classList.add(ok ? 'ok' : 'no'); }
mark('#chk-https', window.isSecureContext);
mark('#chk-cam', !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia));
mark('#chk-gps', 'geolocation' in navigator);
mark('#chk-motion', 'DeviceMotionEvent' in window);
mark('#chk-wake', 'wakeLock' in navigator);
mark('#chk-gpu', !!navigator.gpu);
if (!window.isSecureContext) $('#start-status').textContent = 'ต้องเปิดผ่าน HTTPS เท่านั้น กล้องและ GPS จึงจะใช้งานได้';

/* ---------- Wake Lock ---------- */
async function lockScreen() {
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && running) lockScreen();
});

/* ---------- กล้อง ---------- */
async function startCamera() {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: false,
  });
  video.srcObject = stream;
  await video.play();
}

/* ---------- GPS + ความเร็ว ---------- */
function startGeo() {
  if (!('geolocation' in navigator)) return;
  navigator.geolocation.watchPosition(onPos, e => info('GPS: ' + e.message), {
    enableHighAccuracy: true, maximumAge: 1000, timeout: 15000,
  });
}
function onPos(p) {
  const c = p.coords, now = p.timestamp || Date.now();
  const cur = { lat: c.latitude, lng: c.longitude, acc: c.accuracy, t: now };
  // ความเร็ว: ใช้ค่าจาก GPS ถ้ามี ไม่งั้นคำนวณจากระยะ/เวลา
  let v = (c.speed != null && !isNaN(c.speed)) ? c.speed : null;
  if (pos) {
    const d = P.haversine(pos.lat, pos.lng, cur.lat, cur.lng), dt = (now - pos.t) / 1000;
    if (v == null && dt > 0.5 && c.accuracy < 40) v = d / dt;
    if (d >= 3) { prevPos = pos; }
  }
  if (c.heading != null && !isNaN(c.heading) && (v || 0) > 1) heading = c.heading;
  else if (prevPos && (v || 0) > 1) heading = P.bearing(prevPos.lat, prevPos.lng, cur.lat, cur.lng);
  speedKmh = v == null ? null : v * 3.6;
  pos = cur;
  $('#h-speed').textContent = speedKmh == null ? '--' : Math.round(speedKmh);
  if (map) {
    meMarker.setLatLng([cur.lat, cur.lng]);
    if (follow) map.setView([cur.lat, cur.lng], Math.max(map.getZoom(), 16), { animate: false });
  }
}

/* ---------- Accelerometer: ตรวจแรงกระแทก ---------- */
let base = null, pending = null, lastBumpAt = 0;
function onMotion(e) {
  const a = e.accelerationIncludingGravity;
  if (!a || a.x == null) return;
  const mag = Math.hypot(a.x, a.y, a.z);
  if (base == null) base = mag;
  base += (mag - base) * 0.01;                 // ค่าฐาน (แรงโน้มถ่วง) ปรับช้าๆ
  const dev = Math.abs(mag - base) / G0;       // แรงสะบัดเป็นหน่วย G
  $('#h-g').textContent = (mag / G0).toFixed(2);
  if (speedKmh == null || speedKmh < Math.max(cfg.minSpeed, 8)) return;   // จอดอยู่/ไม่มี GPS ไม่นับ
  const now = performance.now();
  if (pending) { if (dev > pending.peak) pending.peak = dev; return; }
  if (dev > P.bumpThreshold(cfg.bump, speedKmh) && now - lastBumpAt > 1500) {
    pending = { peak: dev };
    setTimeout(() => { const g = pending.peak; pending = null; lastBumpAt = performance.now(); onBump(g); }, 250);
  }
}
function onBump(g) {
  if (!pos) return;
  const now = Date.now();
  // ถ้ามีหลุมจากกล้องเมื่อไม่นานมานี้ ถือว่า "ล้อชนจริง"
  const rec = records.slice().reverse().find(r => r.src === 'camera' && !r.hit && now - r.t < 2500);
  if (rec) {
    rec.hit = true; rec.g = Math.max(rec.g || 0, +g.toFixed(2));
    rec.sev = P.severity(rec); saveRecords(); refreshMarker(rec);
    info('ยืนยันแรงกระแทก ' + g.toFixed(2) + ' G');
  } else {
    addRecord({ src: 'bump', conf: 0, g: +g.toFixed(2), hit: true }, pos.lat, pos.lng);
  }
}
async function requestMotion() {
  try {
    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
      if ((await DeviceMotionEvent.requestPermission()) !== 'granted') return false;
    }
    window.addEventListener('devicemotion', onMotion);
    return 'DeviceMotionEvent' in window;
  } catch { return false; }
}

/* ---------- โมเดล YOLO (ONNX Runtime Web) ---------- */
async function createSession(buf, eps) {
  return ort.InferenceSession.create(buf, { executionProviders: eps, graphOptimizationLevel: 'all' });
}
async function loadModelBuffer(buf) {
  ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/';
  session = null;
  if (navigator.gpu) {
    try { session = await createSession(buf, ['webgpu']); backend = 'WebGPU'; } catch (e) { console.warn('WebGPU ใช้ไม่ได้', e); }
  }
  if (!session) { session = await createSession(buf, ['wasm']); backend = 'WASM'; }
  inputName = session.inputNames[0]; outName = session.outputNames[0];
  $('#model-info').textContent = 'โมเดลพร้อม · ' + backend + ' · ' + (buf.byteLength / 1048576).toFixed(1) + ' MB';
  info('โมเดลพร้อม (' + backend + ')');
}
async function loadModelUrl() {
  const res = await fetch(cfg.modelUrl);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  await loadModelBuffer(await res.arrayBuffer());
}
async function loadModelFile(file) {
  try { await loadModelBuffer(await file.arrayBuffer()); $('#start-status').textContent = 'โหลดโมเดลแล้ว: ' + file.name; }
  catch (e) { $('#start-status').textContent = 'โหลดโมเดลไม่สำเร็จ: ' + e.message; }
}

function preprocess() {
  const S = cfg.size, vw = video.videoWidth, vh = video.videoHeight;
  const lb = P.letterbox(vw, vh, S);
  if (off.width !== S) { off.width = off.height = S; f32 = null; }
  offCtx.fillStyle = '#727272'; offCtx.fillRect(0, 0, S, S);
  offCtx.drawImage(video, lb.dx, lb.dy, lb.nw, lb.nh);
  const px = offCtx.getImageData(0, 0, S, S).data, n = S * S;
  if (!f32) f32 = new Float32Array(3 * n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    f32[i] = px[j] / 255; f32[n + i] = px[j + 1] / 255; f32[2 * n + i] = px[j + 2] / 255;
  }
  return { lb, vw, vh, S };
}

async function detectOnce() {
  if (!session || video.readyState < 2 || !video.videoWidth) return;
  const { lb, vw, vh, S } = preprocess();
  let out;
  try {
    out = await session.run({ [inputName]: new ort.Tensor('float32', f32, [1, 3, S, S]) });
  } catch (e) {
    const m = /Expected:\s*(\d+)/.exec(String(e.message || e));     // โมเดลล็อกขนาด: ปรับตามอัตโนมัติ
    if (m && +m[1] !== cfg.size) { cfg.size = +m[1]; $('#s-size').value = cfg.size; saveCfg(); info('ปรับขนาดภาพเป็น ' + cfg.size); return; }
    throw e;
  }
  const t = out[outName];
  const raw = P.decodeYolo(t.data, t.dims, cfg.conf);
  const dets = P.nms(raw, 0.45).map(b => P.unletterbox(b, lb, vw, vh));
  drawDets(dets, vw, vh);

  if (dets.length) { streak++; lastDetAt = Date.now(); } else streak = 0;
  if (streak >= cfg.streak) onDetected(dets.reduce((a, b) => (b.score > a.score ? b : a)), vw, vh);
}

function drawDets(dets, vw, vh) {
  if (overlay.width !== vw) { overlay.width = vw; overlay.height = vh; }
  octx.clearRect(0, 0, vw, vh);
  octx.lineWidth = Math.max(3, vw / 220);
  octx.font = Math.round(Math.max(14, vw / 45)) + 'px sans-serif';
  for (const d of dets) {
    octx.strokeStyle = '#ff453a'; octx.strokeRect(d.x1, d.y1, d.x2 - d.x1, d.y2 - d.y1);
    const label = 'หลุม ' + Math.round(d.score * 100) + '%';
    octx.fillStyle = '#ff453a'; octx.fillRect(d.x1, Math.max(0, d.y1 - 22), octx.measureText(label).width + 10, 22);
    octx.fillStyle = '#fff'; octx.fillText(label, d.x1 + 5, Math.max(16, d.y1 - 6));
  }
}

function onDetected(best, vw, vh) {
  if (!pos) { info('พบหลุม แต่ยังไม่มีสัญญาณ GPS'); return; }
  if (speedKmh != null && speedKmh < cfg.minSpeed) return;
  // หลุมอยู่ข้างหน้ารถ: ยิ่งเร็วยิ่งไกล (ชดเชยความหน่วงการประมวลผล)
  const ahead = 4 + ((speedKmh || 0) / 3.6) * 0.3;
  const loc = heading != null ? P.destination(pos.lat, pos.lng, heading, ahead) : { lat: pos.lat, lng: pos.lng };
  const now = Date.now();
  const dup = records.find(r => now - r.t < 30000 && P.haversine(r.lat, r.lng, loc.lat, loc.lng) < 8);
  const area = ((best.x2 - best.x1) * (best.y2 - best.y1)) / (vw * vh);
  if (dup) { if (best.score > dup.conf) { dup.conf = +best.score.toFixed(2); saveRecords(); } return; }
  addRecord({ src: 'camera', conf: +best.score.toFixed(2), area: +area.toFixed(3), hit: false }, loc.lat, loc.lng);
  const f = $('#flash'); f.classList.add('show'); setTimeout(() => f.classList.remove('show'), 900);
}

async function loop() {
  if (!running) return;
  const t0 = performance.now();
  try { await detectOnce(); } catch (e) { info('ตรวจจับผิดพลาด: ' + (e.message || e)); console.error(e); }
  const dt = performance.now() - t0;
  if (session) { fpsEMA = fpsEMA ? fpsEMA * 0.8 + (1000 / Math.max(dt, 1)) * 0.2 : 1000 / Math.max(dt, 1); $('#h-fps').textContent = Math.min(fpsEMA, cfg.fps).toFixed(1); }
  setTimeout(loop, Math.max(0, 1000 / cfg.fps - dt));
}

/* ---------- บันทึกหลุม + แผนที่ ---------- */
function addRecord(r, lat, lng) {
  const rec = Object.assign({
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    t: Date.now(), lat: +lat.toFixed(6), lng: +lng.toFixed(6),
    speed: speedKmh == null ? null : Math.round(speedKmh), g: 0,
  }, r);
  rec.sev = P.severity(rec);
  records.push(rec); saveRecords(); addMarker(rec); updateCount();
  return rec;
}
const SEV_COLOR = { 1: '#ffd60a', 2: '#ff9f0a', 3: '#ff453a' };
function popupHtml(r) {
  const d = new Date(r.t).toLocaleString('th-TH');
  return '<b>' + (r.src === 'camera' ? 'ตรวจจากกล้อง' : r.src === 'bump' ? 'ตรวจจากแรงกระแทก' : 'ทดสอบ') + '</b><br>' + d +
    '<br>ระดับ ' + r.sev + ' · ความเร็ว ' + (r.speed == null ? '-' : r.speed + ' กม./ชม.') +
    (r.conf ? '<br>ความมั่นใจ ' + Math.round(r.conf * 100) + '%' : '') + (r.g ? '<br>แรงกระแทก ' + r.g + ' G' : '') +
    (r.hit && r.src === 'camera' ? '<br>ล้อชนจริง' : '');
}
function addMarker(r) {
  if (!map) return;
  const m = L.circleMarker([r.lat, r.lng], {
    radius: P.radiusFor(map.getZoom(), r.sev), color: '#fff', weight: 1.5,
    fillColor: SEV_COLOR[r.sev], fillOpacity: 0.9,
  }).bindPopup(() => popupHtml(r)).addTo(layer);
  markers.set(r.id, m);
}
function refreshMarker(r) {
  const m = markers.get(r.id);
  if (m) { m.setStyle({ fillColor: SEV_COLOR[r.sev] }); m.setRadius(P.radiusFor(map.getZoom(), r.sev)); }
}
function initMap() {
  if (map) return;
  map = L.map('map', { zoomControl: false }).setView(pos ? [pos.lat, pos.lng] : [13.75, 100.5], pos ? 16 : 6);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '© OpenStreetMap contributors',
  }).addTo(map);
  layer = L.layerGroup().addTo(map);
  meMarker = L.circleMarker(pos ? [pos.lat, pos.lng] : [13.75, 100.5], {
    radius: 8, color: '#fff', weight: 2, fillColor: '#0a84ff', fillOpacity: 1,
  }).addTo(map);
  records.forEach(addMarker);
  // ซูมออก -> หมุดเล็กลง
  map.on('zoomend', () => { const z = map.getZoom(); records.forEach(r => { const m = markers.get(r.id); if (m) m.setRadius(P.radiusFor(z, r.sev)); }); });
  map.on('dragstart', () => { follow = false; $('#btn-follow').classList.remove('on'); });
}
$('#btn-follow').onclick = () => {
  follow = !follow; $('#btn-follow').classList.toggle('on', follow);
  if (follow && pos) map.setView([pos.lat, pos.lng], Math.max(map.getZoom(), 16));
};

/* ---------- UI ---------- */
function info(msg) { $('#h-info').textContent = msg; }
function updateCount() { $('#h-count').textContent = records.length; $('#log-count').textContent = '(' + records.length + ')'; }
document.querySelectorAll('nav button').forEach(b => b.onclick = () => show(b.dataset.view));
function show(v) {
  document.querySelectorAll('.view').forEach(s => s.classList.toggle('off', s.id !== 'view-' + v));
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('active', b.dataset.view === v));
  if (v === 'map' && map) setTimeout(() => map.invalidateSize(), 60);
  if (v === 'log') renderLog();
}
function renderLog() {
  updateCount();
  const ul = $('#log-list'); ul.innerHTML = '';
  records.slice().reverse().slice(0, 200).forEach(r => {
    const li = document.createElement('li');
    li.innerHTML = '<span class="dot sev' + r.sev + '"></span><div><b>' +
      (r.src === 'camera' ? 'กล้อง' : r.src === 'bump' ? 'กระแทก' : 'ทดสอบ') + '</b> · ระดับ ' + r.sev +
      '<small>' + new Date(r.t).toLocaleString('th-TH') + ' · ' + r.lat + ', ' + r.lng + '</small></div>';
    li.onclick = () => { show('map'); follow = false; $('#btn-follow').classList.remove('on'); map.setView([r.lat, r.lng], 18); const m = markers.get(r.id); if (m) m.openPopup(); };
    ul.appendChild(li);
  });
}
function bindRange(id, key, fmt) {
  const el = $('#s-' + id), out = $('#o-' + id);
  el.value = cfg[key]; if (out) out.textContent = fmt ? fmt(cfg[key]) : cfg[key];
  el.oninput = () => { cfg[key] = +el.value; if (out) out.textContent = fmt ? fmt(cfg[key]) : cfg[key]; saveCfg(); };
}
bindRange('conf', 'conf', v => Math.round(v * 100) + '%');
bindRange('fps', 'fps'); bindRange('streak', 'streak');
bindRange('bump', 'bump', v => v.toFixed(2)); bindRange('minspeed', 'minSpeed');
$('#s-size').value = cfg.size; $('#s-size').onchange = e => { cfg.size = +e.target.value; saveCfg(); };

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
$('#btn-geojson').onclick = () => download('potholes.geojson', JSON.stringify({
  type: 'FeatureCollection',
  features: records.map(r => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [r.lng, r.lat] },
    properties: { id: r.id, time: new Date(r.t).toISOString(), src: r.src, severity: r.sev, conf: r.conf, g: r.g, speed_kmh: r.speed, hit: r.hit } })),
}), 'application/geo+json');
$('#btn-csv').onclick = () => download('potholes.csv',
  'id,time,lat,lng,src,severity,conf,g,speed_kmh,hit\n' +
  records.map(r => [r.id, new Date(r.t).toISOString(), r.lat, r.lng, r.src, r.sev, r.conf, r.g, r.speed ?? '', r.hit].join(',')).join('\n'), 'text/csv');
$('#btn-clear').onclick = () => {
  if (!records.length || !window.confirm('ลบบันทึกหลุมทั้งหมด?')) return;
  records = []; saveRecords(); layer && layer.clearLayers(); markers.clear(); renderLog();
};
$('#btn-test').onclick = () => {
  const c = pos || (map ? map.getCenter() : { lat: 13.75, lng: 100.5 });
  addRecord({ src: 'test', conf: 0.9, hit: false, area: 0.05 }, c.lat + (Math.random() - 0.5) * 0.002, (c.lng || 0) + (Math.random() - 0.5) * 0.002);
  renderLog();
};
$('#file-model').onchange = e => e.target.files[0] && loadModelFile(e.target.files[0]);
$('#file-model-start').onchange = e => e.target.files[0] && loadModelFile(e.target.files[0]);

/* ---------- ปุ่มเริ่ม ---------- */
$('#btn-start').onclick = async () => {
  const st = $('#start-status'); $('#btn-start').disabled = true;
  try {
    const motion = requestMotion();         // ต้องเรียกใน gesture ของผู้ใช้ (iOS)
    lockScreen();
    const ok = await motion;
    st.textContent = ok ? 'ขอสิทธิ์กล้อง…' : 'ไม่ได้สิทธิ์เซ็นเซอร์ความเคลื่อนไหว (ใช้กล้องอย่างเดียว)\nขอสิทธิ์กล้อง…';
    await startCamera();
    startGeo(); initMap();
    if (!session) {
      st.textContent += '\nโหลดโมเดล…';
      try { await loadModelUrl(); }
      catch (e) { info('ไม่พบ ' + cfg.modelUrl + ' – ทำงานโหมดเซนเซอร์อย่างเดียว (เลือกไฟล์โมเดลได้ที่แท็บ บันทึก)'); $('#model-info').textContent = 'ยังไม่ได้โหลดโมเดล'; }
    }
    $('#start').classList.add('hide');
    running = true; updateCount(); loop();
  } catch (e) {
    st.textContent = 'เริ่มไม่ได้: ' + (e.message || e); $('#btn-start').disabled = false;
  }
};
updateCount();
})();
