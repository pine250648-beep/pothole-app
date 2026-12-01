const sb = supabase.createClient(CFG.URL, CFG.KEY);
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const COL = { high: '#ff2d55', medium: '#ffc400', low: '#34c759' };
const LBL = { high: 'รุนแรง', medium: 'ปานกลาง', low: 'น้อย' };
const ST = { pending: 'รอตรวจสอบ', repairing: 'กำลังซ่อม', repaired: 'ซ่อมแล้ว' };
const INFO = {
  about: ['เกี่ยวกับแอป', '<p>ระบบตรวจจับและรายงานหลุมบนถนน ช่วยให้ผู้ใช้งานถ่ายภาพ ปักพิกัด GPS และใช้ AI ประเมินระดับความรุนแรงเบื้องต้น เพื่อติดตามสถานะการซ่อมแซมบนแผนที่</p>'],
  contact: ['ติดต่อเรา', '<p>หากพบปัญหาการใช้งานหรือต้องการประสานงานข้อมูลหลุมถนน สามารถติดต่อผู้ดูแลระบบได้ที่อีเมลหรือช่องทางของหน่วยงานคุณ</p>'],
  privacy: ['นโยบายความเป็นส่วนตัว', '<p>แอปเก็บเฉพาะอีเมลบัญชีผู้ใช้ รูปภาพหลุมถนน และพิกัด GPS ที่คุณกดส่งรายงานเท่านั้น เพื่อนำไปแสดงผลบนแผนที่และติดตามการซ่อมแซม</p>']
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let user = null, rows = [], map, layer, markers = new Map(), pickMap, pickMarker;
let curView = 'start', mode = 'login', filter = 'all', days = 0;
let pos = null, photo = null, previewUrl = null, recovering = false;

async function go(v) {
  curView = v;
  $$('.view').forEach(e => e.hidden = e.id !== 'v-' + v);
  $('#nav').hidden = !['map', 'data', 'stats', 'profile'].includes(v);
  $$('#nav [data-v]').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  if (v === 'map') initMap();
  if (v === 'report') startReport();
  if (v === 'profile') $('#pEmail').textContent = user?.email || '';
  if (['map', 'data', 'stats'].includes(v)) { await load(); draw(v); }
}

async function load() {
  const { data, error } = await sb.from('potholes').select('*').order('created_at', { ascending: false });
  if (error) {
    if (curView === 'data') $('#list').innerHTML = `<p class="empty">โหลดข้อมูลไม่สำเร็จ: ${esc(error.message)}</p>`;
    return;
  }
  rows = data || [];
}

function draw(v) {
  if (v === 'map') {
    layer.clearLayers();
    markers.clear();
    rows.forEach(r => {
      const m = L.circleMarker([r.lat, r.lng], { radius: 9, color: '#fff', weight: 2, fillColor: COL[r.severity], fillOpacity: 1 })
        .bindPopup(
          `<b>${esc(r.name)}</b><br>${LBL[r.severity]} · ${ST[r.status]}` +
          `<img class="pop-img" src="${esc(r.photo_url)}" alt="รูปหลุม">` +
          `<div class="pop-act"><button type="button" data-detail="${esc(r.id)}">รายละเอียด</button>` +
          `<a href="https://www.google.com/maps?q=${r.lat},${r.lng}" target="_blank" rel="noopener">นำทาง</a></div>`
        ).addTo(layer);
      markers.set(r.id, m);
    });
  }
  if (v === 'data') {
    const f = rows.filter(r => filter === 'all' || r.status === filter);
    $('#list').innerHTML = f.length ? f.map(r =>
      `<button type="button" class="card" data-detail="${esc(r.id)}">` +
      `<img src="${esc(r.photo_url)}" alt="รูปหลุม">` +
      `<div><b>${esc(r.name)}</b><br><i class="dot" style="background:${COL[r.severity]}"></i>${LBL[r.severity]} · ${ST[r.status]}<br>` +
      `วันที่ ${new Date(r.created_at).toLocaleDateString('th-TH')}</div></button>`
    ).join('') : '<p class="empty">ยังไม่มีรายการ กดปุ่ม "แจ้งหลุม" ในหน้าแผนที่เพื่อเพิ่ม</p>';
  }
  if (v === 'stats') {
    const lim = days ? Date.now() - days * 864e5 : 0;
    const f = rows.filter(r => new Date(r.created_at) >= lim);
    const maxSev = Math.max(1, ...['high', 'medium', 'low'].map(s => f.filter(r => r.severity === s).length));
    const maxSt = Math.max(1, ...['pending', 'repairing', 'repaired'].map(s => f.filter(r => r.status === s).length));
    const bar = (label, n, max) => `<div class="bar"><span>${label}</span><div style="width:${n / max * 100}%"></div><b>${n}</b></div>`;
    $('#chart').innerHTML =
      `<div>แจ้งทั้งหมด <b>${f.length}</b> รายการ</div>` +
      ['high', 'medium', 'low'].map(s => bar(LBL[s], f.filter(r => r.severity === s).length, maxSev)).join('') +
      `<h4>แยกตามสถานะการซ่อม</h4>` +
      ['pending', 'repairing', 'repaired'].map(s => bar(ST[s], f.filter(r => r.status === s).length, maxSt)).join('');
  }
}

function initMap() {
  if (!map) {
    map = L.map('map').setView([15.3, 101], 6);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
    layer = L.layerGroup().addTo(map);
    navigator.geolocation?.getCurrentPosition(p => map.setView([p.coords.latitude, p.coords.longitude], 15));
  }
  setTimeout(() => map.invalidateSize(), 50);
}

$('#locBtn').onclick = () => {
  if (!navigator.geolocation) return alert('อุปกรณ์นี้ไม่รองรับ GPS');
  navigator.geolocation.getCurrentPosition(
    p => map.setView([p.coords.latitude, p.coords.longitude], 16),
    () => alert('ไม่สามารถเข้าถึงตำแหน่งปัจจุบันได้ กรุณาอนุญาต GPS'),
    { enableHighAccuracy: true }
  );
};

$('#searchForm').onsubmit = async e => {
  e.preventDefault();
  const q = $('#q').value.trim(); if (!q) return;
  try {
    const r = await (await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&q=' + encodeURIComponent(q))).json();
    if (r[0]) map.setView([+r[0].lat, +r[0].lon], 16); else alert('ไม่พบสถานที่นี้');
  } catch { alert('ค้นหาไม่สำเร็จ ตรวจสอบอินเทอร์เน็ต'); }
};

// ---- modal & detail ----
function showModal(title, html) {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = html;
  $('#modal').hidden = false;
}
function closeModal() { $('#modal').hidden = true; }
$('#modalClose').onclick = closeModal;
$('#modal').onclick = e => { if (e.target === $('#modal')) closeModal(); };

function openDetail(id) {
  const r = rows.find(x => x.id === id);
  if (!r) return;
  const isOwner = user && r.user_id === user.id;
  const ownerBox = isOwner ? `
    <div class="m-owner">
      <label>อัปเดตสถานะการซ่อม</label>
      <select id="mStatus">
        <option value="pending"${r.status === 'pending' ? ' selected' : ''}>รอตรวจสอบ</option>
        <option value="repairing"${r.status === 'repairing' ? ' selected' : ''}>กำลังซ่อม</option>
        <option value="repaired"${r.status === 'repaired' ? ' selected' : ''}>ซ่อมแล้ว</option>
      </select>
      <button type="button" class="go" id="mSave">บันทึกสถานะ</button>
      <button type="button" class="danger" id="mDel">ลบรายการนี้</button>
      <p id="mMsg" class="msg"></p>
    </div>` : '';

  showModal(r.name, `
    <img class="m-img" src="${esc(r.photo_url)}" alt="รูปหลุม">
    <div>
      <b>ความรุนแรง:</b> ${LBL[r.severity]} · <b>สถานะ:</b> ${ST[r.status]}<br>
      <b>วันที่แจ้ง:</b> ${new Date(r.created_at).toLocaleString('th-TH')}<br>
      <b>พิกัด:</b> ${r.lat.toFixed(5)}, ${r.lng.toFixed(5)}
    </div>
    <div class="m-row">
      <button type="button" class="go" id="mFocus">ดูบนแผนที่</button>
      <a href="https://www.google.com/maps?q=${r.lat},${r.lng}" target="_blank" rel="noopener">เปิด Google Maps</a>
    </div>
    ${ownerBox}
  `);

  $('#mFocus').onclick = async () => {
    closeModal();
    await go('map');
    map.setView([r.lat, r.lng], 17);
    markers.get(r.id)?.openPopup();
  };

  if (isOwner) {
    $('#mSave').onclick = async () => {
      const status = $('#mStatus').value, msg = $('#mMsg');
      $('#mSave').disabled = true; msg.className = 'msg'; msg.textContent = 'กำลังบันทึก…';
      const { error } = await sb.from('potholes').update({ status }).eq('id', r.id);
      $('#mSave').disabled = false;
      if (error) { msg.className = 'msg err'; msg.textContent = 'บันทึกไม่สำเร็จ: ' + error.message; return; }
      await load(); draw(curView); closeModal();
    };
    $('#mDel').onclick = async () => {
      if (!confirm('ยืนยันการลบรายการหลุมนี้?')) return;
      const msg = $('#mMsg');
      $('#mDel').disabled = true; msg.className = 'msg'; msg.textContent = 'กำลังลบ…';
      const { error } = await sb.from('potholes').delete().eq('id', r.id);
      if (error) { $('#mDel').disabled = false; msg.className = 'msg err'; msg.textContent = 'ลบไม่สำเร็จ: ' + error.message; return; }
      const p = r.photo_url.split('/pothole-photos/')[1];
      if (p) await sb.storage.from('pothole-photos').remove([decodeURIComponent(p)]);
      await load(); draw(curView); closeModal();
    };
  }
}

// ---- auth ----
const setMode = m => {
  mode = m;
  $('#tLogin').classList.toggle('on', m === 'login');
  $('#tSign').classList.toggle('on', m === 'signup');
  $('#authBtn').textContent = m === 'login' ? 'เข้าสู่ระบบ' : 'สมัครสมาชิก';
  $('#authMsg').textContent = '';
};
$('#tLogin').onclick = () => setMode('login');
$('#tSign').onclick = () => setMode('signup');

$('#authForm').onsubmit = async e => {
  e.preventDefault();
  const email = $('#email').value.trim(), password = $('#pass').value, msg = $('#authMsg');
  if (mode === 'signup' && password.length < 6) {
    msg.className = 'msg err'; msg.textContent = 'รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร'; return;
  }
  $('#authBtn').disabled = true; msg.className = 'msg'; msg.textContent = 'กำลังดำเนินการ…';
  const { data, error } = mode === 'login'
    ? await sb.auth.signInWithPassword({ email, password })
    : await sb.auth.signUp({ email, password });
  $('#authBtn').disabled = false;
  if (error) { msg.className = 'msg err'; msg.textContent = 'ไม่สำเร็จ: ' + error.message; return; }
  if (!data.session) { msg.textContent = 'สมัครแล้ว กรุณายืนยันอีเมลก่อนเข้าสู่ระบบ'; return; }
  user = data.user; go('map');
};

$('#forgot').onclick = async () => {
  const email = $('#email').value.trim(), msg = $('#authMsg');
  if (!email) { msg.className = 'msg err'; msg.textContent = 'กรอกอีเมลก่อน'; return; }
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin + window.location.pathname });
  msg.className = 'msg' + (error ? ' err' : '');
  msg.textContent = error ? error.message : 'ส่งลิงก์รีเซ็ตรหัสผ่านไปที่อีเมลแล้ว';
};

