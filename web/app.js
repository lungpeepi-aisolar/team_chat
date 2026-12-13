// Team Chat · Telegram Mini App + Supabase + Google Drive · โดย ลุงพี
// config.js ว่าง = "โหมดตัวอย่าง" (เก็บในเครื่อง · เปิด 2 แท็บคุยกันได้) · ใส่ค่า Supabase = ใช้งานจริง
// การเขียนทุกอย่างผ่าน api.op(ชื่อ, ข้อมูล) — โหมดตัวอย่างทำในเครื่อง · ของจริงส่งไป Edge Function /op/<ชื่อ> (กติกาเดียวกัน)
(() => {
  'use strict';
  const VERSION = '0.3.0';
  const CFG = window.TC_CONFIG || {};
  const TG = window.Telegram && Telegram.WebApp && Telegram.WebApp.initData ? Telegram.WebApp : null;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };
  const ICONS = ['💬', '🏗️', '☀️', '🔌', '🏭', '🏠', '🏫', '📋', '🚚', '🛠️', '💡', '⚡'];
  const KIND_LABEL = { report: '🏗️ รายงานหน้างาน', approval: '✅ ขออนุมัติ', checklist: '☑️ เช็กลิสต์', workorder: '🛠️ ใบงาน', appointment: '📅 นัดหมาย', file: '📎 ไฟล์' };
  const nowIso = () => new Date().toISOString();
  const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60e3).toISOString().slice(0, 10); };

  // ───────────── กติกาสิทธิ์ (ชุดเดียวกับ Edge Function) ─────────────
  // บัญชีตัวอย่าง (โหมด demo เท่านั้น — ของจริงรายชื่ออยู่ใน tc_members ของ Supabase)
  const DEMO_ACCOUNTS = [
    { email: 'peerapong@proinventive.co.th', name: 'Peerapong', role: 'admin' },
    { email: 'lungpee0945@gmail.com', name: 'Lungpee', role: 'admin' },
    { email: 'athit@proinventive.co.th', name: 'Athit', role: 'member' },
    { email: 'chakphanu@proinventive.co.th', name: 'Chakphanu', role: 'member' },
    { email: 'poonsak@proinventive.co.th', name: 'Poonsak', role: 'member' },
    { email: 'waraporn@proinventive.co.th', name: 'Waraporn', role: 'member' },
    { email: 'sudarat@proinventive.co.th', name: 'Sudarat', role: 'member' },
  ];
  function makeRules(getMembers, getSettings, getRoomMembers = () => [], getFolderMembers = () => []) {
    const mem = (id) => getMembers().find((m) => m.user_id === id) || { role: 'member' };
    const picked = (rows, key, val, uid) => rows.filter((r) => r[key] === val).some((r) => r.user_id === uid);
    const R = {
      isAdmin: (u) => !!u && mem(u.id).role === 'admin',
      canEditRoom: (u, ch) => !!u && !!ch && (R.isAdmin(u) || ch.created_by === u.id),
      canSeeRoom(u, ch) {
        if (!u || !ch || ch.deleted_at) return false;
        if (R.isAdmin(u) || ch.created_by === u.id) return true;
        if ((ch.visibility || 'all') !== 'selected') return true;
        return picked(getRoomMembers(), 'channel_id', ch.id, u.id);
      },
      canSeeFolder(u, f, roomOf) {
        if (!u || !f || f.deleted_at) return false;
        const ch = roomOf ? roomOf(f.channel_id) : null;
        if (ch !== undefined && ch !== null && !R.canSeeRoom(u, ch)) return false;
        if (R.isAdmin(u) || f.created_by === u.id) return true;
        if ((f.visibility || 'all') !== 'selected') return true;
        return picked(getFolderMembers(), 'folder_id', f.id, u.id);
      },
      canEditFolder: (u, f) => !!u && !!f && (R.isAdmin(u) || f.created_by === u.id),
      canApprove(u) {
        const p = getSettings().approve_policy || 'admin';
        return p === 'all' || R.isAdmin(u) || (p === 'approvers' && !!mem(u.id).approver);
      },
      canEditMsg: (u, m) => m.author_id === u.id && m.kind === 'text' && !m.deleted_at,
      canDeleteMsg: (u, m) => !m.deleted_at && (m.author_id === u.id || R.isAdmin(u)),
      canSetStatus: (u, m) => R.isAdmin(u) || m.author_id === u.id || (m.data?.assignee || '') === u.name,
    };
    return R;
  }
  // ข้อความที่ใช้ค้นหา (ไม่รวมข้อมูลรูป/ไอดีไฟล์)
  function textParts(m) {
    const out = [m.body || ''];
    const walk = (v, k) => {
      if (v == null || ['local_url', 'drive_id', 'web_link', 'mime', 'at', 'status_at', 'size'].includes(k)) return;
      if (typeof v === 'object') Object.entries(v).forEach(([kk, vv]) => walk(vv, kk)); else out.push(String(v));
    };
    walk(m.data);
    return out.filter(Boolean);
  }
  const textOf = (m) => textParts(m).join(' ').toLowerCase();

  // ───────────── ผู้ใช้ ─────────────
  let me = null; // {id, name, pin?, role?}
  function loadMe() {
    if (TG && TG.initDataUnsafe && TG.initDataUnsafe.user) {
      const u = TG.initDataUnsafe.user;
      return { id: 'tg:' + u.id, name: [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || 'Telegram' };
    }
    // ชื่อผูกกับแท็บ (sessionStorage) ก่อน → เปิด 2 แท็บเป็น 2 คนได้ · สำรองไว้ใน localStorage
    try { const s = sessionStorage.getItem('tc_me'); if (s) return JSON.parse(s); } catch {}
    return store.get('tc_me', null);
  }
  function saveMe(v) {
    try { v ? sessionStorage.setItem('tc_me', JSON.stringify(v)) : sessionStorage.removeItem('tc_me'); } catch {}
    store.set('tc_me', v);
  }

  // ───────────── Backend: โหมดตัวอย่าง (ทำตามกติกาเดียวกับเซิร์ฟเวอร์) ─────────────
  function DemoBackend() {
    const KEY = 'tc_demo2';
    const bc = 'BroadcastChannel' in window ? new BroadcastChannel('tc_demo2') : null;
    let listener = null;
    let db = store.get(KEY, null) || seed();
    const rules = makeRules(() => db.members, () => db.settings, () => db.room_members || [], () => db.folder_members || []);

    function seed() {
      const t = Date.now() - 3 * 3600e3;
      const at = (min) => new Date(t + min * 60e3).toISOString();
      const boss = 'peerapong@proinventive.co.th', oat = 'athit@proinventive.co.th';
      const msg = (id, ch, author, name, kind, body, data, min, extra = {}) => ({ id, channel_id: ch, author_id: author, author_name: name, kind, body, data, reply_to: null, pinned: false, source: 'app', created_at: at(min), edited_at: null, deleted_at: null, ...extra });
      const d = {
        seq: 100,
        settings: { approve_policy: 'admin' },
        members: DEMO_ACCOUNTS.map((a) => ({ user_id: a.email, email: a.email, name: a.name, role: a.role, approver: a.role === 'admin' })),
        channels: [
          { id: 'general', name: 'ทั่วไป', icon: '💬', notify: true, visibility: 'all', created_by: boss, created_by_name: 'Peerapong', drive_folder_id: null, sort: 1, created_at: at(0), deleted_at: null },
          { id: 'r1', name: 'ไซต์ A – หลังคาโกดัง (เฉพาะทีมไซต์)', icon: '🏗️', notify: true, visibility: 'selected', created_by: boss, created_by_name: 'Peerapong', drive_folder_id: 'demo-folder-1', sort: 2, created_at: at(1), deleted_at: null },
          { id: 'r2', name: 'ไซต์ B – โรงเรียน', icon: '🏫', notify: true, visibility: 'all', created_by: oat, created_by_name: 'Athit', drive_folder_id: null, sort: 3, created_at: at(2), deleted_at: null },
        ],
        room_members: [
          { channel_id: 'r1', user_id: boss }, { channel_id: 'r1', user_id: oat },
        ],
        folders: [
          { id: 'f1', channel_id: 'r1', name: 'ติดตั้งโซลาร์ หลังคาโกดัง - Peerapong', drive_id: 'demo-folder-1', web_link: null, visibility: 'selected', created_by: boss, created_by_name: 'Peerapong', created_at: at(1), deleted_at: null },
        ],
        folder_members: [
          { folder_id: 'f1', user_id: boss }, { folder_id: 'f1', user_id: oat },
        ],
        messages: [
          msg(1, 'general', boss, 'Peerapong', 'text', 'สวัสดีทีม 👋 นี่คือตัวอย่าง Team Chat (โหมดตัวอย่างในเครื่อง)\nลองสร้างห้องแบบ “เฉพาะคนที่เลือก” ดูครับ — ล็อกเอาต์แล้วเข้าด้วยอีเมลอื่นจะมองไม่เห็นห้องนั้น', {}, 3, { pinned: true, pinned_by: 'Peerapong' }),
          msg(2, 'general', oat, 'Athit', 'text', 'รับทราบครับ (ข้อความนี้ส่งมาจากกลุ่ม Telegram)', {}, 4, { source: 'telegram', reply_to: 1 }),
          msg(3, 'r1', boss, 'Peerapong', 'report', '', { date: today(), tech: 'Athit, Chakphanu', site: 'ไซต์ A – หลังคาโกดัง', pct: 65, note: 'ติดตั้งราง + แผงแถว 1–4 เสร็จ เหลือเดินสาย DC', photos: [] }, 10),
          msg(4, 'r1', oat, 'Athit', 'approval', '', { title: 'ขอเบิกสาย PV 4 mm² 2 ม้วน', detail: 'ใช้เดินสาย string 3–4', status: 'pending' }, 12),
          msg(5, 'r1', boss, 'Peerapong', 'checklist', '', { title: 'ตรวจก่อนจ่ายไฟ', items: [
            { t: 'วัด Voc ทุก string', done: true, by: 'Athit', at: at(20) }, { t: 'ขันแน่นขั้วต่อ MC4', done: false }, { t: 'ติดป้ายเตือนตู้ DC', done: false }] }, 14),
          msg(6, 'r1', boss, 'Peerapong', 'workorder', '', { title: 'เดินสาย DC string 3–4', assignee: 'Athit', location: 'หลังคาโกดัง ฝั่งทิศใต้', due: today(), detail: 'ใช้สาย 4 mm² · ร้อยท่อ HDPE', status: 'doing', status_by: 'Athit' }, 16),
          msg(7, 'r2', oat, 'Athit', 'appointment', '', { title: 'สำรวจหลังคา', date: today(), time: '14:00', place: 'อาคาร 2 โรงเรียน', attendees: 'Athit, Peerapong', going: ['Athit'] }, 18),
        ],
      };
      store.set(KEY, d);
      return d;
    }
    function save() {
      try { localStorage.setItem(KEY, JSON.stringify(db)); }
      catch { throw new Error('พื้นที่โหมดตัวอย่างเต็ม (~5MB) — ไปที่ ⚙️ แล้วกดล้างข้อมูลตัวอย่าง'); }
    }
    function emit(table, type, row) { listener && listener(table, type, row); bc && bc.postMessage({ table, type, row }); }
    if (bc) bc.onmessage = (e) => { db = store.get(KEY, db); listener && listener(e.data.table, e.data.type, e.data.row); };
    const need = (c, m) => { if (!c) throw new Error(m); };
    const put = (table, row, type = 'UPDATE') => { save(); emit(table, type, row); return row; };
    const msgById = (id) => { const m = db.messages.find((x) => x.id === id); need(m, 'ไม่พบข้อความ'); return m; };
    const roomById = (id) => { const c = db.channels.find((x) => x.id === id && !x.deleted_at); need(c, 'ไม่พบห้อง'); return c; };
    const roomOf = (id) => db.channels.find((x) => x.id === id);
    const needSeeRoom = (u, c) => need(rules.canSeeRoom(u, c), 'คุณมองไม่เห็นห้องนี้ (ห้องนี้เปิดเฉพาะคนที่ผู้สร้างเลือก)');
    const needSeeMsgRoom = (u, m) => needSeeRoom(u, roomOf(m.channel_id));
    const cleanIds = (ids) => [...new Set((ids || []).filter((x) => db.members.some((m) => m.user_id === x)))];
    const setRoomMembers = (channelId, creatorId, memberIds) => {
      db.room_members = (db.room_members || []).filter((r) => r.channel_id !== channelId);
      for (const uid of new Set([creatorId, ...cleanIds(memberIds)])) db.room_members.push({ channel_id: channelId, user_id: uid });
    };
    const setFolderMembers = (folderId, creatorId, memberIds) => {
      db.folder_members = (db.folder_members || []).filter((r) => String(r.folder_id) !== String(folderId));
      for (const uid of new Set([creatorId, ...cleanIds(memberIds)])) db.folder_members.push({ folder_id: folderId, user_id: uid });
    };

    const ops = {
      hello(u) {
        let m = db.members.find((x) => x.user_id === u.id);
        if (!m) { m = { user_id: u.id, email: u.email || null, name: u.name, role: 'member', approver: false }; db.members.push(m); return put('tc_members', m, 'INSERT'); }
        if (!m.name) m.name = u.name;
        return put('tc_members', m);
      },
      send(u, b) {
        needSeeRoom(u, roomById(b.channel_id));
        need(['text', 'file', 'report', 'approval', 'checklist', 'workorder', 'appointment'].includes(b.kind), 'ชนิดข้อความไม่ถูกต้อง');
        need(b.kind !== 'text' || String(b.body || '').trim(), 'ข้อความว่าง');
        const row = { id: ++db.seq, channel_id: b.channel_id, author_id: u.id, author_name: u.name, kind: b.kind, body: b.body || '', data: b.data || {}, reply_to: b.reply_to || null, pinned: false, source: 'app', created_at: nowIso(), edited_at: null, deleted_at: null };
        db.messages.push(row);
        return put('tc_messages', row, 'INSERT');
      },
      edit(u, { id, body }) {
        const m = msgById(id); needSeeMsgRoom(u, m); need(rules.canEditMsg(u, m), 'แก้ได้เฉพาะข้อความตัวอักษรของตัวเอง'); need(String(body || '').trim(), 'ข้อความว่าง');
        m.body = body; m.edited_at = nowIso(); return put('tc_messages', m);
      },
      delete(u, { id }) {
        const m = msgById(id); needSeeMsgRoom(u, m); need(rules.canDeleteMsg(u, m), 'ลบได้เฉพาะข้อความของตัวเอง (ผู้ดูแลลบได้ทุกข้อความ)');
        Object.assign(m, { deleted_at: nowIso(), deleted_by: u.name, body: '', data: {}, pinned: false }); return put('tc_messages', m);
      },
      pin(u, { id, pinned }) {
        const m = msgById(id); needSeeMsgRoom(u, m); need(!m.deleted_at, 'ข้อความถูกลบแล้ว');
        m.pinned = !!pinned; m.pinned_by = pinned ? u.name : null; return put('tc_messages', m);
      },
      card(u, { id, action, value }) {
        const m = msgById(id); needSeeMsgRoom(u, m); need(!m.deleted_at, 'ข้อความถูกลบแล้ว');
        const d = (m.data = { ...m.data });
        if (action === 'approve') {
          need(m.kind === 'approval', 'ไม่ใช่การ์ดขออนุมัติ'); need(rules.canApprove(u), 'คุณไม่มีสิทธิ์อนุมัติ (ผู้ดูแลตั้งได้ที่ ⚙️ สิทธิ์)');
          need(d.status === 'pending', 'การ์ดนี้ตัดสินแล้ว'); need(['approved', 'rejected'].includes(value), 'สถานะไม่ถูกต้อง');
          Object.assign(d, { status: value, by: u.name, at: nowIso() });
        } else if (action === 'check') {
          need(m.kind === 'checklist', 'ไม่ใช่เช็กลิสต์'); d.items = (d.items || []).map((x) => ({ ...x }));
          const it = d.items[value]; need(it, 'ไม่พบรายการ');
          it.done = !it.done; it.by = it.done ? u.name : null; it.at = it.done ? nowIso() : null;
        } else if (action === 'status') {
          need(m.kind === 'workorder', 'ไม่ใช่ใบงาน'); need(rules.canSetStatus(u, m), 'เปลี่ยนสถานะได้เฉพาะผู้สร้าง ช่างที่รับงาน หรือผู้ดูแล');
          need(['open', 'doing', 'done'].includes(value), 'สถานะไม่ถูกต้อง');
          Object.assign(d, { status: value, status_by: u.name, status_at: nowIso() });
        } else if (action === 'rsvp') {
          need(m.kind === 'appointment', 'ไม่ใช่นัดหมาย');
          const s = new Set(d.going || []); s.has(u.name) ? s.delete(u.name) : s.add(u.name); d.going = [...s];
        } else throw new Error('คำสั่งไม่ถูกต้อง');
        return put('tc_messages', m);
      },
      room_create(u, { name, icon, notify, visibility, member_ids }) {
        need(String(name || '').trim(), 'ใส่ชื่อห้อง');
        const vis = visibility === 'selected' ? 'selected' : 'all';
        const row = { id: 'r' + ++db.seq, name: name.trim(), icon: icon || '💬', notify: notify !== false, visibility: vis, created_by: u.id, created_by_name: u.name, drive_folder_id: null, sort: db.channels.length + 1, created_at: nowIso(), deleted_at: null };
        if (vis === 'selected') setRoomMembers(row.id, u.id, member_ids);
        db.channels.push(row); return put('tc_channels', row, 'INSERT');
      },
      room_update(u, { id, name, icon, notify, visibility, member_ids }) {
        const c = roomById(id); need(rules.canEditRoom(u, c), 'แก้ไขห้องได้เฉพาะผู้สร้างห้องหรือผู้ดูแล');
        if (name !== undefined) { need(String(name).trim(), 'ใส่ชื่อห้อง'); c.name = String(name).trim(); }
        if (icon !== undefined) c.icon = icon;
        if (notify !== undefined) c.notify = !!notify;
        if (visibility !== undefined) {
          c.visibility = visibility === 'selected' ? 'selected' : 'all';
          if (c.visibility === 'selected') setRoomMembers(c.id, c.created_by, member_ids);
          else db.room_members = (db.room_members || []).filter((r) => r.channel_id !== c.id);
        }
        save(); emit('tc_room_members', 'UPDATE', { channel_id: c.id }); return put('tc_channels', c);
      },
      room_delete(u, { id }) {
        const c = roomById(id); need(id !== 'general', 'ห้อง "ทั่วไป" ลบไม่ได้'); need(rules.canEditRoom(u, c), 'ลบห้องได้เฉพาะผู้สร้างห้องหรือผู้ดูแล');
        c.deleted_at = nowIso(); return put('tc_channels', c);
      },
      folder_create(u, { channel_id, job, visibility, member_ids }) {
        const c = roomById(channel_id); needSeeRoom(u, c); need(String(job || '').trim(), 'ใส่ชื่องาน');
        const vis = visibility === 'selected' ? 'selected' : 'all';
        const f = { id: 'f' + ++db.seq, channel_id, name: `${job.trim()} - ${u.name}`, drive_id: 'demo-folder-' + db.seq, web_link: null, visibility: vis, created_by: u.id, created_by_name: u.name, created_at: nowIso(), deleted_at: null };
        if (vis === 'selected') setFolderMembers(f.id, u.id, member_ids);
        db.folders.push(f);
        if (rules.canEditRoom(u, c)) { c.drive_folder_id = f.drive_id; save(); emit('tc_channels', 'UPDATE', c); }
        return put('tc_folders', f, 'INSERT');
      },
      folder_update(u, { id, job, visibility, member_ids }) {
        const f = db.folders.find((x) => String(x.id) === String(id) && !x.deleted_at); need(f, 'ไม่พบโฟลเดอร์');
        need(rules.canEditFolder(u, f), 'เปลี่ยนชื่อโฟลเดอร์ได้เฉพาะผู้สร้างโฟลเดอร์หรือผู้ดูแล');
        if (job !== undefined) { need(String(job).trim(), 'ใส่ชื่องาน'); f.name = `${String(job).trim()} - ${f.created_by_name}`; }
        if (visibility !== undefined) {
          f.visibility = visibility === 'selected' ? 'selected' : 'all';
          if (f.visibility === 'selected') setFolderMembers(f.id, f.created_by, member_ids);
          else db.folder_members = (db.folder_members || []).filter((r) => String(r.folder_id) !== String(f.id));
        }
        save(); emit('tc_folder_members', 'UPDATE', { folder_id: f.id }); return put('tc_folders', f);
      },
      folder_delete(u, { id }) {
        const f = db.folders.find((x) => String(x.id) === String(id) && !x.deleted_at); need(f, 'ไม่พบโฟลเดอร์');
        need(rules.canEditFolder(u, f), 'ลบโฟลเดอร์ได้เฉพาะผู้สร้างโฟลเดอร์หรือผู้ดูแล');
        f.deleted_at = nowIso();
        const c = roomOf(f.channel_id);
        if (c && c.drive_folder_id === f.drive_id) { c.drive_folder_id = null; save(); emit('tc_channels', 'UPDATE', c); }
        return put('tc_folders', f);
      },
      use_folder(u, { channel_id, drive_id }) {
        const c = roomById(channel_id); need(rules.canEditRoom(u, c), 'เลือกโฟลเดอร์เก็บไฟล์ห้องได้เฉพาะผู้สร้างห้องหรือผู้ดูแล');
        need(db.folders.some((f) => f.drive_id === drive_id && f.channel_id === channel_id && !f.deleted_at), 'ไม่พบโฟลเดอร์');
        c.drive_folder_id = drive_id; return put('tc_channels', c);
      },
      member_role(u, { user_id, role, approver, name }) {
        need(rules.isAdmin(u), 'เฉพาะผู้ดูแลเท่านั้น');
        const m = db.members.find((x) => x.user_id === user_id); need(m, 'ไม่พบสมาชิก');
        if (role) {
          need(['admin', 'member'].includes(role), 'บทบาทไม่ถูกต้อง');
          need(role === 'admin' || m.role !== 'admin' || db.members.filter((x) => x.role === 'admin').length > 1, 'ต้องมีผู้ดูแลอย่างน้อย 1 คน');
          m.role = role;
        }
        if (approver !== undefined) m.approver = !!approver;
        if (name !== undefined) { need(String(name).trim(), 'ใส่ชื่อผู้ใช้'); m.name = String(name).trim().slice(0, 60); }
        return put('tc_members', m);
      },
      member_invite(u, { email, name, role }) {
        need(rules.isAdmin(u), 'เฉพาะผู้ดูแลเท่านั้น');
        const em = String(email || '').trim().toLowerCase();
        need(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em), 'อีเมลไม่ถูกต้อง');
        need(!db.members.some((x) => (x.email || x.user_id) === em), 'อีเมลนี้มีในรายชื่อผู้ใช้แล้ว');
        need(!role || ['admin', 'member'].includes(role), 'บทบาทไม่ถูกต้อง');
        const m = { user_id: em, email: em, name: String(name || '').trim() || em.split('@')[0], role: role || 'member', approver: false };
        db.members.push(m); put('tc_members', m, 'INSERT');
        return { member: m, invited: true, demo: true };
      },
      member_remove(u, { user_id }) {
        need(rules.isAdmin(u), 'เฉพาะผู้ดูแลเท่านั้น');
        need(user_id !== u.id, 'ลบตัวเองออกจากทีมไม่ได้ (ให้ผู้ดูแลอีกคนลบ)');
        const i = db.members.findIndex((x) => x.user_id === user_id); need(i >= 0, 'ไม่พบสมาชิก');
        need(db.members[i].role !== 'admin' || db.members.filter((x) => x.role === 'admin').length > 1, 'ต้องเหลือผู้ดูแลอย่างน้อย 1 คน');
        const [m] = db.members.splice(i, 1);
        db.room_members = (db.room_members || []).filter((r) => r.user_id !== user_id);
        db.folder_members = (db.folder_members || []).filter((r) => r.user_id !== user_id);
        save(); emit('tc_members', 'DELETE', m); return m;
      },
      file_tokens(u, { ids }) {
        const out = {};
        for (const id of (ids || []).slice(0, 200)) {
          const msg = db.messages.find((x) => !x.deleted_at && JSON.stringify(x.data || {}).includes(`"${id}"`));
          if (msg) needSeeMsgRoom(u, msg);
          out[id] = 'demo-token';
        }
        return out;
      },
      drive_share(u, { drive_id } = {}) {
        const f = drive_id && db.folders.find((x) => x.drive_id === drive_id);
        need(f ? rules.isAdmin(u) || f.created_by === u.id : rules.isAdmin(u), f ? 'แชร์ได้เฉพาะผู้สร้างโฟลเดอร์หรือผู้ดูแล' : 'แชร์โฟลเดอร์หลักได้เฉพาะผู้ดูแล');
        return { owner: 'peerapong@proinventive.co.th (ตัวอย่าง)', link: null, results: [{ target: 'proinventive.co.th', ok: true }] };
      },
      setting(u, { key, value }) {
        need(rules.isAdmin(u), 'เฉพาะผู้ดูแลเท่านั้น');
        need(key === 'approve_policy' && ['admin', 'approvers', 'all'].includes(value), 'ค่าตั้งไม่ถูกต้อง');
        db.settings[key] = value; return put('tc_settings', { key, value });
      },
    };

    const demoApi = {
      mode: 'demo',
      hasMore: false,
      async load() {
        const channels = db.channels.filter((c) => !c.deleted_at && rules.canSeeRoom(me, c));
        const roomOfFn = (id) => db.channels.find((x) => x.id === id);
        return {
          channels,
          folders: db.folders.filter((f) => !f.deleted_at && rules.canSeeFolder(me, f, roomOfFn)),
          members: db.members, settings: db.settings,
          room_members: (db.room_members || []).filter((r) => channels.some((c) => c.id === r.channel_id)),
          folder_members: (db.folder_members || []).slice(),
        };
      },
      async list(ch, before = null, limit = 100) {
        const c = db.channels.find((x) => x.id === ch && !x.deleted_at);
        if (!c || !rules.canSeeRoom(me, c)) { demoApi.hasMore = false; return []; }
        const all = db.messages.filter((m) => m.channel_id === ch && (!before || m.id < before)).sort((a, b) => a.id - b.id);
        const rows = all.slice(-Math.min(300, Math.max(1, limit || 100)));
        demoApi.hasMore = all.length > rows.length;
        return rows;
      },
      async search(q, ch) {
        const s = q.toLowerCase();
        return db.messages.filter((m) => !m.deleted_at && (!ch || m.channel_id === ch) && db.channels.some((c) => c.id === m.channel_id && rules.canSeeRoom(me, c)) && textOf(m).includes(s)).slice(-100);
      },
      subscribe(fn) { listener = fn; },
      async op(name, payload) { if (!ops[name]) throw new Error('ไม่รู้จักคำสั่ง ' + name); return ops[name](me, payload || {}); },
      async upload(file, onPct) { // จำลอง Google Drive: เก็บเป็น dataURL ในเครื่อง
        if (file.size > 1.5 * 1024 * 1024) throw new Error(`${file.name}: โหมดตัวอย่างแนบได้ไม่เกิน 1.5MB (ของจริงขึ้น Drive ได้ใหญ่กว่านี้)`);
        for (let p = 20; p <= 100; p += 20) { onPct(p); await new Promise((r) => setTimeout(r, 80)); }
        const url = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(file); });
        return { drive_id: 'demo-' + Date.now() + Math.random().toString(36).slice(2, 6), name: file.name, mime: file.type, size: file.size, local_url: url };
      },
      fileUrl: (f) => f.local_url,
      reset() { localStorage.removeItem(KEY); location.reload(); },
    };
    return demoApi;
  }

  // ───────────── Backend: Supabase Auth + Edge Function ─────────────
  // อ่านทุกอย่างผ่าน Edge Function (/read/* ตรวจสิทธิ์ที่เซิร์ฟเวอร์ก่อนกรองห้อง/โฟลเดอร์)
  // เขียนผ่าน /op/* · เปิดไฟล์ต้องมี token ลายเซ็นสั้น ๆ ที่ขอจาก /op/file_tokens ก่อน
  // ทาง Telegram (TG) ใช้ x-tg-init-data เหมือนเดิมทุกอย่าง ไม่แตะต้องส่วนนั้น
  function SupaBackend() {
    const sb = supabase.createClient(CFG.supabaseUrl, CFG.anonKey);
    const fn = CFG.functionUrl || CFG.supabaseUrl.replace(/\/$/, '') + '/functions/v1/teamchat';
    let accessToken = null;
    const tokenMap = new Map(); // drive_id -> { t, exp }
    sb.auth.onAuthStateChange((_e, session) => { accessToken = session?.access_token || null; });
    const auth = () => (TG ? { 'x-tg-init-data': TG.initData } : accessToken ? { authorization: 'Bearer ' + accessToken } : {});
    const asUser = (u) => (u ? { id: String(u.email || '').toLowerCase(), email: String(u.email || '').toLowerCase(), name: u.user_metadata?.name || String(u.email || '').split('@')[0] } : null);
    const post = async (path, payload) => {
      let r;
      try { r = await fetch(fn + path, { method: 'POST', headers: { 'content-type': 'application/json', ...auth() }, body: JSON.stringify(payload || {}) }); }
      catch { throw new Error('ติดต่อเซิร์ฟเวอร์ Team Chat ไม่ได้ (Edge Function ยังไม่ได้อัป หรือเน็ตหลุด)'); }
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'เซิร์ฟเวอร์ตอบ ' + r.status);
      return j;
    };
    const apiS = {
      mode: 'supabase',
      hasMore: false,
      async sessionUser() {
        const { data } = await sb.auth.getSession();
        accessToken = data.session?.access_token || null;
        return asUser(data.session?.user);
      },
      async signIn(email, password) {
        const { data, error } = await sb.auth.signInWithPassword({ email, password });
        if (error) throw new Error(/invalid login credentials/i.test(error.message) ? 'อีเมลหรือรหัสผ่านไม่ถูกต้อง' : error.message);
        accessToken = data.session?.access_token || null;
        return asUser(data.user);
      },
      async signOut() { try { await sb.auth.signOut(); } catch {} accessToken = null; },
      async load() { return post('/read/load', {}); },
      async list(ch, before = null, limit = 100) {
        const r = await post('/read/list', { channel_id: ch, before, limit });
        apiS.hasMore = !!r.has_more;
        return r.rows || [];
      },
      async search(q, ch) {
        if (!String(q || '').trim()) return [];
        const r = await post('/read/search', { q, channel_id: ch || null });
        return r.rows || [];
      },
      subscribe(fn2) {
        if (TG) return; // Telegram ใช้การดึงเป็นรอบอัตโนมัติแทน (ดู startPolling ใน start())
        sb.channel('tc').on('postgres_changes', { event: '*', schema: 'public' }, (p) => { if (p.table.startsWith('tc_')) fn2(p.table, p.eventType, p.new); }).subscribe();
      },
      async op(name, payload) { return post('/op/' + name, payload || {}); },
      async primeTokens(ids) {
        const now = Math.floor(Date.now() / 1000);
        const missing = [...new Set(ids || [])].filter((id) => id && !(tokenMap.get(id) && tokenMap.get(id).exp > now + 120));
        if (!missing.length) return;
        const map = await post('/op/file_tokens', { ids: missing.slice(0, 200) });
        for (const [id, v] of Object.entries(map || {})) if (v?.t) tokenMap.set(id, { t: v.t, exp: v.exp || now + 3600 });
      },
      upload(file, onPct, channelId) { // ส่งไฟล์ให้ Edge Function → อัปขึ้นโฟลเดอร์ Drive ของห้อง
        return new Promise((res, rej) => {
          const fd = new FormData(); fd.append('file', file, file.name); fd.append('channel_id', channelId);
          const x = new XMLHttpRequest(); x.open('POST', fn + '/upload');
          Object.entries(auth()).forEach(([k, v]) => x.setRequestHeader(k, v));
          x.upload.onprogress = (e) => e.lengthComputable && onPct(Math.round((e.loaded / e.total) * 100));
          x.onload = () => { let j = {}; try { j = JSON.parse(x.responseText); } catch {} x.status < 300 ? res(j) : rej(new Error(j.error || 'อัปโหลดไม่สำเร็จ ' + x.status)); };
          x.onerror = () => rej(new Error('เชื่อมต่อไม่ได้'));
          x.send(fd);
        });
      },
      fileUrl: (f) => {
        if (!f?.drive_id) return f?.local_url || '';
        const ent = tokenMap.get(f.drive_id);
        return ent ? `${fn}/file?id=${encodeURIComponent(f.drive_id)}&t=${encodeURIComponent(ent.t)}` : '';
      },
    };
    return apiS;
  }

  const api = CFG.supabaseUrl && CFG.anonKey ? SupaBackend() : DemoBackend();
  if (api.mode === 'demo') api.primeTokens = async () => {};

  // ───────────── สถานะหน้าจอ ─────────────
  const S = {
    channels: [], folders: [], members: [], settings: {},
    roomMembers: [], folderMembers: [], hasMore: false, openSeq: 0,
    current: store.get('tc_channel', 'general'), view: 'room', rows: [],
    reply: null, editing: null, highlight: null, unread: {}, mute: store.get('tc_mute', {}),
  };
  const rules = makeRules(() => S.members, () => S.settings, () => S.roomMembers, () => S.folderMembers);
  const room = () => S.channels.find((c) => c.id === S.current);
  const roomOf = (id) => S.channels.find((c) => c.id === id);
  const visibleChannels = () => S.channels.filter((c) => rules.canSeeRoom(me, c));
  const emailMembers = () => S.members.filter((m) => m.email || String(m.user_id).includes('@'))
    .slice().sort((a, b) => (b.role === 'admin') - (a.role === 'admin') || String(a.email || a.user_id).localeCompare(String(b.email || b.user_id)));
  const collectDriveIds = (row) => {
    const out = [];
    const walk = (v) => { if (!v || typeof v !== 'object') return; if (typeof v.drive_id === 'string') out.push(v.drive_id); Object.values(v).forEach(walk); };
    walk(row?.data); return out;
  };
  async function primeTokensFor(rows) {
    if (!api.primeTokens) return;
    const ids = (rows || []).flatMap((r) => collectDriveIds(r));
    if (ids.length) { try { await api.primeTokens(ids); } catch (e) { toast('ขอสิทธิ์เปิดไฟล์ไม่สำเร็จ: ' + e.message, 5000); } }
  }
  const jobPart = (f) => { const suf = ' - ' + f.created_by_name; return f.name.endsWith(suf) ? f.name.slice(0, -suf.length) : f.name; };
  function memberPickHtml(selectedIds = [], note = '') {
    const sel = new Set(selectedIds);
    const list = emailMembers();
    if (!list.length) return '<p class="hint">ยังไม่มีผู้ใช้แบบอีเมลในรายชื่อ (ผู้ดูแลเพิ่มได้ที่ ⚙️)</p>';
    return list.map((m) => `<label class="chk"><input type="checkbox" class="member-pick-check" value="${esc(m.user_id)}" ${sel.has(m.user_id) ? 'checked' : ''}><span><span>${esc(m.name)}</span><small>${esc(m.email || m.user_id)}${m.role === 'admin' ? ' · ผู้ดูแล' : ''}</small></span></label>`).join('')
      + (note ? `<p class="hint">${esc(note)}</p>` : '');
  }
  const pickedMembers = (containerId) => [...document.querySelectorAll(`#${containerId} .member-pick-check:checked`)].map((x) => x.value);

  const fmtTime = (iso) => new Date(iso).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
  const fmtDay = (iso) => new Date(iso).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' });
  const fmtDate = (ymd) => (ymd ? new Date(ymd + 'T00:00').toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : '');
  const fmtSize = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
  // ไฟล์ทุกชนิด: เดาชนิดจากนามสกุลเมื่อเบราว์เซอร์ไม่บอก (เช่น .dwg .rar .kmz)
  const MIME = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic',
    mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg',
    doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', csv: 'text/csv',
    ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    zip: 'application/zip', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed', txt: 'text/plain', json: 'application/json',
    dwg: 'image/vnd.dwg', dxf: 'image/vnd.dxf', kml: 'application/vnd.google-earth.kml+xml', kmz: 'application/vnd.google-earth.kmz' };
  const extOf = (name = '') => (name.includes('.') ? name.split('.').pop().toLowerCase() : '');
  const mimeOf = (f) => f.mime || f.type || MIME[extOf(f.name)] || 'application/octet-stream';
  const isViewableImage = (mime) => /^image\/(png|jpe?g|gif|webp|bmp|avif|svg\+xml)$/.test(mime); // .dwg/.heic เป็น image/* แต่เบราว์เซอร์แสดงไม่ได้
  const fileIcon = (mime = '', name = '') => {
    const e = extOf(name);
    if (mime.includes('pdf')) return '📕';
    if (/sheet|excel|csv/.test(mime)) return '📗';
    if (/word/.test(mime)) return '📘';
    if (/presentation|powerpoint/.test(mime)) return '📙';
    if (['zip', 'rar', '7z', 'tar', 'gz'].includes(e) || /zip|rar|7z/.test(mime)) return '🗜️';
    if (['dwg', 'dxf', 'skp', 'ifc', 'rvt', 'step', 'stp'].includes(e)) return '📐';
    if (['kml', 'kmz', 'gpx', 'shp'].includes(e)) return '🗺️';
    if (mime.startsWith('video')) return '🎬';
    if (mime.startsWith('audio')) return '🎵';
    if (mime.startsWith('image')) return ['dwg', 'dxf'].includes(e) ? '📐' : '🖼️';
    if (mime.startsWith('text') || ['txt', 'log', 'md', 'json'].includes(e)) return '📝';
    return '📄';
  };
  const hi = (s, q) => (q ? esc(s).replace(new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[&<>"']/g, (c) => esc(c)), 'gi'), (x) => `<mark>${x}</mark>`) : esc(s));

  function toast(t, ms = 2800) { const el = $('toast'); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), ms); }
  async function run(name, payload) { try { return await api.op(name, payload); } catch (e) { toast(e.message, 4500); throw e; } }
  const sheet = (id, show) => { $(id).hidden = !show; };

  function snippet(m) {
    if (!m) return 'ข้อความเดิม';
    if (m.deleted_at) return 'ข้อความถูกลบ';
    if (m.kind === 'text') return m.body.slice(0, 80);
    const d = m.data || {};
    return `${KIND_LABEL[m.kind] || ''} ${d.title || d.site || d.name || ''}`.trim();
  }

  // ───────────── วาดแถบซ้าย/หัว ─────────────
  function renderChannels() {
    $('channels').innerHTML = visibleChannels().map((c) => `<button class="ch ${S.view === 'room' && c.id === S.current ? 'active' : ''}" data-ch="${esc(c.id)}"><span>${esc(c.icon)}</span><span>${esc(c.name)}</span>${(c.visibility || 'all') === 'selected' ? '<span class="lock" title="ห้องเฉพาะคนที่เลือก">🔒</span>' : ''}${S.mute[c.id] ? '<span class="lock">🔕</span>' : ''}${S.unread[c.id] ? `<span class="unread">${S.unread[c.id]}</span>` : ''}</button>`).join('');
    document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('active', S.view === b.dataset.view));
    renderHeader();
  }
  function renderHeader() {
    const inRoom = S.view === 'room' || S.view === 'search' || S.view === 'pins';
    $('roomActions').hidden = !inRoom;
    $('composer').hidden = S.view !== 'room';
    $('searchBar').hidden = S.view !== 'search';
    if (S.view === 'folders') { $('chIcon').textContent = '📁'; $('chName').textContent = 'โฟลเดอร์เอกสาร'; $('chSub').textContent = 'Google Drive บริษัท · สร้างผ่าน Team Chat'; return; }
    if (S.view === 'settings') { $('chIcon').textContent = '⚙️'; $('chName').textContent = 'สิทธิ์และการตั้งค่า'; $('chSub').textContent = ''; return; }
    const c = room(); if (!c) return;
    const f = S.folders.find((x) => x.drive_id === c.drive_folder_id);
    $('chIcon').textContent = c.icon; $('chName').textContent = c.name;
    $('chSub').textContent = [c.created_by_name ? 'สร้างโดย ' + c.created_by_name : '', f ? '📁 ' + f.name : ''].filter(Boolean).join(' · ');
    const pins = S.rows.filter((m) => m.pinned && !m.deleted_at).length;
    $('pinCount').textContent = pins || '';
    $('btnBell').textContent = S.mute[c.id] ? '🔕' : '🔔';
    $('btnBell').title = S.mute[c.id] ? 'ปิดแจ้งเตือนห้องนี้อยู่ (กดเพื่อเปิด)' : 'แจ้งเตือนห้องนี้ (กดเพื่อปิด)';
  }
  function renderMe() {
    const role = rules.isAdmin(me) ? 'ผู้ดูแล' : 'สมาชิก';
    $('meBox').innerHTML = me ? `ใช้งานในชื่อ <b>${esc(me.name)}</b> · ${role}${me.email ? `<br><small>${esc(me.email)}</small>` : ''}${TG ? ' · Telegram' : ` <button id="btnLogout">${api.mode === 'supabase' ? 'ออกจากระบบ' : 'เปลี่ยนชื่อ'}</button>`}` : '';
  }

  // ───────────── วาดข้อความ/การ์ด ─────────────
  function fileHtml(f, small) {
    const url = api.fileUrl(f), mime = mimeOf(f);
    if (isViewableImage(mime)) return `<img class="img" src="${esc(url)}" alt="${esc(f.name)}" loading="lazy" data-img="${esc(url)}" data-name="${esc(f.name)}">`;
    if (small) return '';
    const open = f.web_link || url;
    const card = `<a class="file" href="${esc(open)}" target="_blank" rel="noopener"><span class="ico">${fileIcon(mime, f.name)}</span><span><b>${esc(f.name)}</b><small>${fmtSize(f.size || 0)}${extOf(f.name) ? ' · ' + esc(extOf(f.name).toUpperCase()) : ''} · ${api.mode === 'demo' ? 'เก็บในเครื่อง (ตัวอย่าง)' : 'Google Drive'}</small></span></a>`;
    if (mime.startsWith('video/')) return `<video class="media" controls preload="metadata" src="${esc(url)}"></video>${card}`;
    if (mime.startsWith('audio/')) return `<audio class="media" controls preload="metadata" src="${esc(url)}"></audio>${card}`;
    return card;
  }
  const kv = (pairs) => `<div class="kv">${pairs.filter(([, v]) => v).map(([k, v]) => `<span>${k}</span><b>${esc(v)}</b>`).join('')}</div>`;
  function gcalLink(d) {
    if (!d.date) return '';
    const pad = (n) => String(n).padStart(2, '0');
    const f = (x) => `${x.getFullYear()}${pad(x.getMonth() + 1)}${pad(x.getDate())}T${pad(x.getHours())}${pad(x.getMinutes())}00`;
    const st = new Date(`${d.date}T${d.time || '09:00'}`), en = new Date(st.getTime() + 3600e3);
    return 'https://calendar.google.com/calendar/render?' + new URLSearchParams({ action: 'TEMPLATE', text: d.title || 'นัดหมาย', dates: `${f(st)}/${f(en)}`, location: d.place || '', details: d.attendees ? 'ผู้เข้าร่วม: ' + d.attendees : '' });
  }

  function cardHtml(m) {
    const d = m.data || {};
    if (m.kind === 'report') {
      const photos = d.photos || (d.photo ? [d.photo] : []);
      return `<div class="card"><h4>🏗️ รายงานหน้างาน</h4><div><b>${esc(d.site)}</b></div>
        ${kv([['วันที่', fmtDate(d.date)], ['ช่าง', d.tech]])}
        <div class="progress"><i style="width:${Math.min(100, Math.max(0, +d.pct || 0))}%"></i></div>
        <div>ความคืบหน้า <b>${esc(d.pct)}%</b></div>${d.note ? `<div class="body">${esc(d.note)}</div>` : ''}
        ${photos.length ? `<div class="photos">${photos.map((p) => fileHtml(p, true)).join('')}</div>` : ''}</div>`;
    }
    if (m.kind === 'approval') {
      const st = d.status || 'pending';
      const label = { pending: '⏳ รออนุมัติ', approved: '✔ อนุมัติแล้ว', rejected: '✖ ไม่อนุมัติ' }[st];
      const can = rules.canApprove(me);
      return `<div class="card"><h4>✅ ขออนุมัติ</h4><div><b>${esc(d.title)}</b></div>${d.detail ? `<div class="body">${esc(d.detail)}</div>` : ''}
        <div style="margin-top:6px"><span class="status ${st}">${label}</span>${d.by ? ` <small style="color:var(--hint)">โดย ${esc(d.by)}</small>` : ''}</div>
        ${st === 'pending' ? (can ? `<div class="actions"><button class="btn-ok" data-card-act="approve" data-v="approved" data-id="${m.id}">อนุมัติ</button><button class="btn-bad" data-card-act="approve" data-v="rejected" data-id="${m.id}">ไม่อนุมัติ</button></div>` : '<small style="color:var(--hint)">รอผู้มีสิทธิ์อนุมัติ</small>') : ''}</div>`;
    }
    if (m.kind === 'checklist') {
      const items = d.items || [], done = items.filter((x) => x.done).length;
      return `<div class="card"><h4>☑️ ${esc(d.title || 'เช็กลิสต์')}</h4>
        <div class="progress"><i style="width:${items.length ? (done / items.length) * 100 : 0}%"></i></div><small style="color:var(--hint)">เสร็จ ${done}/${items.length}</small>
        ${items.map((x, i) => `<label class="cl-item ${x.done ? 'done' : ''}"><input type="checkbox" ${x.done ? 'checked' : ''} data-card-act="check" data-v="${i}" data-id="${m.id}"><span><span class="t">${esc(x.t)}</span>${x.done ? `<small>✔ ${esc(x.by)} · ${fmtTime(x.at)}</small>` : ''}</span></label>`).join('')}</div>`;
    }
    if (m.kind === 'workorder') {
      const st = d.status || 'open';
      const label = { open: '📋 รอดำเนินการ', doing: '🔧 กำลังทำ', done: '✔ เสร็จแล้ว' }[st];
      const next = { open: ['doing', 'เริ่มงาน'], doing: ['done', 'ปิดงาน (เสร็จ)'], done: ['open', 'เปิดงานใหม่'] }[st];
      return `<div class="card"><h4>🛠️ ใบงาน</h4><div><b>${esc(d.title)}</b></div>
        ${kv([['ช่างที่รับงาน', d.assignee], ['สถานที่', d.location], ['กำหนดเสร็จ', fmtDate(d.due)]])}${d.detail ? `<div class="body">${esc(d.detail)}</div>` : ''}
        <div style="margin-top:6px"><span class="status ${st}">${label}</span>${d.status_by ? ` <small style="color:var(--hint)">โดย ${esc(d.status_by)}</small>` : ''}</div>
        ${rules.canSetStatus(me, m) ? `<div class="actions"><button class="${st === 'doing' ? 'btn-ok' : 'neutral'}" data-card-act="status" data-v="${next[0]}" data-id="${m.id}">${next[1]}</button></div>` : ''}</div>`;
    }
    if (m.kind === 'appointment') {
      const going = d.going || [], iGo = going.includes(me.name);
      return `<div class="card"><h4>📅 นัดหมาย</h4><div><b>${esc(d.title)}</b></div>
        ${kv([['วันที่', fmtDate(d.date)], ['เวลา', d.time ? d.time + ' น.' : ''], ['สถานที่', d.place], ['ผู้เข้าร่วม', d.attendees]])}
        <small style="color:var(--hint)">ตอบรับแล้ว ${going.length} คน${going.length ? ': ' + esc(going.join(', ')) : ''}</small>
        <div class="actions"><button class="${iGo ? 'btn-bad' : 'btn-ok'}" data-card-act="rsvp" data-id="${m.id}">${iGo ? 'ยกเลิกเข้าร่วม' : 'เข้าร่วม ✓'}</button><a href="${esc(gcalLink(d))}" target="_blank" rel="noopener">📅 ลง Google Calendar</a></div></div>`;
    }
    return '';
  }

  function msgHtml(m, byId) {
    const mine = me && m.author_id === me.id;
    let inner;
    if (m.deleted_at) inner = `<div class="deleted">🗑 ข้อความถูกลบ${m.deleted_by ? ' โดย ' + esc(m.deleted_by) : ''}</div>`;
    else if (m.kind === 'file') inner = fileHtml(m.data || {}) + (m.body ? `<div class="body">${esc(m.body)}</div>` : '');
    else if (KIND_LABEL[m.kind]) inner = cardHtml(m);
    else inner = `<div class="body">${esc(m.body)}</div>`;
    const p = m.reply_to ? byId.get(m.reply_to) : null;
    const quote = m.reply_to ? `<div class="quote" data-jump="${m.reply_to}"><b>↩ ${esc(p ? p.author_name : '')}</b>${esc(snippet(p))}</div>` : '';
    const acts = m.deleted_at ? '' : `<div class="msg-act">
        <button data-act="reply" data-id="${m.id}">↩ ตอบกลับ</button>
        ${m.kind === 'text' || m.kind === 'file' ? `<button data-act="copy" data-id="${m.id}">📋 คัดลอก</button>` : ''}
        <button data-act="pin" data-id="${m.id}">${m.pinned ? '📌 เลิกปัก' : '📌 ปักหมุด'}</button>
        ${rules.canEditMsg(me, m) ? `<button data-act="edit" data-id="${m.id}">✏️ แก้ไข</button>` : ''}
        ${rules.canDeleteMsg(me, m) ? `<button data-act="delete" data-id="${m.id}">🗑 ลบ</button>` : ''}</div>`;
    return `<div class="m ${mine ? 'mine' : ''} ${S.highlight === m.id ? 'hl' : ''}" id="m${m.id}"><div class="bubble">
      ${m.pinned ? `<div class="pin-mark">📌 ปักหมุด${m.pinned_by ? ' โดย ' + esc(m.pinned_by) : ''}</div>` : ''}
      ${mine ? '' : `<div class="who">${esc(m.author_name)}${m.source === 'telegram' ? `<span class="src">via Telegram${m.data?.via === 'private' ? ' (ส่วนตัว)' : ''}</span>` : ''}</div>`}
      ${quote}${inner}<div class="meta">${m.edited_at && !m.deleted_at ? 'แก้ไขแล้ว · ' : ''}${fmtTime(m.created_at)}</div></div>${acts}</div>`;
  }

  function renderMsgs(stick) {
    const box = $('msgs');
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    const top = box.scrollTop;
    if (!S.rows.length) { box.innerHTML = (S.hasMore ? '<div class="older-wrap"><button class="mini" id="btnOlder">⬆ โหลดข้อความเก่ากว่า</button></div>' : '') + '<div class="empty">ยังไม่มีข้อความในห้องนี้</div>'; renderHeader(); return; }
    const byId = new Map(S.rows.map((m) => [m.id, m]));
    let html = S.hasMore ? '<div class="older-wrap"><button class="mini" id="btnOlder">⬆ โหลดข้อความเก่ากว่า</button></div>' : '', lastDay = '';
    for (const m of S.rows) { const d = fmtDay(m.created_at); if (d !== lastDay) { html += `<div class="day"><span>${d}</span></div>`; lastDay = d; } html += msgHtml(m, byId); }
    box.innerHTML = html;
    box.scrollTop = stick || atBottom ? box.scrollHeight : top;
    renderHeader();
  }
  // เพิ่ม/แก้ทีละข้อความ (ไม่วาดทั้งแชทใหม่ — รูป/วิดีโอที่เปิดอยู่ไม่กระพริบหรือไม่หยุดเล่น)
  function appendMsgNode(row) {
    const box = $('msgs');
    if (!S.rows.length || !box.querySelector('.m')) { renderMsgs(true); return; }
    const byId = new Map(S.rows.map((m) => [m.id, m]));
    const last = S.rows[S.rows.length - 1];
    const dayHtml = last && fmtDay(last.created_at) !== fmtDay(row.created_at) ? `<div class="day"><span>${fmtDay(row.created_at)}</span></div>` : '';
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    box.insertAdjacentHTML('beforeend', dayHtml + msgHtml(row, byId));
    if (atBottom || row.author_id === me?.id) box.scrollTop = box.scrollHeight;
    renderHeader();
  }
  function updateMsgNode(row) {
    const el = document.getElementById('m' + row.id);
    if (!el) { appendMsgNode(row); return; }
    const byId = new Map(S.rows.map((m) => [m.id, m]));
    el.outerHTML = msgHtml(row, byId);
    renderHeader();
  }
  async function loadOlder() {
    if (!S.rows.length) return;
    const box = $('msgs');
    const beforeId = S.rows[0].id, oldH = box.scrollHeight, oldTop = box.scrollTop;
    let older = [];
    try { older = await api.list(S.current, beforeId, 100); } catch (e) { toast('โหลดข้อความเก่าไม่ได้: ' + e.message); return; }
    S.hasMore = !!api.hasMore;
    if (!older.length) { S.hasMore = false; renderMsgs(false); return; }
    await primeTokensFor(older);
    const seen = new Set(S.rows.map((m) => m.id));
    S.rows = [...older.filter((m) => !seen.has(m.id)), ...S.rows];
    renderMsgs(false);
    box.scrollTop = oldTop + (box.scrollHeight - oldH);
    toast(`โหลดเพิ่ม ${older.length} ข้อความ`, 1800);
  }

  // ───────────── แผง: โฟลเดอร์ · ตั้งค่า · ค้นหา · ปักหมุด ─────────────
  function showPanel(html) { $('msgs').hidden = true; $('panel').hidden = false; $('panel').innerHTML = html; }
  function hidePanel() { $('panel').hidden = true; $('msgs').hidden = false; }

  const canShare = (f) => rules.isAdmin(me) || f.created_by === me.id;
  const shareBtn = (id) => `<button type="button" class="mini" data-share="${esc(id)}" title="ให้ทุกคนในบริษัทเปิดได้">🔗 แชร์ให้ทีม</button>`;
  async function shareFolder(btn) {
    const id = btn.dataset.share; btn.disabled = true; const old = btn.textContent; btn.textContent = 'กำลังแชร์…';
    try {
      const r = await run('drive_share', id === 'root' ? {} : { drive_id: id });
      const ok = r.results.filter((x) => x.ok).map((x) => x.target), bad = r.results.filter((x) => !x.ok);
      toast(ok.length ? `✔ แชร์ให้ ${ok.join(', ')} แล้ว` + (bad.length ? ` · ✖ ${bad.map((x) => x.target + ': ' + x.error).join(' · ')}` : '') : '✖ ' + bad.map((x) => x.error).join(' · '), 6000);
      btn.textContent = ok.length ? '✔ แชร์แล้ว' : old;
    } catch { btn.textContent = old; } finally { btn.disabled = false; }
  }

  function renderFolders() {
    const byRoom = visibleChannels().map((c) => ({ c, fs: S.folders.filter((f) => f.channel_id === c.id && !f.deleted_at && rules.canSeeFolder(me, f, roomOf)) })).filter((x) => x.fs.length);
    const root = CFG.driveRootUrl ? `<a href="${esc(CFG.driveRootUrl)}" target="_blank" rel="noopener">เปิดโฟลเดอร์หลักใน Drive ↗</a>` : '';
    const rootShare = rules.isAdmin(me) ? `<div class="list-row"><span style="font-size:22px">🗂️</span><div class="grow"><b>Team Chat (โฟลเดอร์หลัก)</b><small>แชร์ครั้งเดียว ทุกโฟลเดอร์ข้างในได้สิทธิ์ตาม</small></div>${shareBtn('root')}</div>` : '';
    const folderBtns = (f) => `${f.web_link ? `<a href="${esc(f.web_link)}" target="_blank" rel="noopener">เปิด ↗</a>` : '<small>(ตัวอย่าง)</small>'}${canShare(f) ? shareBtn(f.drive_id) : ''}${rules.canEditFolder(me, f) ? `<button type="button" class="mini" data-folder-edit="${esc(f.drive_id)}" data-gch="${esc(f.channel_id)}" title="เปลี่ยนชื่อ/ผู้เห็นโฟลเดอร์ (เฉพาะผู้สร้างโฟลเดอร์หรือผู้ดูแล)">✏️ แก้ไข</button><button type="button" class="mini danger-mini" data-folder-del="${esc(f.drive_id)}" title="ลบโฟลเดอร์นี้ (ย้ายโฟลเดอร์ใน Drive ไปถังขยะ)">🗑 ลบ</button>` : ''}`;
    const visNote = (f) => (f.visibility || 'all') === 'selected' ? ' · 🔒 เฉพาะที่เลือก' : '';
    showPanel(`<div class="box"><p class="hint" style="margin:0">โฟลเดอร์ย่อยใน Google Drive บริษัท ที่สร้างผ่าน Team Chat · ตั้งชื่อแบบ <b>[ชื่องาน] - [ผู้สร้าง]</b> · ${api.mode === 'demo' ? 'โหมดตัวอย่าง: ยังไม่ได้สร้างใน Drive จริง' : root}</p>${rootShare}</div>
      ${byRoom.length ? byRoom.map(({ c, fs }) => `<div class="box"><h3>${esc(c.icon)} ${esc(c.name)}${(c.visibility || 'all') === 'selected' ? ' 🔒' : ''}</h3>${fs.map((f) => `<div class="list-row"><span style="font-size:22px">📁</span><div class="grow"><b>${esc(f.name)}</b><small>สร้าง ${fmtDay(f.created_at)} โดย ${esc(f.created_by_name || '')}${c.drive_folder_id === f.drive_id ? ' · ● ใช้เก็บไฟล์ของห้องนี้' : ''}${visNote(f)}</small></div><span class="folder-actions">${folderBtns(f)}<button class="mini" data-ch="${esc(c.id)}">ไปที่ห้อง</button></span></div>`).join('')}</div>`).join('')
        : '<div class="empty">ยังไม่มีโฟลเดอร์ที่เราเห็น — เข้าห้องแล้วกด 📁 ด้านบนเพื่อสร้าง</div>'}`);
  }

  function renderSettings() {
    const admin = rules.isAdmin(me), pol = S.settings.approve_policy || 'admin';
    const dis = admin ? '' : 'disabled';
    const emails = emailMembers();
    const tgUsers = S.members.filter((m) => !m.email && !String(m.user_id).includes('@'));
    const roleSel = (m) => `<select data-role="${esc(m.user_id)}" style="width:auto" ${dis} title="บทบาท" aria-label="บทบาทของ ${esc(m.name)}"><option value="member" ${m.role !== 'admin' ? 'selected' : ''}>สมาชิก</option><option value="admin" ${m.role === 'admin' ? 'selected' : ''}>ผู้ดูแล</option></select>`;
    const apprChk = (m) => `<label class="chk"><input type="checkbox" data-approver="${esc(m.user_id)}" ${m.approver ? 'checked' : ''} ${dis}> อนุมัติได้</label>`;
    const emailRow = (m) => `<div class="list-row"><div class="grow"><b>${esc(m.name)}</b>${m.user_id === me.id ? ' <small>(เรา)</small>' : ''}<small>${esc(m.email || m.user_id)} · ${m.role === 'admin' ? 'ผู้ดูแล' : 'สมาชิก'}${m.approver ? ' · อนุมัติได้' : ''}</small></div>
      ${admin ? `<input class="set-name" data-name-for="${esc(m.user_id)}" value="${esc(m.name)}" maxlength="60" aria-label="ชื่อที่แสดง"><button type="button" class="mini" data-save-name="${esc(m.user_id)}">บันทึกชื่อ</button>${apprChk(m)}${roleSel(m)}${m.user_id !== me.id ? `<button type="button" class="mini danger-mini" data-remove-member="${esc(m.user_id)}">ถอดออก</button>` : ''}` : `<small>${m.approver ? '✔ อนุมัติได้' : ''}</small>`}</div>`;
    const tgRow = (m) => `<div class="list-row"><div class="grow"><b>${esc(m.name)}</b>${m.user_id === me.id ? ' <small>(เรา)</small>' : ''}<small>Telegram · ${m.role === 'admin' ? 'ผู้ดูแล' : 'สมาชิก'}</small></div>${apprChk(m)}${roleSel(m)}</div>`;
    showPanel(`<div class="box"><h3>สิทธิ์ของคุณ</h3>${esc(me.name)} · <b>${admin ? 'ผู้ดูแล (admin)' : 'สมาชิก'}</b>${me.email ? ` · ${esc(me.email)}` : ''}
        <p class="hint">ผู้ดูแล: เห็นทุกห้องและทุกโฟลเดอร์ · แก้/ลบห้องและโฟลเดอร์ใดก็ได้ · ลบข้อความใดก็ได้ · ตั้งสิทธิ์และรายชื่อผู้ใช้ · ผู้สร้างห้อง/โฟลเดอร์: ตั้งชื่อ เปลี่ยนชื่อ ลบ และเลือกผู้เห็นของตัวเองได้</p></div>
      <div class="box"><h3>ใครอนุมัติการ์ด "ขออนุมัติ" ได้</h3>
        <select id="selPolicy" ${dis} aria-label="ใครอนุมัติการ์ดขออนุมัติได้"><option value="admin" ${pol === 'admin' ? 'selected' : ''}>ผู้ดูแลเท่านั้น</option><option value="approvers" ${pol === 'approvers' ? 'selected' : ''}>ผู้ดูแล + ผู้ที่ติ๊ก "อนุมัติได้"</option><option value="all" ${pol === 'all' ? 'selected' : ''}>ทุกคน</option></select>
        ${admin ? '' : '<p class="hint">เฉพาะผู้ดูแลเปลี่ยนได้</p>'}</div>
      <div class="box"><h3>ผู้ใช้ที่เข้าแอปได้ — ทางอีเมล (${emails.length} คน)</h3>
        <p class="hint">เฉพาะอีเมลในรายชื่อนี้เท่านั้นที่ล็อกอินทางเบราว์เซอร์ได้ (รหัสผ่านตั้งจากอีเมลเชิญ) · ถอดออกแล้วคนนั้นจะเข้าไม่ได้อีก</p>
        ${emails.map(emailRow).join('') || '<p class="hint">ยังไม่มีผู้ใช้ทางอีเมล</p>'}
        ${admin ? `<form id="fInvite" class="row" style="flex-wrap:wrap;align-items:center;gap:8px;justify-content:flex-start;margin-top:10px">
          <input name="invEmail" type="email" required maxlength="80" placeholder="อีเมลผู้ใช้ใหม่" style="flex:1 1 200px">
          <input name="invName" maxlength="60" placeholder="ชื่อที่แสดง (ไม่ใส่ = ใช้หน้าอีเมล)" style="flex:1 1 160px">
          <select name="invRole" style="width:auto" aria-label="บทบาทของผู้ใช้ที่เชิญ"><option value="member">สมาชิก</option><option value="admin">ผู้ดูแล</option></select>
          <button class="primary" type="submit">เชิญ / สร้างบัญชี</button></form>
          <p class="hint">${api.mode === 'demo' ? 'โหมดตัวอย่าง: เพิ่มลงรายชื่อในเครื่องนี้เท่านั้น ยังไม่ส่งอีเมลจริง' : 'ระบบจะส่งอีเมลตั้งรหัสผ่านให้ผู้ใช้ (ผ่าน Supabase Auth) — เข้าแอปได้เมื่อตั้งรหัสเสร็จแล้ว'}</p>` : '<p class="hint">เฉพาะผู้ดูแลเพิ่มผู้ใช้ใหม่ได้</p>'}</div>
      ${tgUsers.length ? `<div class="box"><h3>ผู้ใช้จาก Telegram (${tgUsers.length} คน)</h3><p class="hint">สมาชิกกลุ่ม Telegram ที่เคยเปิดแอป — บทบาทตั้งได้ที่นี่ แต่การเข้ากลุ่ม Telegram ยังตัดสินที่กลุ่มเหมือนเดิม</p>${tgUsers.map(tgRow).join('')}</div>` : ''}
      <div class="box"><h3>การแจ้งเตือน</h3><p class="hint">🔔 ที่หัวห้อง = เปิด/ปิดแจ้งเตือนบนเครื่องนี้ทีละห้อง · ⋯ ตั้งค่าห้อง = แจ้งเข้ากลุ่ม Telegram หรือไม่</p>
        <button class="mini" id="btnNotifPerm">อนุญาตแจ้งเตือนเบราว์เซอร์ (${typeof Notification === 'undefined' ? 'ไม่รองรับ' : { granted: 'อนุญาตแล้ว', denied: 'ถูกปิด', default: 'ยังไม่ตั้ง' }[Notification.permission]})</button></div>
      ${admin ? `<div class="box"><h3>Google Drive</h3><p class="hint">แชร์โฟลเดอร์ Team Chat ให้ทุกคนในบริษัทเปิดไฟล์จากแชทได้ (โฟลเดอร์ย่อยของทุกห้องได้สิทธิ์ตามเอง)</p>
        <button class="mini" id="btnDriveShare">แชร์โฟลเดอร์ให้ทีม + ดูเจ้าของ</button><div id="driveShareOut" class="hint" style="margin-top:6px"></div></div>` : ''}
      ${api.mode === 'demo' ? '<div class="box"><h3>โหมดตัวอย่าง</h3><button class="danger" id="btnReset">ล้างข้อมูลตัวอย่าง</button></div>' : ''}`);
  }

  let lastQ = '';
  async function renderSearch() {
    const q = $('q').value.trim(); lastQ = q;
    if (!q) { showPanel('<div class="empty">พิมพ์คำที่ต้องการค้นหา (ข้อความ ชื่อไฟล์ หัวข้อการ์ด)</div>'); return; }
    let res = [];
    try { res = await api.search(q, $('qAll').checked ? null : S.current); } catch (e) { toast(e.message); }
    if (q !== lastQ) return;
    const name = (id) => { const c = S.channels.find((x) => x.id === id); return c ? c.icon + ' ' + c.name : id; };
    showPanel(`<div class="box"><b>พบ ${res.length} รายการ</b>${res.map((m) => `<div class="list-row res" data-goto="${m.id}" data-gch="${esc(m.channel_id)}"><div class="grow"><small>${esc(name(m.channel_id))} · ${esc(m.author_name)} · ${fmtDay(m.created_at)} ${fmtTime(m.created_at)}</small>${hi(resultText(m, q), q)}</div></div>`).join('')}</div>`);
  }
  function resultText(m, q) {
    if (m.kind === 'text') return m.body;
    const s = snippet(m) + (m.kind === 'file' ? ' ' + (m.data?.name || '') : '');
    const hit = textParts(m).find((p) => p.toLowerCase().includes(q.toLowerCase()));
    return hit && !s.toLowerCase().includes(q.toLowerCase()) ? `${s} · …${hit.slice(0, 80)}` : s;
  }
  function renderPins() {
    const pins = S.rows.filter((m) => m.pinned && !m.deleted_at);
    showPanel(`<div class="box"><b>📌 ปักหมุดในห้องนี้ (${pins.length})</b>${pins.map((m) => `<div class="list-row res" data-goto="${m.id}" data-gch="${esc(m.channel_id)}"><div class="grow"><small>${esc(m.author_name)} · ${fmtDay(m.created_at)}${m.pinned_by ? ' · ปักโดย ' + esc(m.pinned_by) : ''}</small>${esc(snippet(m))}</div></div>`).join('') || '<p class="hint">ยังไม่มี — ชี้ที่ข้อความแล้วกด 📌 ปักหมุด</p>'}</div>`);
  }

  function setView(v) {
    S.view = v; $('side').classList.remove('open');
    if (v === 'room') hidePanel(); else if (v === 'folders') renderFolders(); else if (v === 'settings') renderSettings();
    else if (v === 'search') { renderSearch(); setTimeout(() => $('q').focus(), 30); } else if (v === 'pins') renderPins();
    renderChannels();
  }

  async function openChannel(id, jumpTo) {
    const vis = visibleChannels();
    if (!vis.some((c) => c.id === id)) id = vis[0]?.id || 'general';
    const seq = ++S.openSeq;
    S.current = id; store.set('tc_channel', id); S.unread[id] = 0;
    clearCtx(); setView('room');
    try {
      const rows = await api.list(id, null, 100);
      if (seq !== S.openSeq) return; // ผู้ใช้สลับห้องระหว่างรอโหลด — ทิ้งผลของห้องเก่า
      S.rows = rows; S.hasMore = !!api.hasMore;
      await primeTokensFor(rows);
      if (seq !== S.openSeq) return;
    } catch (e) { if (seq === S.openSeq) { S.rows = []; S.hasMore = false; toast('โหลดข้อความไม่ได้: ' + e.message); } }
    renderMsgs(true);
    if (jumpTo) jump(jumpTo);
  }
  function jump(id) {
    S.highlight = id; renderMsgs(false);
    const el = $('m' + id);
    if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' }); else toast('ข้อความนั้นเก่าเกินกว่าที่โหลดไว้');
    setTimeout(() => { if (S.highlight === id) { S.highlight = null; $('m' + id)?.classList.remove('hl'); } }, 2200);
  }

  // ───────────── เปลี่ยนแปลงสด ─────────────
  function upsert(arr, row, key = 'id') { const i = arr.findIndex((x) => x[key] === row[key]); if (i >= 0) arr[i] = row; else arr.push(row); }
  async function refreshMeta() {
    try {
      const d = await api.load();
      S.channels = d.channels ?? S.channels; S.folders = d.folders ?? S.folders; S.members = d.members ?? S.members;
      S.settings = d.settings ?? S.settings; S.roomMembers = d.room_members ?? S.roomMembers; S.folderMembers = d.folder_members ?? S.folderMembers;
      if (!visibleChannels().some((c) => c.id === S.current)) openChannel(visibleChannels()[0]?.id || 'general');
      renderChannels(); renderHeader();
      if (S.view === 'folders') renderFolders(); else if (S.view === 'settings') renderSettings();
      if (!$('folderSheet').hidden) renderFolderSheet();
    } catch {}
  }
  function onChange(table, type, row) {
    if (!row) return;
    if (table === 'tc_messages') {
      const ch = roomOf(row.channel_id);
      if (row.channel_id !== S.current || !rules.canSeeRoom(me, ch)) {
        if (type === 'INSERT' && ch && rules.canSeeRoom(me, ch) && row.author_id !== me?.id) { S.unread[row.channel_id] = (S.unread[row.channel_id] || 0) + 1; renderChannels(); notifyLocal(row); }
        return;
      }
      const existed = S.rows.some((r) => r.id === row.id);
      upsert(S.rows, row); S.rows.sort((a, b) => a.id - b.id);
      if (S.view === 'room') {
        if (type === 'INSERT' && !existed) primeTokensFor([row]).then(() => { if (S.rows.some((r) => r.id === row.id) && !document.getElementById('m' + row.id)) appendMsgNode(row); });
        else updateMsgNode(row);
      } else if (S.view === 'pins') renderPins();
      if (type === 'INSERT' && row.author_id !== me?.id) { notifyLocal(row); TG?.HapticFeedback?.notificationOccurred('success'); }
    } else if (table === 'tc_channels') {
      if (row.deleted_at || !rules.canSeeRoom(me, row)) {
        const wasCurrent = S.current === row.id;
        S.channels = S.channels.filter((c) => c.id !== row.id);
        if (wasCurrent) { if (row.deleted_at) toast('ห้องนี้ถูกลบแล้ว'); openChannel(visibleChannels()[0]?.id || 'general'); }
      } else { upsert(S.channels, row); S.channels.sort((a, b) => (a.sort || 0) - (b.sort || 0)); }
      renderChannels(); if (S.view === 'folders') renderFolders();
      if (!$('folderSheet').hidden) renderFolderSheet();
    } else if (table === 'tc_folders') {
      if (row.deleted_at) S.folders = S.folders.filter((f) => String(f.id) !== String(row.id));
      else upsert(S.folders, row);
      if (S.view === 'folders') renderFolders(); if (!$('folderSheet').hidden) renderFolderSheet(); renderHeader();
    } else if (table === 'tc_room_members' || table === 'tc_folder_members') {
      refreshMeta();
    } else if (table === 'tc_members') {
      if (type === 'DELETE' && row.user_id) {
        S.members = S.members.filter((m) => m.user_id !== row.user_id);
        S.roomMembers = S.roomMembers.filter((r) => r.user_id !== row.user_id);
        S.folderMembers = S.folderMembers.filter((r) => r.user_id !== row.user_id);
      } else if (row.user_id) upsert(S.members, row, 'user_id');
      renderMe(); if (S.view === 'settings') renderSettings(); renderChannels();
    } else if (table === 'tc_settings') {
      if (!row.key) return;
      S.settings[row.key] = row.value; if (S.view === 'settings') renderSettings();
    }
  }
  function notifyLocal(row) {
    if (S.mute[row.channel_id] || !document.hidden || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const c = S.channels.find((x) => x.id === row.channel_id);
    try { new Notification(`${row.author_name} · ${c ? c.name : ''}`, { body: snippet(row), icon: 'icon.png', tag: 'tc' + row.channel_id }); } catch {}
  }

  // ───────────── ส่ง/อัปโหลด ─────────────
  function setCtx(text) { $('ctxText').textContent = text; $('ctxBar').hidden = false; $('txt').focus(); }
  function clearCtx() { S.reply = null; if (S.editing) { S.editing = null; $('txt').value = ''; } $('ctxBar').hidden = true; }

  async function send(msg) {
    const row = await run('send', { channel_id: S.current, ...msg });
    if (row && row.id && !S.rows.some((r) => r.id === row.id)) { await primeTokensFor([row]); if (!S.rows.some((r) => r.id === row.id)) onChange('tc_messages', 'INSERT', row); }
    return row;
  }
  async function uploadOne(file) {
    if (!file.type && MIME[extOf(file.name)]) file = new File([file], file.name, { type: MIME[extOf(file.name)] });
    const c = room(), f = S.folders.find((x) => x.drive_id === c?.drive_folder_id && rules.canSeeFolder(me, x, roomOf));
    $('uploadBar').hidden = false;
    $('uploadText').textContent = `กำลังอัปโหลด ${file.name} → ${f ? '📁 ' + f.name : 'Google Drive (โฟลเดอร์หลัก)'}`;
    $('uploadPct').style.width = '0';
    try { return await api.upload(file, (p) => ($('uploadPct').style.width = p + '%'), S.current); }
    finally { $('uploadBar').hidden = true; }
  }

  // ───────────── ฟอร์มการ์ด ─────────────
  const CARD_FORMS = {
    report: () => `<h3>🏗️ รายงานหน้างาน</h3>
      <div class="two"><label>วันที่<input name="date" type="date" value="${today()}" required></label><label>ช่าง<input name="tech" value="${esc(me.name)}" placeholder="ชื่อช่าง (หลายคนคั่นด้วย ,)" list="dlMembers"></label></div>
      <label>ชื่อไซต์<input name="site" required value="${esc(room()?.name || '')}"></label>
      <label>ความคืบหน้า <output id="pctOut">50</output>%<input name="pct" type="range" min="0" max="100" step="5" value="50"></label>
      <label>หมายเหตุ<textarea name="note" rows="2" placeholder="ติดตั้งแผงแถว 1–3 เสร็จ"></textarea></label>
      <label>รูปหน้างาน (เลือกได้หลายรูป)<input name="photos" type="file" accept="image/*" multiple></label>`,
    approval: () => `<h3>✅ ขออนุมัติ</h3>
      <label>เรื่อง<input name="title" required placeholder="เช่น ขอเบิกสาย PV 4 mm² 2 ม้วน"></label>
      <label>รายละเอียด<textarea name="detail" rows="2"></textarea></label>
      <p class="hint">ผู้อนุมัติได้: ${{ admin: 'ผู้ดูแลเท่านั้น', approvers: 'ผู้ดูแล + ผู้ที่ได้สิทธิ์อนุมัติ', all: 'ทุกคน' }[S.settings.approve_policy || 'admin']}</p>`,
    checklist: () => `<h3>☑️ เช็กลิสต์</h3>
      <label>หัวข้อ<input name="title" required placeholder="เช่น ตรวจก่อนจ่ายไฟ"></label>
      <label>รายการ (1 บรรทัด = 1 ข้อ)<textarea name="items" rows="5" required placeholder="วัด Voc ทุก string&#10;ขันแน่นขั้วต่อ MC4&#10;ติดป้ายเตือนตู้ DC"></textarea></label>`,
    workorder: () => `<h3>🛠️ ใบงาน</h3>
      <label>งาน<input name="title" required placeholder="เช่น เดินสาย DC string 3–4"></label>
      <div class="two"><label>ช่างที่รับงาน<input name="assignee" required list="dlMembers" placeholder="เลือก/พิมพ์ชื่อ"></label><label>กำหนดเสร็จ<input name="due" type="date" value="${today()}"></label></div>
      <label>สถานที่<input name="location" value="${esc(room()?.name || '')}"></label>
      <label>รายละเอียด<textarea name="detail" rows="2"></textarea></label>`,
    appointment: () => `<h3>📅 นัดหมาย</h3>
      <label>เรื่อง<input name="title" required placeholder="เช่น สำรวจหลังคา"></label>
      <div class="two"><label>วันที่<input name="date" type="date" value="${today()}" required></label><label>เวลา<input name="time" type="time" value="09:00"></label></div>
      <label>สถานที่<input name="place"></label>
      <label>ผู้เข้าร่วม<input name="attendees" placeholder="ชื่อ คั่นด้วย ,"></label>`,
  };
  function openCardForm(type) {
    const f = $('fCard'); f.dataset.type = type;
    f.innerHTML = CARD_FORMS[type]() + `<datalist id="dlMembers">${S.members.map((m) => `<option value="${esc(m.name)}">`).join('')}</datalist>
      <div class="row"><button type="button" class="ghost" data-close>ยกเลิก</button><button class="primary">ส่ง</button></div>`;
    const pct = f.elements.pct; if (pct) pct.oninput = () => ($('pctOut').textContent = pct.value);
    sheet('cardMenu', false); sheet('cardForm', true);
    setTimeout(() => f.querySelector('input:not([type=date]):not([type=range])')?.focus(), 30);
  }
  async function submitCard(e) {
    e.preventDefault();
    const f = e.target, el = f.elements, type = f.dataset.type, btn = e.submitter || f.querySelector('.primary');
    const v = (n) => (el[n]?.value || '').trim();
    btn.disabled = true;
    try {
      let data;
      if (type === 'report') {
        data = { date: v('date'), tech: v('tech'), site: v('site'), pct: +el.pct.value, note: v('note'), photos: [] };
        for (const file of [...el.photos.files]) data.photos.push(await uploadOne(file));
      } else if (type === 'approval') data = { title: v('title'), detail: v('detail'), status: 'pending' };
      else if (type === 'checklist') {
        const items = v('items').split('\n').map((s) => s.trim()).filter(Boolean).map((t) => ({ t, done: false }));
        if (!items.length) throw new Error('ใส่รายการอย่างน้อย 1 ข้อ');
        data = { title: v('title'), items };
      } else if (type === 'workorder') data = { title: v('title'), assignee: v('assignee'), due: v('due'), location: v('location'), detail: v('detail'), status: 'open' };
      else if (type === 'appointment') data = { title: v('title'), date: v('date'), time: v('time'), place: v('place'), attendees: v('attendees'), going: [] };
      await send({ kind: type, data });
      sheet('cardForm', false);
    } catch (err) { toast(err.message, 4500); } finally { btn.disabled = false; }
  }

  // ───────────── ห้อง / โฟลเดอร์ ─────────────
  let roomEditId = null, roomIcon = '💬';
  const syncRoomVis = (vis) => { $('roomMemberPick').hidden = vis !== 'selected'; };
  function openRoomForm(c) {
    roomEditId = c ? c.id : null; roomIcon = c ? c.icon : '🏗️';
    const f = $('fRoom');
    $('roomFormTitle').textContent = c ? 'ตั้งค่าห้อง' : 'ห้องใหม่';
    f.elements.name.value = c ? c.name : '';
    f.elements.notify.checked = c ? c.notify !== false : true;
    f.elements.folder.checked = !c;
    $('roomFolderRow').hidden = !!c;
    $('btnRoomDelete').hidden = !c || c.id === 'general';
    const vis = c?.visibility || 'all';
    f.elements.vis.value = vis;
    const picked = c ? S.roomMembers.filter((r) => r.channel_id === c.id).map((r) => r.user_id) : (emailMembers().some((m) => m.user_id === me.id) ? [me.id] : []);
    $('roomMemberPick').innerHTML = memberPickHtml(picked, 'ผู้สร้างห้องและผู้ดูแลเห็นห้องนี้เสมอ ไม่ต้องติ๊ก');
    syncRoomVis(vis);
    $('emojiPick').innerHTML = ICONS.map((i) => `<button type="button" data-icon="${i}" class="${i === roomIcon ? 'sel' : ''}">${i}</button>`).join('');
    sheet('roomForm', true); setTimeout(() => f.elements.name.focus(), 30);
  }
  function syncRoomMembersLocal(channelRow, vis, memberIds) {
    S.roomMembers = S.roomMembers.filter((r) => r.channel_id !== channelRow.id);
    if (vis === 'selected') for (const uid of new Set([channelRow.created_by, ...(memberIds || [])])) if (uid) S.roomMembers.push({ channel_id: channelRow.id, user_id: uid });
  }
  async function submitRoom(e) {
    e.preventDefault();
    const el = e.target.elements, name = el.name.value.trim();
    const vis = el.vis.value;
    const memberIds = vis === 'selected' ? pickedMembers('roomMemberPick') : [];
    if (roomEditId) {
      try {
        const c = await run('room_update', { id: roomEditId, name, icon: roomIcon, notify: el.notify.checked, visibility: vis, member_ids: memberIds });
        syncRoomMembersLocal(c, vis, memberIds);
        onChange('tc_channels', 'UPDATE', c);
        toast('บันทึกแล้ว'); sheet('roomForm', false);
      } catch {} // run() แสดงเหตุผลบนหน้าจอแล้ว — หน้าต่างยังเปิดให้แก้ต่อ
      return;
    }
    let c;
    try { c = await run('room_create', { name, icon: roomIcon, notify: el.notify.checked, visibility: vis, member_ids: memberIds }); }
    catch { return; } // run() โชว์ toast แล้ว
    syncRoomMembersLocal(c, vis, memberIds);
    onChange('tc_channels', 'INSERT', c);
    if (el.folder.checked) {
      try {
        const f = await run('folder_create', { channel_id: c.id, job: name, visibility: vis, member_ids: memberIds });
        onChange('tc_folders', 'INSERT', f);
      } catch (err) {
        // ห้องสร้างสำเร็จแล้ว — ปิดหน้าต่างเลยไม่ให้กดซ้ำจนห้องซ้ำ และบอกชัดว่าโฟลเดอร์ยังไม่ได้สร้าง
        toast(`สร้างห้อง "${c.name}" แล้ว แต่สร้างโฟลเดอร์ไม่สำเร็จ: ${err.message} — สร้างภายหลังได้ที่ปุ่ม 📁 หัวห้อง`, 6500);
      }
    }
    sheet('roomForm', false);
    openChannel(c.id);
  }

  // โฟลเดอร์: ผู้สร้างโฟลเดอร์ (หรือผู้ดูแล) เปลี่ยนชื่อ/ลบ/เลือกผู้เห็นได้
  let folderEditId = null;
  const syncFolderVis = (vis) => { $('folderMemberPick').hidden = vis !== 'selected'; };
  function renderFolderSheet() {
    const c = room(); if (!c) return;
    const canUse = rules.canEditRoom(me, c);
    const fs = S.folders.filter((f) => f.channel_id === c.id && !f.deleted_at && rules.canSeeFolder(me, f, roomOf));
    $('folderList').innerHTML = fs.length ? fs.map((f) => `<div class="list-row"><input type="radio" name="useFolder" data-usefolder="${esc(f.drive_id)}" ${c.drive_folder_id === f.drive_id ? 'checked' : ''} ${canUse ? '' : 'disabled title="เลือกโฟลเดอร์เก็บไฟล์ได้เฉพาะผู้สร้างห้องหรือผู้ดูแล"'} style="width:auto"><div class="grow"><b>${esc(f.name)}</b><small>สร้าง ${fmtDay(f.created_at)} โดย ${esc(f.created_by_name || '')}${c.drive_folder_id === f.drive_id ? ' · ● ใช้เก็บไฟล์ของห้องนี้' : ''}${(f.visibility || 'all') === 'selected' ? ' · 🔒 เฉพาะที่เลือก' : ''}</small></div><span class="folder-actions">${f.web_link ? `<a href="${esc(f.web_link)}" target="_blank" rel="noopener">เปิด ↗</a>` : '<small>(ตัวอย่าง)</small>'}${canShare(f) ? shareBtn(f.drive_id) : ''}${rules.canEditFolder(me, f) ? `<button type="button" class="mini" data-folder-edit="${esc(f.drive_id)}">✏️ แก้ไข</button><button type="button" class="mini danger-mini" data-folder-del="${esc(f.drive_id)}">🗑 ลบ</button>` : ''}</span></div>`).join('')
      : '<p class="hint">ห้องนี้ยังไม่มีโฟลเดอร์ที่เราเห็น — ไฟล์จะเข้าโฟลเดอร์หลักของ Team Chat</p>';
    const job = $('fFolder').elements.job.value.trim();
    const editing = S.folders.find((f) => String(f.id) === String(folderEditId));
    $('folderPreview').textContent = `${job || '[ชื่องาน]'} - ${editing ? editing.created_by_name : me.name}`;
    $('folderFormTitle').textContent = editing ? '📁 แก้ไขโฟลเดอร์' : '📁 โฟลเดอร์ Google Drive ของห้อง';
    $('folderSubmitBtn').textContent = editing ? 'บันทึกโฟลเดอร์' : 'สร้างโฟลเดอร์';
    $('btnFolderEditCancel').hidden = !editing;
  }
  function resetFolderForm() {
    folderEditId = null;
    const f = $('fFolder');
    f.elements.job.value = '';
    f.elements.fvis.value = 'all';
    $('folderMemberPick').innerHTML = memberPickHtml([], 'ผู้สร้างโฟลเดอร์และผู้ดูแลเห็นเสมอ ไม่ต้องติ๊ก');
    syncFolderVis('all');
    renderFolderSheet();
  }
  function startFolderEdit(driveId) {
    const f = S.folders.find((x) => String(x.drive_id) === String(driveId));
    if (!f) { toast('ไม่พบโฟลเดอร์นี้ในห้องปัจจุบัน'); return; }
    if (!rules.canEditFolder(me, f)) { toast('แก้ไขโฟลเดอร์ได้เฉพาะผู้สร้างโฟลเดอร์หรือผู้ดูแล'); return; }
    folderEditId = f.id;
    const form = $('fFolder');
    form.elements.job.value = jobPart(f);
    form.elements.fvis.value = f.visibility || 'all';
    $('folderMemberPick').innerHTML = memberPickHtml(S.folderMembers.filter((r) => String(r.folder_id) === String(f.id)).map((r) => r.user_id), 'ผู้สร้างโฟลเดอร์และผู้ดูแลเห็นเสมอ ไม่ต้องติ๊ก');
    syncFolderVis(f.visibility || 'all');
    sheet('folderSheet', true);
    renderFolderSheet();
    setTimeout(() => form.elements.job.focus(), 30);
  }
  function syncFolderMembersLocal(folderRow, vis, memberIds) {
    S.folderMembers = S.folderMembers.filter((r) => String(r.folder_id) !== String(folderRow.id));
    if (vis === 'selected') for (const uid of new Set([folderRow.created_by, ...(memberIds || [])])) if (uid) S.folderMembers.push({ folder_id: folderRow.id, user_id: uid });
  }
  async function submitFolder(e) {
    e.preventDefault();
    const form = e.target, job = form.elements.job.value.trim();
    if (!job) { toast('ใส่ชื่องานก่อน'); return; }
    const vis = form.elements.fvis.value;
    const memberIds = vis === 'selected' ? pickedMembers('folderMemberPick') : [];
    try {
      if (folderEditId) {
        const f = await run('folder_update', { id: folderEditId, job, visibility: vis, member_ids: memberIds });
        syncFolderMembersLocal(f, vis, memberIds);
        onChange('tc_folders', 'UPDATE', f);
        toast(`แก้ไขโฟลเดอร์ "${f.name}" แล้ว`);
        resetFolderForm();
      } else {
        const f = await run('folder_create', { channel_id: S.current, job, visibility: vis, member_ids: memberIds });
        syncFolderMembersLocal(f, vis, memberIds);
        onChange('tc_folders', 'INSERT', f);
        const c = room();
        if (c && rules.canEditRoom(me, c)) { c.drive_folder_id = f.drive_id; renderChannels(); }
        toast(`สร้างโฟลเดอร์ "${f.name}" แล้ว`);
        resetFolderForm();
      }
    } catch {} // run() แสดงเหตุผลบนหน้าจอแล้ว
  }
  async function deleteFolderByDriveId(driveId) {
    const f = S.folders.find((x) => String(x.drive_id) === String(driveId));
    if (!f) return;
    const warn = api.mode === 'demo'
      ? `ลบโฟลเดอร์ "${f.name}" ออกจากรายการตัวอย่าง?`
      : `ลบโฟลเดอร์ "${f.name}"?\nโฟลเดอร์ใน Google Drive จะถูกย้ายไปถังขยะ (กู้คืนได้จากถังขยะของ Drive ภายใน 30 วัน)\nไฟล์ที่แนบไว้ในแชทจะเปิดผ่าน Team Chat ไม่ได้อีก`;
    if (!confirm(warn)) return;
    try {
      const gone = await run('folder_delete', { id: f.id });
      onChange('tc_folders', 'UPDATE', gone);
      if (String(folderEditId) === String(f.id)) folderEditId = null;
      toast(`ลบโฟลเดอร์ "${f.name}" แล้ว`);
      renderFolderSheet();
      if (S.view === 'folders') renderFolders();
    } catch {} // run() แสดงเหตุผลบนหน้าจอแล้ว
  }

  // ───────────── คัดลอก / ดาวน์โหลด ─────────────
  async function copyText(text, msg = '📋 คัดลอกข้อความแล้ว') {
    try { await navigator.clipboard.writeText(text); toast(msg); return; } catch {}
    // วิธีสำรอง (เบราว์เซอร์/Telegram ที่ไม่ให้ใช้ clipboard API)
    const ta = Object.assign(document.createElement('textarea'), { value: text });
    ta.style.cssText = 'position:fixed;top:-1000px;opacity:0'; document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch {}
    ta.remove();
    toast(ok ? msg : 'คัดลอกไม่ได้ในหน้านี้ — กดค้างที่ข้อความเพื่อคัดลอกแทน', ok ? 2800 : 4000);
  }
  async function copyImage(url) {
    try {
      let blob = await (await fetch(url)).blob();
      if (blob.type !== 'image/png') { // คลิปบอร์ดรับแน่นอนแค่ PNG
        const bmp = await createImageBitmap(blob), c = document.createElement('canvas');
        c.width = bmp.width; c.height = bmp.height; c.getContext('2d').drawImage(bmp, 0, 0);
        blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      }
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      toast('📋 คัดลอกรูปแล้ว — ไปวาง (Ctrl+V) ที่ไหนก็ได้');
    } catch { toast('คัดลอกรูปไม่ได้ในหน้านี้ — กดค้างที่รูปแล้วเลือก "คัดลอกรูปภาพ" แทน', 5000); }
  }
  async function downloadUrl(url, name) {
    try {
      const b = await (await fetch(url)).blob(), a = document.createElement('a');
      a.href = URL.createObjectURL(b); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch { window.open(url, '_blank'); }
  }

  // ───────────── events ─────────────
  function bind() {
    const txt = $('txt');
    const grow = () => { txt.style.height = 'auto'; txt.style.height = Math.min(140, txt.scrollHeight) + 'px'; };
    txt.addEventListener('input', grow);
    txt.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('btnSend').click(); }
      if (e.key === 'Escape') clearCtx();
    });
    $('btnSend').onclick = async () => {
      const t = txt.value.trim(); if (!t) return;
      try {
        if (S.editing) { await run('edit', { id: S.editing.id, body: t }); S.editing = null; txt.value = ''; clearCtx(); }
        else { const reply_to = S.reply?.id || null; txt.value = ''; grow(); clearCtx(); try { await send({ kind: 'text', body: t, reply_to }); } catch { txt.value = t; } }
        grow();
      } catch {}
    };
    $('ctxCancel').onclick = clearCtx;
    $('btnAttach').onclick = () => $('file').click();
    async function sendFiles(list) {
      for (const f of list) { try { const info = await uploadOne(f); await send({ kind: 'file', body: '', data: info, reply_to: S.reply?.id || null }); } catch (err) { toast(err.message, 4500); } }
      clearCtx();
    }
    $('file').onchange = async (e) => { const fs = [...e.target.files]; e.target.value = ''; await sendFiles(fs); };
    // วางรูป/ไฟล์ (Ctrl+V) · ภาพหน้าจอที่คัดลอกมาจะได้ชื่อ ภาพ_วันที่_เวลา.png
    document.addEventListener('paste', (e) => {
      if (S.view !== 'room' || !me || !$('loginForm').hidden || e.target.closest?.('.sheet')) return;
      const fs = [...(e.clipboardData?.items || [])].filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter(Boolean);
      if (!fs.length) return;
      e.preventDefault();
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
      sendFiles(fs.map((f, i) => (/^image\.\w+$/.test(f.name) || !f.name ? new File([f], `ภาพ_${stamp}${fs.length > 1 ? '_' + (i + 1) : ''}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: f.type }) : f)));
      toast(`กำลังส่ง ${fs.length} ไฟล์ที่วาง…`);
    });
    // ลากไฟล์มาวางในแชท
    const chat = document.querySelector('.chat');
    chat.addEventListener('dragover', (e) => { if (S.view === 'room' && [...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); chat.classList.add('drop'); } });
    chat.addEventListener('dragleave', (e) => { if (!chat.contains(e.relatedTarget)) chat.classList.remove('drop'); });
    chat.addEventListener('drop', (e) => { chat.classList.remove('drop'); const fs = [...(e.dataTransfer?.files || [])]; if (S.view === 'room' && fs.length) { e.preventDefault(); sendFiles(fs); } });
    // ดูรูป: คัดลอก · ดาวน์โหลด · ปิด
    $('vClose').onclick = () => ($('viewer').hidden = true);
    $('vCopy').onclick = () => copyImage($('viewerImg').src);
    $('vDown').onclick = () => downloadUrl($('viewerImg').src, $('viewerImg').dataset.name || 'image.png');
    $('btnCards').onclick = () => sheet('cardMenu', true);
    $('btnMenu').onclick = () => $('side').classList.toggle('open');
    $('btnNewRoom').onclick = () => openRoomForm(null);
    $('btnRoomMenu').onclick = () => { const c = room(); if (rules.canEditRoom(me, c)) openRoomForm(c); else toast('แก้ไขห้องได้เฉพาะผู้สร้างห้อง (' + (c.created_by_name || '-') + ') หรือผู้ดูแล'); };
    $('btnMeeting').onclick = () => { const c = room(); window.open('meeting.html?ch=' + encodeURIComponent(c.id) + '&name=' + encodeURIComponent(c.name), '_blank'); };
    $('btnRoomDelete').onclick = async () => {
      const c = room(); if (!confirm(`ลบห้อง "${c.name}"?\nข้อความจะถูกซ่อน ไฟล์ใน Google Drive ยังอยู่ครบ`)) return;
      try { await run('room_delete', { id: c.id }); sheet('roomForm', false); } catch {}
    };
    $('btnFolder').onclick = () => { resetFolderForm(); sheet('folderSheet', true); };
    $('btnFolderEditCancel').onclick = () => resetFolderForm();
    $('fFolder').elements.job.oninput = renderFolderSheet;
    $('fFolder').onsubmit = submitFolder;
    $('fRoom').elements.vis.forEach((r) => r.addEventListener('change', () => syncRoomVis(r.value)));
    $('fFolder').elements.fvis.forEach((r) => r.addEventListener('change', () => syncFolderVis(r.value)));
    $('btnBell').onclick = async () => {
      const id = S.current; S.mute[id] = !S.mute[id]; if (!S.mute[id]) delete S.mute[id]; store.set('tc_mute', S.mute);
      if (!S.mute[id] && typeof Notification !== 'undefined' && Notification.permission === 'default') await Notification.requestPermission();
      toast(S.mute[id] ? '🔕 ปิดแจ้งเตือนห้องนี้บนเครื่องนี้' : '🔔 เปิดแจ้งเตือนห้องนี้'); renderChannels();
    };
    $('btnSearch').onclick = () => setView(S.view === 'search' ? 'room' : 'search');
    $('btnSearchClose').onclick = () => setView('room');
    let qT; $('q').oninput = () => { clearTimeout(qT); qT = setTimeout(renderSearch, 250); };
    $('qAll').onchange = renderSearch;
    $('btnPins').onclick = () => setView(S.view === 'pins' ? 'room' : 'pins');
    $('fCard').onsubmit = submitCard;
    $('fRoom').onsubmit = submitRoom;

    document.addEventListener('click', async (e) => {
      if (e.target.classList.contains('sheet')) { e.target.hidden = true; return; }
      if (e.target.id === 'viewer' || e.target.id === 'viewerImg') { $('viewer').hidden = true; return; }
      if (e.target.closest('#viewer')) return;
      const t = e.target.closest('[data-ch],[data-view],[data-card],[data-close],[data-act],[data-card-act],[data-img],[data-jump],[data-goto],[data-icon],[data-usefolder],[data-share],[data-folder-edit],[data-folder-del],[data-save-name],[data-remove-member],#btnLogout,#btnReset,#btnNotifPerm,#btnDriveShare,#btnOlder');
      if (!t) { const b = e.target.closest('.bubble'); if (b) { const m = b.parentElement; document.querySelectorAll('.m.act').forEach((x) => x !== m && x.classList.remove('act')); m.classList.toggle('act'); } return; }
      const id = t.dataset.id ? +t.dataset.id : null;
      if (t.id === 'btnOlder') loadOlder();
      else if (t.dataset.folderEdit) { const gch = t.dataset.gch; if (gch && gch !== S.current) { await openChannel(gch); } startFolderEdit(t.dataset.folderEdit); }
      else if (t.dataset.folderDel) deleteFolderByDriveId(t.dataset.folderDel);
      else if (t.dataset.saveName) {
        const uid = t.dataset.saveName;
        const inp = [...document.querySelectorAll('[data-name-for]')].find((x) => x.dataset.nameFor === uid);
        const nm = inp?.value.trim();
        if (!nm) { toast('ใส่ชื่อผู้ใช้ก่อนบันทึก'); return; }
        run('member_role', { user_id: uid, name: nm }).then((m) => { onChange('tc_members', 'UPDATE', m); toast('บันทึกชื่อแล้ว'); }).catch(() => renderSettings());
      }
      else if (t.dataset.removeMember) {
        const uid = t.dataset.removeMember;
        const m = S.members.find((x) => x.user_id === uid);
        if (!confirm(`ถอด "${m?.name || uid}" (${uid}) ออกจากทีม?\nคนนี้จะล็อกอินเข้าแอปไม่ได้อีก · ข้อความเดิมยังอยู่`) ) return;
        run('member_remove', { user_id: uid }).then(() => {
          S.members = S.members.filter((x) => x.user_id !== uid);
          S.roomMembers = S.roomMembers.filter((x) => x.user_id !== uid);
          S.folderMembers = S.folderMembers.filter((x) => x.user_id !== uid);
          renderSettings(); renderChannels(); toast('ถอดออกจากทีมแล้ว');
        }).catch(() => renderSettings());
      }
      else if (t.dataset.ch) openChannel(t.dataset.ch);
      else if (t.dataset.view) setView(t.dataset.view);
      else if (t.dataset.card) openCardForm(t.dataset.card);
      else if (t.hasAttribute('data-close')) t.closest('.sheet').hidden = true;
      else if (t.dataset.icon) { roomIcon = t.dataset.icon; $('emojiPick').querySelectorAll('button').forEach((b) => b.classList.toggle('sel', b === t)); }
      else if (t.dataset.cardAct) { e.preventDefault(); run('card', { id, action: t.dataset.cardAct, value: t.dataset.cardAct === 'check' ? +t.dataset.v : t.dataset.v }).catch(() => {}); }
      else if (t.dataset.act) {
        const m = S.rows.find((x) => x.id === id); if (!m) return;
        if (t.dataset.act === 'reply') { S.editing = null; S.reply = m; setCtx(`↩ ตอบกลับ ${m.author_name}: ${snippet(m)}`); }
        else if (t.dataset.act === 'copy') {
          const d = m.data || {};
          if (m.kind === 'text') copyText(m.body);
          else if (isViewableImage(mimeOf(d))) copyImage(api.fileUrl(d));
          else copyText(d.web_link || api.fileUrl(d), 'คัดลอกลิงก์ไฟล์แล้ว');
        }
        else if (t.dataset.act === 'edit') { S.reply = null; S.editing = m; $('txt').value = m.body; setCtx('✏️ กำลังแก้ไขข้อความ (Esc = ยกเลิก)'); }
        else if (t.dataset.act === 'delete') { if (confirm('ลบข้อความนี้?')) run('delete', { id }).catch(() => {}); }
        else if (t.dataset.act === 'pin') run('pin', { id, pinned: !m.pinned }).then(() => toast(m.pinned ? 'เลิกปักหมุดแล้ว' : '📌 ปักหมุดแล้ว')).catch(() => {});
      }
      else if (t.dataset.img) { $('viewerImg').src = t.dataset.img; $('viewerImg').dataset.name = t.dataset.name || 'image.png'; $('viewer').hidden = false; }
      else if (t.dataset.jump) jump(+t.dataset.jump);
      else if (t.dataset.goto) { const ch = t.dataset.gch; if (ch === S.current && S.rows.some((r) => r.id === +t.dataset.goto)) { setView('room'); jump(+t.dataset.goto); } else openChannel(ch, +t.dataset.goto); }
      else if (t.dataset.share) shareFolder(t);
      else if (t.dataset.usefolder) run('use_folder', { channel_id: S.current, drive_id: t.dataset.usefolder }).then((c) => { onChange('tc_channels', 'UPDATE', c); toast('ไฟล์ของห้องนี้จะเก็บในโฟลเดอร์ที่เลือก'); }).catch(() => {});
      else if (t.id === 'btnLogout') { saveMe(null); if (api.signOut) await api.signOut(); location.reload(); }
      else if (t.id === 'btnReset' && confirm('ล้างข้อมูลตัวอย่างทั้งหมดในเครื่องนี้?')) api.reset();
      else if (t.id === 'btnNotifPerm' && typeof Notification !== 'undefined') { await Notification.requestPermission(); renderSettings(); }
      else if (t.id === 'btnDriveShare') {
        const out = $('driveShareOut'); out.textContent = 'กำลังแชร์…'; t.disabled = true;
        try {
          const r = await run('drive_share', {});
          out.innerHTML = `เจ้าของโฟลเดอร์: <b>${esc(r.owner)}</b><br>` + r.results.map((x) => `${x.ok ? '✔' : '✖'} ${esc(x.target)}${x.error ? ' — ' + esc(x.error) : ''}`).join('<br>')
            + (r.link ? `<br><a href="${esc(r.link)}" target="_blank" rel="noopener">เปิดโฟลเดอร์ ↗</a>` : '');
        } catch (err) { out.textContent = '✖ ' + err.message; } finally { t.disabled = false; }
      }
    });
    document.addEventListener('change', (e) => {
      const t = e.target;
      if (t.name === 'vis') syncRoomVis(t.value);
      else if (t.name === 'fvis') syncFolderVis(t.value);
      else if (t.id === 'selPolicy') run('setting', { key: 'approve_policy', value: t.value }).then(() => toast('บันทึกสิทธิ์อนุมัติแล้ว')).catch(() => renderSettings());
      else if (t.dataset.role) run('member_role', { user_id: t.dataset.role, role: t.value }).then((m) => { onChange('tc_members', 'UPDATE', m); toast('เปลี่ยนบทบาทแล้ว'); }).catch(() => renderSettings());
      else if (t.dataset.approver) run('member_role', { user_id: t.dataset.approver, approver: t.checked }).then((m) => { onChange('tc_members', 'UPDATE', m); toast('บันทึกสิทธิ์อนุมัติแล้ว'); }).catch(() => renderSettings());
    });
    document.addEventListener('submit', async (e) => {
      if (e.target.id !== 'fInvite') return;
      e.preventDefault();
      const f = e.target.elements, btn = e.target.querySelector('button[type=submit]');
      btn.disabled = true;
      try {
        const r = await run('member_invite', { email: f.invEmail.value, name: f.invName.value, role: f.invRole.value });
        const m = r.member || r;
        if (m && m.user_id) onChange('tc_members', 'INSERT', m);
        toast(api.mode === 'demo'
          ? `เพิ่ม ${m.email || m.user_id} ลงรายชื่อตัวอย่างแล้ว (ยังไม่ส่งอีเมลจริง)`
          : `ส่งคำเชิญตั้งรหัสผ่านไปที่ ${m.email || m.user_id} แล้ว — ผู้ใช้เข้าแอปได้เมื่อตั้งรหัสเสร็จ`, 6500);
        renderSettings();
      } catch { renderSettings(); } finally { btn.disabled = false; }
    });
    $('fLogin').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target.elements, errEl = $('loginError'), btn = $('loginSubmit');
      errEl.textContent = ''; btn.disabled = true;
      try {
        if (api.mode === 'demo') {
          const acc = DEMO_ACCOUNTS.find((a) => a.email === f.demoUser.value) || DEMO_ACCOUNTS[0];
          me = { id: acc.email, email: acc.email, name: acc.name };
          saveMe(me);
        } else {
          const email = f.email.value.trim().toLowerCase();
          me = await api.signIn(email, f.password.value);
          me.id = email; me.email = email; // ชื่อที่แสดงจริงมาจาก tc_members หลัง hello
        }
        sheet('loginForm', false);
        start();
      } catch (err) {
        errEl.textContent = '✖ ' + err.message;
        toast('เข้าใช้ไม่ได้: ' + err.message, 6000);
      } finally { btn.disabled = false; }
    };
  }

  // ดึงข้อมูลเป็นรอบเป็นตาข่ายรอง (Realtime หลุด/Telegram ไม่มี realtime ของผู้ใช้ล็อกอินอีเมล)
  let pollTimer = null, pollBusy = false;
  async function pollNow() {
    if (pollBusy || !me || document.hidden || S.view === 'settings') return;
    pollBusy = true;
    try {
      const before = new Map(S.rows.map((r) => [r.id, JSON.stringify(r)]));
      await refreshMeta();
      const rows = await api.list(S.current, null, 100);
      await primeTokensFor(rows.filter((r) => !before.has(r.id)));
      for (const row of rows.slice().sort((a, b) => a.id - b.id)) {
        if (row.channel_id !== S.current) continue;
        const prev = before.get(row.id);
        if (prev === undefined) {
          if (!S.rows.some((r) => r.id === row.id)) { S.rows.push(row); S.rows.sort((a, b) => a.id - b.id); if (S.view === 'room') appendMsgNode(row); }
        } else if (prev !== JSON.stringify(row)) {
          upsert(S.rows, row); if (S.view === 'room') updateMsgNode(row);
        }
      }
    } catch {} finally { pollBusy = false; }
  }
  function startPolling() {
    if (api.mode === 'demo') return;
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(pollNow, TG ? 12000 : 30000);
  }

  async function start() {
    try {
      const m = await api.op('hello', {});
      if (m && m.user_id) { upsert(S.members, m, 'user_id'); if (m.name) me.name = m.name; if (m.email) me.email = m.email; }
    } catch (e) {
      toast('เข้าใช้ไม่ได้: ' + e.message, 6000);
      if (api.mode !== 'demo' && !TG) {
        // เซสชันอีเมลที่ไม่อยู่ในรายชื่อทีม/หมดอายุ: ออกจากระบบแล้วกลับไปหน้าเข้าใช้
        saveMe(null); me = null;
        if (api.signOut) { try { await api.signOut(); } catch {} }
        sheet('loginForm', true);
        return;
      }
    }
    try {
      const d = await api.load();
      S.channels = d.channels || []; S.folders = d.folders || []; S.members = d.members || S.members; S.settings = d.settings || {};
      S.roomMembers = d.room_members || []; S.folderMembers = d.folder_members || [];
    } catch (e) {
      toast('เชื่อมต่อเซิร์ฟเวอร์ไม่ได้: ' + e.message, 6000);
      S.channels = [{ id: 'general', name: 'ทั่วไป', icon: '💬', visibility: 'all' }];
    }
    renderMe();
    api.subscribe(onChange);
    startPolling();
    openChannel(S.current);
  }

  // ───────────── boot ─────────────
  $('ver').textContent = VERSION;
  $('modeBadge').textContent = api.mode === 'demo' ? 'โหมดตัวอย่าง (เก็บในเครื่อง)' : 'เชื่อม Supabase + Drive';
  if (TG) { TG.ready(); TG.expand(); document.documentElement.dataset.theme = TG.colorScheme; }
  bind();
  if (api.mode === 'demo') {
    $('loginFieldsAuth').hidden = true;
    $('loginFieldsDemo').hidden = false;
    // ปิดช่องอีเมล/รหัสผ่านที่ซ่อนอยู่ ไม่งั้น HTML5 validation จะบล็อกการส่งฟอร์มตัวอย่าง
    document.querySelectorAll('#loginFieldsAuth input').forEach((i) => { i.disabled = true; });
    $('demoUserSel').innerHTML = DEMO_ACCOUNTS.map((a) => `<option value="${esc(a.email)}">${esc(a.name)} — ${esc(a.email)}${a.role === 'admin' ? ' (ผู้ดูแล)' : ''}</option>`).join('');
    $('loginHint').textContent = 'โหมดตัวอย่าง — เลือกบัญชีเพื่อลองมุมมองของแต่ละคน: ห้อง “เฉพาะคนที่เลือก” จะเห็นต่างกันตามบัญชี · ข้อมูลเก็บในเบราว์เซอร์นี้เท่านั้น';
    $('loginSubmit').textContent = 'เข้าใช้ (ตัวอย่าง)';
  }
  const showLogin = () => { sheet('loginForm', true); setTimeout(() => (api.mode === 'demo' ? $('demoUserSel') : $('fLogin').elements.email)?.focus(), 50); };
  if (TG || api.mode === 'demo') {
    me = loadMe();
    if (me) start(); else showLogin();
  } else {
    // โหมดจริงทางเบราว์เซอร์: เซสชัน Supabase Auth คือตัวตัดสินว่าเข้าใช้อยู่หรือไม่
    api.sessionUser()
      .then((u) => { if (u) { me = u; start(); } else showLogin(); })
      .catch(() => showLogin());
  }
})();
