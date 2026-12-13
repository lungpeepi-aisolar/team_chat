// ห้องประชุม Team Chat · ข้อความสด (พิมพ์/พูดถอดข้อความ) ไม่บันทึกลงตารางแชท
// ต้นฉบับการประชุม: โหมดจริงเขียนลง Drive ผ่าน Edge Function (meeting_append) · โหมดตัวอย่างเก็บในเครื่อง + ดาวน์โหลด .json
(() => {
  'use strict';
  const VERSION = '0.3.0';
  const CFG = window.TC_CONFIG || {};
  const TG = window.Telegram && Telegram.WebApp && Telegram.WebApp.initData ? Telegram.WebApp : null;
  const Q = new URLSearchParams(location.search);
  const CH = Q.get('ch') || 'general';
  const DEMO = Q.get('demo') === '1' || !CFG.supabaseUrl || !CFG.anonKey;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };
  const DEMO_ACCOUNTS = [
    { email: 'peerapong@proinventive.co.th', name: 'Peerapong', role: 'admin' },
    { email: 'lungpee0945@gmail.com', name: 'Lungpee', role: 'admin' },
    { email: 'athit@proinventive.co.th', name: 'Athit', role: 'member' },
    { email: 'chakphanu@proinventive.co.th', name: 'Chakphanu', role: 'member' },
    { email: 'poonsak@proinventive.co.th', name: 'Poonsak', role: 'member' },
    { email: 'waraporn@proinventive.co.th', name: 'Waraporn', role: 'member' },
    { email: 'sudarat@proinventive.co.th', name: 'Sudarat', role: 'member' },
  ];
  let toastT = null;
  function toast(msg, ms = 4200) {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    console.log('[meeting]', msg);
    clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), ms);
  }
  function setStatus(s) { $('statusBar').textContent = s; }

  // ───────── ตัวตน ─────────
  let me = null; // {id, name, role}
  let supa = null;
  if (!DEMO && CFG.supabaseUrl && window.supabase) supa = window.supabase.createClient(CFG.supabaseUrl, CFG.anonKey);
  function loadDemoMe() {
    try { const s = sessionStorage.getItem('tcmt_me'); if (s) return JSON.parse(s); } catch {}
    return store.get('tcmt_me', null);
  }
  function saveDemoMe(v) {
    try { v ? sessionStorage.setItem('tcmt_me', JSON.stringify(v)) : sessionStorage.removeItem('tcmt_me'); } catch {}
    store.set('tcmt_me', v);
  }
  async function op(name, body) {
    if (DEMO) throw new Error('โหมดตัวอย่าง — ไม่ส่งไปเซิร์ฟเวอร์');
    const { data } = await supa.auth.getSession();
    const headers = { 'content-type': 'application/json', apikey: CFG.anonKey, authorization: 'Bearer ' + (data.session?.access_token || CFG.anonKey) };
    if (TG && TG.initData) headers['x-tg-init-data'] = TG.initData;
    const r = await fetch(`${CFG.supabaseUrl.replace(/\/$/, '')}/functions/v1/teamchat/op/${name}`, { method: 'POST', headers, body: JSON.stringify(body || {}) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(j.error || ('ส่งคำสั่ง ' + name + ' ไม่สำเร็จ (' + r.status + ')'));
    return j;
  }
  async function readLoad() {
    const { data } = await supa.auth.getSession();
    const headers = { 'content-type': 'application/json', apikey: CFG.anonKey, authorization: 'Bearer ' + (data.session?.access_token || CFG.anonKey) };
    if (TG && TG.initData) headers['x-tg-init-data'] = TG.initData;
    const r = await fetch(`${CFG.supabaseUrl.replace(/\/$/, '')}/functions/v1/teamchat/read/load`, { method: 'POST', headers, body: '{}' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(j.error || ('อ่านข้อมูลห้องไม่สำเร็จ (' + r.status + ')'));
    return j;
  }

  // ───────── สถานะการประชุม ─────────
  let folderId = Q.get('folder') || null;
  let live = !!folderId;
  let mtgTitle = Q.get('title') || '';
  let startedAt = null;
  let ended = false;
  let lines = []; // {author, author_id, text, kind, at}
  const seenKeys = new Set();
  const lineKey = (l) => l.author_id + '|' + l.at + '|' + l.text.slice(0, 60);
  function saveLocalLines() { store.set('tcmt_lines_' + CH + '_' + (folderId || 'live'), lines); }

  function sysMsg(text) {
    const d = document.createElement('div'); d.className = 'msg sys'; d.textContent = text;
    $('lines').appendChild(d); $('lines').scrollTop = $('lines').scrollHeight;
  }
  function renderLine(l) {
    const d = document.createElement('div');
    d.className = 'msg' + (l.author_id === me.id ? ' me' : '');
    const time = (() => { try { return new Date(l.at).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }); } catch { return ''; } })();
    d.innerHTML = `<span class="who">${esc(l.author)}</span><span class="when">${esc(time)}</span> <span class="kind">${l.kind === 'voice' ? '🎤 พูด' : '⌨️ พิมพ์'}</span><div class="body"></div>`;
    d.querySelector('.body').textContent = l.text;
    $('lines').appendChild(d); $('lines').scrollTop = $('lines').scrollHeight;
  }
  function addLine(l, mine) {
    const k = lineKey(l);
    if (seenKeys.has(k)) return false;
    seenKeys.add(k); lines.push(l); renderLine(l); saveLocalLines();
    return true;
  }

  // ───────── การส่งข้อความสด (broadcast ชั่วคราว ไม่ลงตารางแชท) ─────────
  let chan = null; // supabase realtime channel
  let bc = null;   // BroadcastChannel (demo)
  const peopleSeen = new Map(); // id -> {name, at}
  function renderPeople() {
    const now = Date.now();
    for (const [id, p] of peopleSeen) if (now - p.at > 15000) peopleSeen.delete(id);
    peopleSeen.set(me.id, { name: me.name, at: now, muted });
    $('peopleList').textContent = [...peopleSeen.values()].map((p) => p.name + (p.muted ? ' 🔇' : '')).join(' · ') || '—';
  }
  function broadcast(type, payload) {
    const data = { type, from: me.id, name: me.name, ...payload };
    try {
      if (chan) chan.send({ type: 'broadcast', event: 'mtg', payload: data });
      if (bc) bc.postMessage(data);
    } catch (e) { console.error('broadcast', e); }
  }
  const interimEls = new Map();
  function showInterim(authorId, name, text) {
    if (authorId === me.id) return; // ของตัวเองโชว์ในเครื่องต้นทางแล้ว
    let el = interimEls.get(authorId);
    if (!el) { el = document.createElement('div'); el.className = 'interim'; $('interims').appendChild(el); interimEls.set(authorId, el); }
    el.textContent = text ? `${name} กำลังพูด: ${text}` : '';
    if (!text) { el.remove(); interimEls.delete(authorId); }
  }
  function onRemote(d) {
    if (!d || d.from === me.id) return;
    const prevP = peopleSeen.get(d.from) || {};
    peopleSeen.set(d.from, { name: d.name || prevP.name || d.from, at: Date.now(), muted: d.type === 'mute' ? !!d.muted : !!prevP.muted }); renderPeople();
    if (d.type === 'msg' && d.line) { addLine(d.line, false); showInterim(d.line.author_id, d.line.author, ''); }
    else if (d.type === 'interim') showInterim(d.from, d.name, d.text || '');
    else if (d.type === 'start') { folderId = d.folder || folderId; live = true; ended = false; mtgTitle = d.title || mtgTitle; startedAt = d.at || startedAt; setLiveUI(); sysMsg(`▶ เริ่มการประชุม${d.title ? ': ' + d.title : ''} (โดย ${d.name || ''})`); }
    else if (d.type === 'end') { live = false; ended = true; setLiveUI(); sysMsg(`■ จบการประชุม (โดย ${d.name || ''}) — เลขาที่ประชุมจะทำบันทึกการประชุมต่อจากต้นฉบับใน Drive`); }
  }
  async function joinTransport() {
    if (DEMO) {
      if ('BroadcastChannel' in window) {
        bc = new BroadcastChannel('tcmt-' + CH);
        bc.onmessage = (e) => onRemote(e.data);
      }
      broadcast('ping', {});
      setInterval(() => { broadcast('ping', {}); renderPeople(); }, 4000);
      setStatus('โหมดตัวอย่าง (demo) — ข้อความคุยกันระหว่างแท็บในเครื่องนี้เท่านั้น ไม่ขึ้นเซิร์ฟเวอร์จริง');
      return;
    }
    if (!supa) { setStatus('ไม่พบตัวเชื่อมต่อ Supabase — เปิดหน้านี้ผ่านเว็บ Team Chat ตัวจริง'); return; }
    chan = supa.channel('tcmt-' + CH, { config: { broadcast: { self: false }, presence: { key: me.id } } });
    chan.on('broadcast', { event: 'mtg' }, ({ payload }) => onRemote(payload));
    chan.on('presence', { event: 'sync' }, () => {
      try {
        const st = chan.presenceState();
        peopleSeen.clear();
        for (const key of Object.keys(st)) for (const p of st[key]) peopleSeen.set(p.id || key, { name: p.name || key, at: Date.now(), muted: !!p.muted });
      } catch (e) { console.error('presence', e); }
      renderPeople();
    });
    const r = await chan.subscribe(async (status) => {
      if (status === 'SUBSCRIBED') { await chan.track({ id: me.id, name: me.name, muted }); setStatus(live ? '🔴 กำลังประชุม — ข้อความสดจะถูกเก็บลง Drive ของห้อง' : 'พร้อมเข้าประชุม — รอเลขาที่ประชุมกดเริ่มประชุม'); }
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') setStatus('เชื่อมต่อข้อความสดไม่สำเร็จ (' + status + ') — ลองรีเฟรชหน้า');
    });
    if (r !== 'SUBSCRIBED' && !chan) setStatus('เชื่อมต่อข้อความสดไม่สำเร็จ');
  }

  // ───────── ส่งข้อความ 1 บรรทัด (พิมพ์/พูดสุดท้าย) ─────────
  async function sendLine(text, kind) {
    const t = String(text || '').trim();
    if (!t) return;
    const line = { author: me.name, author_id: me.id, text: t.slice(0, 2000), kind: kind === 'voice' ? 'voice' : 'typed', at: new Date().toISOString() };
    if (!addLine(line, true)) return;
    broadcast('msg', { line });
    if (DEMO) return;
    if (folderId && live) {
      try { await op('meeting_append', { channel_id: CH, folder_id: folderId, line: { text: line.text, kind: line.kind, at: line.at } }); }
      catch (e) { toast('⚠ เก็บบรรทัดนี้ลง Drive ไม่สำเร็จ: ' + e.message + ' (ข้อความยังแสดงในห้อง — เลขาควรดาวน์โหลดต้นฉบับสำรองจากปุ่มด้านล่าง)'); }
    } else if (!ended) {
      toast('⚠ ยังไม่มีเซสชันประชุมที่เริ่มอยู่ — ข้อความนี้แสดงสดอย่างเดียวและอาจไม่ถูกเก็บลง Drive ให้รอเลขากดเริ่มประชุมก่อนส่งข้อความสำคัญ');
    }
  }

  // ───────── ไมค์: ถอดสดภาษาไทย (Chrome) ─────────
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  let rec = null, micOn = false, muted = false, lastInterimBcast = 0;
  function setMicUI() {
    $('btnMic').classList.toggle('on', micOn);
    $('btnMic').textContent = micOn ? '⏹' : '🎤';
    $('btnMic').title = micOn ? 'หยุดถอดข้อความสด' : 'เริ่มถอดข้อความสดจากไมค์ (พูดแล้วข้อความขึ้นในห้อง — แนะนำ Chrome)';
    const bm = $('btnMute');
    bm.disabled = !micOn;
    bm.classList.toggle('on', muted);
    bm.textContent = muted ? '🎤' : '🔇';
    bm.title = muted ? 'เปิดไมค์ — กลับมาถอดข้อความสดต่อ (ปุ่มลัดแป้น M)' : 'ปิดไมค์ชั่วคราว — หยุดฟังและไม่ส่งข้อความ (ปุ่มลัดแป้น M)';
  }
  function clearOwnInterim() { const el = interimEls.get(me.id); if (el) { el.remove(); interimEls.delete(me.id); } }
  function trackMuted() { if (chan) { try { const p = chan.track({ id: me.id, name: me.name, muted }); if (p && p.catch) p.catch((e) => console.error('track mute', e)); } catch (e) { console.error('track mute', e); } } }
  function stopMic() {
    micOn = false; muted = false;
    try { rec && rec.stop(); } catch {}
    rec = null; clearOwnInterim(); setMicUI();
    broadcast('interim', { text: '' }); broadcast('mute', { muted: false }); trackMuted();
  }
  function toggleMute() {
    if (!micOn) { toast('⚠ ยังไม่ได้เริ่มถอดสด — กดปุ่มไมค์ 🎤 เริ่มถอดข้อความก่อน แล้วค่อยปิด/เปิดไมค์ได้'); return; }
    if (!SR) { toast('⚠ เบราว์เซอร์นี้ไม่รองรับการถอดเสียงสด — ใช้ Chrome หรือพิมพ์ข้อความแทน'); return; }
    muted = !muted; setMicUI();
    if (muted) {
      try { rec && rec.stop(); } catch {}
      clearOwnInterim(); broadcast('interim', { text: '' });
      toast('🔇 ปิดไมค์แล้ว — หยุดฟังและไม่ส่งข้อความ กดเปิดไมค์ (หรือแป้น M) เมื่อจะพูดต่อ');
    } else {
      try { startRecognition(); toast('🎤 เปิดไมค์แล้ว — พูดต่อได้เลย ข้อความจะขึ้นในห้องประชุม'); }
      catch (e) { muted = true; setMicUI(); toast('⚠ เปิดไมค์ไม่สำเร็จ: ' + e.message); }
    }
    broadcast('mute', { muted }); trackMuted(); renderPeople();
  }
  function startRecognition() {
    rec = new SR();
    rec.lang = 'th-TH'; rec.continuous = true; rec.interimResults = true; rec.maxAlternatives = 1;
    rec.onresult = (ev) => {
      if (muted) return;
      let interim = '', finals = [];
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        if (r.isFinal) finals.push(r[0].transcript.trim()); else interim += r[0].transcript;
      }
      // โชว์ข้อความชั่วคราวของตัวเองใต้ช่องพิมพ์
      let el = interimEls.get(me.id);
      if (!el && (interim || finals.length)) { el = document.createElement('div'); el.className = 'interim'; $('interims').appendChild(el); interimEls.set(me.id, el); }
      if (el) el.textContent = interim ? `คุณกำลังพูด: ${interim}` : '';
      const now = Date.now();
      if (interim && now - lastInterimBcast > 300) { lastInterimBcast = now; broadcast('interim', { text: interim }); }
      for (const f of finals) if (f) sendLine(f, 'voice');
    };
    rec.onerror = (e) => {
      if (muted) return; // หยุดเพราะกดปิดไมค์เอง — ไม่ใช่ข้อผิดพลาด
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') toast('⚠ ไมโครโฟนถูกปฏิเสธสิทธิ์ — อนุญาตไมค์ที่แถบที่อยู่ของเบราว์เซอร์ แล้วกดไมค์อีกครั้ง');
      else if (e.error !== 'no-speech' && e.error !== 'aborted') toast('⚠ ถอดเสียงสดหยุดชั่วคราว (' + e.error + ') — กดไมค์อีกครั้งเพื่อพูดต่อ หรือพิมพ์แทน');
      stopMic();
    };
    rec.onend = () => { if (micOn && !muted) { try { rec.start(); } catch {} } };
    rec.start();
  }
  function toggleMic() {
    if (micOn) { stopMic(); toast('หยุดถอดข้อความสดแล้ว'); return; }
    if (!SR) { toast('⚠ เบราว์เซอร์นี้ไม่รองรับการถอดเสียงสด — ใช้ Chrome บนคอม หรือพิมพ์ข้อความแทนได้เลย'); return; }
    muted = false;
    try {
      startRecognition(); micOn = true; setMicUI(); trackMuted();
      toast('🎤 เริ่มถอดสดแล้ว — พูดได้เลย ไม่ต้องกดทุกครั้ง (ใช้ปุ่ม 🔇 หรือแป้น M ปิดไมค์ชั่วคราวเมื่อไม่พูด)');
    } catch (e) { toast('⚠ เริ่มถอดข้อความสดไม่สำเร็จ: ' + e.message); stopMic(); }
  }

  // ───────── เลขาที่ประชุม: เริ่ม/จบ/ตั้งค่า ─────────
  let isSecretary = false, isAdmin = false, config = { secretary: [], recorders: [] };
  let allMembers = [];
  function demoCfgKey() { return 'tcmt_cfg_' + CH; }
  function refreshSecretaryUI() {
    $('secretaryBar').hidden = !isSecretary;
    $('btnStart').disabled = live || ended;
    $('btnEnd').disabled = !live;
    $('modeBadge').textContent = live ? '🔴 กำลังประชุม' : ended ? 'จบประชุมแล้ว' : 'ห้องประชุม';
    $('modeBadge').classList.toggle('live', live);
    renderCfgCheckboxes();
  }
  function setLiveUI() { refreshSecretaryUI(); }
  function renderCfgCheckboxes() {
    const box = $('cfgMembers'); if (!box || !allMembers.length) return;
    box.innerHTML = '<span class="hd">ชื่อ</span><span class="hd">เลขาที่ประชุม</span><span class="hd">ผู้บันทึก</span>' + allMembers.map((m) => {
      const id = m.user_id || m.email || m.id;
      return `<span>${esc(m.name)} <small>${esc(id)}</small></span>
        <input type="checkbox" data-cfg="secretary" value="${esc(id)}" ${config.secretary.includes(id) ? 'checked' : ''}>
        <input type="checkbox" data-cfg="recorders" value="${esc(id)}" ${config.recorders.includes(id) ? 'checked' : ''}>`;
    }).join('');
  }
  async function loadConfigAndMembers() {
    if (DEMO) {
      config = store.get(demoCfgKey(), { secretary: ['peerapong@proinventive.co.th'], recorders: [] });
      allMembers = DEMO_ACCOUNTS.map((a) => ({ user_id: a.email, email: a.email, name: a.name, role: a.role }));
      isAdmin = me.role === 'admin';
      isSecretary = isAdmin || config.secretary.includes(me.id);
    } else {
      try {
        const [cfg, load] = await Promise.all([op('meeting_config_get', { channel_id: CH }), readLoad()]);
        config = { secretary: cfg.secretary || [], recorders: cfg.recorders || [] };
        allMembers = (load.members || []).map((m) => ({ user_id: m.user_id, email: m.email, name: m.name, role: m.role }));
        isAdmin = !!cfg.is_admin;
        isSecretary = !!cfg.is_secretary;
        const ch = (load.channels || []).find((c) => c.id === CH);
        if (ch) $('roomName').textContent = 'ห้องประชุม · ' + (ch.icon || '') + ' ' + ch.name;
      } catch (e) {
        toast('⚠ โหลดตั้งค่าเลขาประชุม/รายชื่อไม่ได้: ' + e.message);
        isSecretary = false; isAdmin = false;
      }
    }
    refreshSecretaryUI();
  }
  async function saveConfig() {
    const pick = (k) => [...document.querySelectorAll(`input[data-cfg="${k}"]:checked`)].map((x) => x.value);
    const body = { secretary: pick('secretary'), recorders: pick('recorders') };
    try {
      if (DEMO) { store.set(demoCfgKey(), body); config = body; toast('✔ บันทึกผู้ตั้งค่าแล้ว (โหมดตัวอย่าง — เก็บในเครื่องนี้)'); }
      else { await op('meeting_config_set', { channel_id: CH, ...body }); config = body; toast('✔ บันทึกเลขาที่ประชุมเรียบร้อย'); }
      await loadConfigAndMembers();
    } catch (e) { toast('⚠ บันทึกผู้ตั้งค่าไม่สำเร็จ: ' + e.message); }
  }
  function downloadTranscript() {
    const data = { title: mtgTitle || 'ประชุม', channel_id: CH, folder_id: folderId, started_at: startedAt, lines };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    a.download = 'transcript-original.json'; a.click(); URL.revokeObjectURL(a.href);
  }
  async function startMeeting() {
    const title = $('mtgTitle').value.trim() || 'ประชุมทั่วไป';
    try {
      if (DEMO) {
        folderId = 'demo-' + Date.now(); live = true; ended = false; mtgTitle = title; startedAt = new Date().toISOString();
        broadcast('start', { folder: folderId, title, at: startedAt });
        sysMsg('▶ เริ่มการประชุม (ตัวอย่าง): ' + title);
        toast('▶ เริ่มประชุมแล้ว (โหมดตัวอย่าง) — เปิดแท็บอื่นด้วยบัญชีอื่นแล้วพิมพ์/พูด จะเห็นข้อความเดียวกัน');
      } else {
        const r = await op('meeting_start', { channel_id: CH, title });
        folderId = r.folder_id; live = true; ended = false; mtgTitle = r.title; startedAt = r.started_at;
        const u = new URL(location.href); u.searchParams.set('folder', folderId); u.searchParams.set('title', mtgTitle); history.replaceState(null, '', u);
        broadcast('start', { folder: folderId, title: mtgTitle, at: startedAt });
        sysMsg('▶ เริ่มการประชุม: ' + mtgTitle);
        toast('✔ เริ่มประชุมแล้ว — ข้อความต่อจากนี้จะเก็บลง Drive ของห้อง');
      }
    } catch (e) { toast('⚠ เริ่มประชุมไม่สำเร็จ: ' + e.message); }
    setLiveUI();
  }
  async function endMeeting() {
    if (!confirm('จบการประชุมตอนนี้?\nกดจบแล้วจะส่งข้อความแจ้งเตือนการจบประชุม และเลขาที่ประชุมจะทำบันทึกการประชุมต่อจากต้นฉบับใน Drive')) return;
    try {
      if (!DEMO && folderId) await op('meeting_end', { channel_id: CH, folder_id: folderId });
      live = false; ended = true;
      broadcast('end', {});
      sysMsg('■ จบการประชุม — ขอบคุณทุกคน (เลขาที่ประชุมจะทำบันทึกการประชุมต่อ)');
      downloadTranscript();
      toast(DEMO ? '■ จบประชุมแล้ว (ตัวอย่าง) — ดาวน์โหลด transcript-original.json สำรองไว้แล้ว นำไปเข้าโปรแกรมเลขาที่ประชุมต่อได้' : '■ จบประชุมแล้ว ต้นฉบับอยู่ใน Drive ของห้อง — ใช้โปรแกรมเลขาที่ประชุมทำบันทึก Word/PDF ต่อได้เลย');
    } catch (e) { toast('⚠ จบการประชุมบนเซิร์ฟเวอร์ไม่สำเร็จ: ' + e.message + ' — ตรวจว่าเลขากดจบจากหน้านี้เท่านั้น'); }
    setLiveUI();
  }

  // ───────── ผูกปุ่ม/ฟอร์ม ─────────
  $('btnSend').onclick = async () => { const v = $('txt').value; $('txt').value = ''; await sendLine(v, 'typed'); };
  $('txt').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('btnSend').click(); } });
  $('btnMic').onclick = toggleMic;
  $('btnMute').onclick = toggleMute;
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if ((e.key || '').toLowerCase() === 'm' && micOn) toggleMute();
  });
  $('btnStart').onclick = startMeeting;
  $('btnEnd').onclick = endMeeting;
  $('btnSaveCfg').onclick = saveConfig;
  $('btnDownload').onclick = downloadTranscript;
  $('btnCopyLink').onclick = async () => {
    try { await navigator.clipboard.writeText(location.href); $('shareHint').textContent = 'คัดลอกแล้ว ✔'; }
    catch (e) { $('shareHint').textContent = 'คัดลอกไม่สำเร็จ — คัดลอกจากแถบที่อยู่เอง: ' + location.href; }
  };

  // ───────── เริ่มหน้า ─────────
  async function init() {
    $('roomName').textContent = 'ห้องประชุม · ' + (Q.get('name') || CH);
    $('chSub').textContent = 'ห้อง: ' + CH + (folderId ? ' · เซสชัน: ' + folderId : '');
    $('modeBadge').textContent = DEMO ? 'โหมดตัวอย่าง' : 'Team Chat';
    $('demoUserSel').innerHTML = DEMO_ACCOUNTS.map((a) => `<option value="${esc(a.email)}">${esc(a.name)} — ${esc(a.email)}${a.role === 'admin' ? ' (ผู้ดูแล)' : ''}</option>`).join('');
    $('loginFieldsAuth').hidden = DEMO;
    $('loginFieldsDemo').hidden = !DEMO;
    // ช่องที่ซ่อนต้องไม่ติด required ไม่งั้นเบราว์เซอร์บล็อกการส่งฟอร์ม (เจอบั๊กนี้ตอนทดสอบจริง)
    $('loginFieldsAuth').querySelectorAll('input').forEach((inp) => { inp.required = !DEMO; inp.disabled = DEMO; });

    if (DEMO) {
      me = loadDemoMe();
      if (!me) { $('loginForm').hidden = false; return; }
    } else {
      if (TG && TG.initDataUnsafe && TG.initDataUnsafe.user) {
        const u = TG.initDataUnsafe.user;
        me = { id: 'tg:' + u.id, name: [u.first_name, u.last_name].filter(Boolean).join(' ') || 'Telegram' };
      } else {
        const { data } = await supa.auth.getSession();
        if (!data.session) { $('loginForm').hidden = false; return; }
        me = { id: (data.session.user.email || '').toLowerCase(), name: data.session.user.email || '' };
      }
      try { await op('hello', {}); } catch (e) { toast('⚠ เข้าระบบทีมไม่สำเร็จ: ' + e.message); $('loginForm').hidden = false; $('loginError').textContent = e.message; return; }
    }
    await enter();
  }
  async function enter() {
    $('loginForm').hidden = true;
    const saved = store.get('tcmt_lines_' + CH + '_' + (folderId || 'live'), []);
    if (Array.isArray(saved) && saved.length) { lines = saved; for (const l of lines) { seenKeys.add(lineKey(l)); renderLine(l); } sysMsg('โหลดข้อความที่เก็บสำรองในเครื่องนี้ไว้แล้ว ' + lines.length + ' บรรทัด'); }
    await joinTransport();
    await loadConfigAndMembers();
    setLiveUI();
    if (live) sysMsg('กำลังประชุมอยู่ — ข้อความใหม่จะถูกเก็บลง Drive ของห้อง');
    else if (!isSecretary) setStatus('เข้าประชุมได้เลย — พิมพ์หรือพูดได้ทันที (ข้อความจะถูกเก็บเมื่อเลขากดเริ่มประชุม)');
    toast(`✔ เข้าห้องประชุมในฐานะ ${me.name}`);
  }
  $('fLogin').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    $('loginError').textContent = '';
    if (DEMO) {
      const acc = DEMO_ACCOUNTS.find((a) => a.email === f.demoUser.value) || DEMO_ACCOUNTS[0];
      me = { id: acc.email, name: acc.name, role: acc.role };
      saveDemoMe(me);
      await enter();
      return;
    }
    try {
      const { error } = await supa.auth.signInWithPassword({ email: f.email.value.trim().toLowerCase(), password: f.password.value });
      if (error) throw error;
      const { data } = await supa.auth.getSession();
      me = { id: (data.session.user.email || '').toLowerCase(), name: data.session.user.email || '' };
      await op('hello', {});
      await enter();
    } catch (err) { $('loginError').textContent = err.message || String(err); }
  };
  init().catch((e) => { console.error(e); toast('⚠ เปิดห้องประชุมไม่สำเร็จ: ' + e.message); setStatus('เปิดห้องประชุมไม่สำเร็จ: ' + e.message); });
})();