$('#resetForm').onsubmit = async e => {
  e.preventDefault();
  const password = $('#newPass').value, msg = $('#resetMsg');
  if (password.length < 6) { msg.className = 'msg err'; msg.textContent = 'รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัวอักษร'; return; }
  $('#resetBtn').disabled = true; msg.className = 'msg'; msg.textContent = 'กำลังบันทึก…';
  const { error } = await sb.auth.updateUser({ password });
  $('#resetBtn').disabled = false;
  if (error) { msg.className = 'msg err'; msg.textContent = 'ไม่สำเร็จ: ' + error.message; return; }
  recovering = false; $('#newPass').value = '';
  go('map');
};

$('#logout').onclick = async () => { await sb.auth.signOut(); user = null; go('start'); };

// ---- report ----
function setPos(lat, lng) {
  pos = { lat, lng };
  $('#gps').textContent = `พิกัด ${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  if (pickMap) {
    if (!pickMarker) pickMarker = L.marker([lat, lng]).addTo(pickMap);
    else pickMarker.setLatLng([lat, lng]);
  }
}

function fetchGps() {
  $('#gps').textContent = 'กำลังหาพิกัด…';
  if (!navigator.geolocation) {
    $('#gps').textContent = 'อุปกรณ์นี้ไม่รองรับ GPS กด "ปักหมุดบนแผนที่" เพื่อเลือกตำแหน่ง';
    return;
  }
  navigator.geolocation.getCurrentPosition(
    p => setPos(p.coords.latitude, p.coords.longitude),
    () => $('#gps').textContent = 'ไม่ได้รับพิกัด GPS กด "หาพิกัดใหม่" หรือ "ปักหมุดบนแผนที่"',
    { enableHighAccuracy: true, timeout: 10000 }
  );
}

function startReport() {
  if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = null; }
  photo = null; pos = null;
  $('#prev').hidden = true; $('#pname').value = ''; $('#photo').value = ''; $('#pickMapWrap').hidden = true;
  $('#rNote').textContent = 'ยังไม่ได้เลือกรูป'; $('#rNote').className = 'msg';
  fetchGps();
}

$('#retryGps').onclick = fetchGps;

$('#pickOnMap').onclick = () => {
  const wrap = $('#pickMapWrap');
  wrap.hidden = !wrap.hidden;
  if (wrap.hidden) return;
  const center = pos ? [pos.lat, pos.lng] : (map ? [map.getCenter().lat, map.getCenter().lng] : [13.7563, 100.5018]);
  if (!pickMap) {
    pickMap = L.map('pickMap').setView(center, pos ? 16 : 6);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(pickMap);
    pickMap.on('click', e => setPos(e.latlng.lat, e.latlng.lng));
  } else {
    pickMap.setView(center, pos ? 16 : pickMap.getZoom());
  }
  if (pos) setPos(pos.lat, pos.lng);
  setTimeout(() => pickMap.invalidateSize(), 50);
};

async function shrink(file) {
  const img = await createImageBitmap(file), k = Math.min(1, 1024 / Math.max(img.width, img.height)), c = document.createElement('canvas');
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return new Promise(r => c.toBlob(r, 'image/jpeg', .8));
}

$('#photo').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  photo = await shrink(f);
  previewUrl = URL.createObjectURL(photo);
  $('#prev').src = previewUrl; $('#prev').hidden = false;
  const n = $('#rNote'); n.className = 'msg'; n.textContent = 'AI กำลังประเมินความรุนแรง…';
  const b64 = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result.split(',')[1]); fr.readAsDataURL(photo); });
  const { data, error } = await sb.functions.invoke('analyze-pothole', { body: { image: b64 } });
  if (error || !data?.severity) { n.textContent = 'AI ประเมินไม่ได้ (อาจไม่ใช่ภาพหลุม หรือยังไม่ได้ตั้งค่า) กรุณาเลือกระดับเอง'; return; }
  $('#sev').value = data.severity;
  n.textContent = `AI ประเมินเบื้องต้น: ${LBL[data.severity]} (แก้ไขได้)`;
};

$('#submit').onclick = async () => {
  const n = $('#rNote'), name = $('#pname').value.trim();
  if (!user) { n.className = 'msg err'; n.textContent = 'กรุณาเข้าสู่ระบบใหม่'; return; }
  if (!photo || !pos || !name) { n.className = 'msg err'; n.textContent = 'ต้องมีรูป พิกัดตำแหน่ง และชื่อหลุม'; return; }
  $('#submit').disabled = true; n.className = 'msg'; n.textContent = 'กำลังส่ง…';
  const path = `${user.id}/${Date.now()}.jpg`;
  const up = await sb.storage.from('pothole-photos').upload(path, photo, { contentType: 'image/jpeg' });
  if (up.error) { n.className = 'msg err'; n.textContent = 'อัปโหลดรูปไม่สำเร็จ: ' + up.error.message; $('#submit').disabled = false; return; }
  const photo_url = sb.storage.from('pothole-photos').getPublicUrl(path).data.publicUrl;
  const { error } = await sb.from('potholes').insert({ name, severity: $('#sev').value, lat: pos.lat, lng: pos.lng, photo_url });
  $('#submit').disabled = false;
  if (error) {
    await sb.storage.from('pothole-photos').remove([path]);
    n.className = 'msg err'; n.textContent = 'บันทึกไม่สำเร็จ: ' + error.message;
    return;
  }
  go('map');
};

// ---- ui wiring & session ----
document.addEventListener('click', e => {
  const det = e.target.closest('[data-detail]'); if (det) return openDetail(det.dataset.detail);
  const inf = e.target.closest('[data-info]'); if (inf && INFO[inf.dataset.info]) return showModal(...INFO[inf.dataset.info]);
  const v = e.target.closest('[data-v]'); if (v) return go(v.dataset.v);
  const f = e.target.closest('#chips [data-f]'); if (f) { filter = f.dataset.f; $$('#chips button').forEach(b => b.classList.toggle('on', b === f)); draw('data'); }
  const d = e.target.closest('#range [data-d]'); if (d) { days = +d.dataset.d; $$('#range button').forEach(b => b.classList.toggle('on', b === d)); draw('stats'); }
});

sb.auth.onAuthStateChange((event, session) => {
  user = session?.user || null;
  if (event === 'PASSWORD_RECOVERY') { recovering = true; go('reset'); }
});

(async () => {
  const { data } = await sb.auth.getSession();
  if (recovering) return;
  if (data.session) { user = data.session.user; go('map'); } else go('start');
})();