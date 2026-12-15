// Team Chat · Supabase Edge Function "teamchat" · โดย ลุงพี
// deploy:  npx supabase functions deploy teamchat --no-verify-jwt   (ตรวจสิทธิ์เองในโค้ด: Telegram initData หรือรหัสทีม)
//
// เส้นทาง
//   POST /op/<ชื่อ>    คำสั่งเขียนทั้งหมด (กติกาเดียวกับโหมดตัวอย่างใน web/app.js)
//        hello · send · edit · delete · pin · card · room_create · room_update · room_delete
//        folder_create · folder_update · folder_delete · use_folder
//        member_role · member_invite · member_remove · setting · file_tokens
//        meeting_config_get/set · meeting_start · meeting_append · meeting_end · meeting_transcript_get (ต้นฉบับใน Drive)
//   POST /read/load · /read/list · /read/search   อ่านข้อมูล (กรองห้อง/โฟลเดอร์ที่ผู้ใช้เห็นได้ที่เซิร์ฟเวอร์)
//   POST /upload       อัปไฟล์ขึ้นโฟลเดอร์ Drive ของห้อง (multipart: file, channel_id)
//   GET  /file?id=&t=  ส่งไฟล์จาก Drive กลับมาแสดง (ต้องมี token จาก file_tokens และเห็นห้องของไฟล์นั้น)
//   POST /tg-webhook   รับข้อความจากกลุ่ม Telegram เข้าห้องแชท (setWebhook + secret_token) — ไม่แตะต้องส่วน Telegram
//
// ตัวตน: ทางเบราว์เซอร์ = Supabase Auth (อีเมล+รหัสผ่าน, Bearer token) โดยอีเมลต้องมีแถวใน tc_members ก่อน
//        ทาง Telegram Mini App = initData เดิมทุกอย่าง (x-tg-init-data) — รหัสทีมเดิม (TEAM_PIN) ถูกถอดออกแล้ว
//
// secrets (npx supabase secrets set ...):
//   TELEGRAM_BOT_TOKEN · TELEGRAM_CHAT_ID · TELEGRAM_WEBHOOK_SECRET · TELEGRAM_APP_LINK (ไม่บังคับ)
//   TELEGRAM_CHANNEL (ห้องที่รับข้อความจากกลุ่ม ค่าเริ่ม general) · ALLOWED_TG_IDS (ไม่บังคับ คั่นด้วย ,)
//   ADMIN_IDS (ผู้ดูแลเริ่มต้นฝั่ง Telegram เช่น tg:123456789 คั่นด้วย ,) · ADMIN_EMAILS (อีเมลผู้ดูแลเริ่มต้นเสริม คั่นด้วย , ไม่บังคับ)
//   APP_URL (ที่อยู่เว็บสำหรับลิงก์เชิญผู้ใช้ ค่าเริ่ม https://teamchat-eih.pages.dev)
//   GOOGLE_CLIENT_ID · GOOGLE_CLIENT_SECRET · GOOGLE_REFRESH_TOKEN · DRIVE_FOLDER_ID (โฟลเดอร์หลักใน Drive บริษัท)
//   MAX_UPLOAD_MB (ค่าเริ่ม 20)
import { createClient } from 'npm:@supabase/supabase-js@2.49.4';

const env = (k: string, d = '') => Deno.env.get(k) ?? d;
const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });
const BOT = env('TELEGRAM_BOT_TOKEN');
const MAX_MB = Number(env('MAX_UPLOAD_MB', '20'));
const EXT_MIME: Record<string, string> = { pdf: 'application/pdf', dwg: 'image/vnd.dwg', dxf: 'image/vnd.dxf', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed',
  zip: 'application/zip', kmz: 'application/vnd.google-earth.kmz', kml: 'application/vnd.google-earth.kml+xml', heic: 'image/heic', mov: 'video/quicktime', mp4: 'video/mp4' };
const KINDS = ['text', 'file', 'report', 'approval', 'checklist', 'workorder', 'appointment'];
const KIND_LABEL: Record<string, string> = { report: '🏗️ รายงานหน้างาน', approval: '✅ ขออนุมัติ', checklist: '☑️ เช็กลิสต์', workorder: '🛠️ ใบงาน', appointment: '📅 นัดหมาย', file: '📎' };

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type, x-tg-init-data, authorization, apikey, range',
  'access-control-expose-headers': 'content-length, content-range, accept-ranges',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, 'content-type': 'application/json; charset=utf-8' } });
class Fail extends Error { constructor(msg: string, public status = 400) { super(msg); } }
const need = (c: unknown, msg: string, status = 400) => { if (!c) throw new Fail(msg, status); };
const q = async <T>(p: PromiseLike<{ data: T; error: { message: string } | null }>) => { const r = await p; if (r.error) throw new Fail(r.error.message, 500); return r.data; };
const now = () => new Date().toISOString();

// ───────── ตรวจตัวตน ─────────
const enc = new TextEncoder();
async function hmac(key: Uint8Array, msg: string) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
}
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

type User = { id: string; name: string; email?: string; authId?: string; via?: 'tg' | 'auth' };

// สมาชิกกลุ่ม TELEGRAM_CHAT_ID เท่านั้นที่ใช้แอปได้ (จำผล 10 นาที) · ไม่ได้ตั้งกลุ่ม = ไม่ตรวจ
const memberCache = new Map<number, { ok: boolean; exp: number }>();
async function isGroupMember(uid: number) {
  const chat = env('TELEGRAM_CHAT_ID');
  if (!chat || !BOT) return true;
  const c = memberCache.get(uid);
  if (c && c.exp > Date.now()) return c.ok;
  const r = await fetch(`https://api.telegram.org/bot${BOT}/getChatMember?chat_id=${chat}&user_id=${uid}`).then((x) => x.json()).catch(() => null);
  const ok = !!r?.ok && ['creator', 'administrator', 'member', 'restricted'].includes(r.result?.status);
  memberCache.set(uid, { ok, exp: Date.now() + 10 * 60e3 });
  return ok;
}
async function whoAmI(req: Request): Promise<User | null> {
  const init = req.headers.get('x-tg-init-data');
  if (init && BOT) {
    // https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
    const p = new URLSearchParams(init);
    const hash = p.get('hash'); p.delete('hash');
    const check = [...p.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
    const secret = await hmac(enc.encode('WebAppData'), BOT);
    if (!hash || hex(await hmac(secret, check)) !== hash) return null;
    if (Date.now() / 1000 - Number(p.get('auth_date') || 0) > 86400) return null;
    const u = JSON.parse(p.get('user') || '{}');
    const allow = env('ALLOWED_TG_IDS').split(',').map((s) => s.trim()).filter(Boolean);
    if (allow.length && !allow.includes(String(u.id))) return null;
    if (!allow.length && !(await isGroupMember(u.id))) return null; // เฉพาะสมาชิกกลุ่มทีมใน Telegram
    return { id: 'tg:' + u.id, name: [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || 'Telegram', via: 'tg' };
  }
  // ทางเบราว์เซอร์: Supabase Auth access token (อีเมล+รหัสผ่าน) — อีเมลต้องอยู่ในรายชื่อ tc_members เท่านั้น
  const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (bearer) {
    try {
      const { data, error } = await db.auth.getUser(bearer);
      const em = String(data?.user?.email || '').toLowerCase();
      if (!error && em) {
        const row = await q(db.from('tc_members').select('user_id,name,email,role').eq('user_id', em).maybeSingle()) as any;
        if (!row) return null; // มีบัญชีกำหนดสิทธิ์แต่ไม่อยู่ในรายชื่อทีม = เข้าแอปไม่ได้
        return { id: em, email: em, name: row.name || em.split('@')[0], authId: data.user.id, via: 'auth' };
      }
    } catch { return null; }
    return null;
  }
  return null;
}

// ───────── กติกาสิทธิ์ (ชุดเดียวกับ web/app.js makeRules) ─────────
type Member = { user_id: string; name: string; role: string; approver: boolean };
async function member(id: string): Promise<Member> {
  const r = await q(db.from('tc_members').select('*').eq('user_id', id).maybeSingle());
  return (r as Member) || { user_id: id, name: '', role: 'member', approver: false };
}
async function rulesFor(u: User) {
  const m = await member(u.id);
  const isAdmin = m.role === 'admin';
  return {
    isAdmin,
    canEditRoom: (ch: any) => isAdmin || ch.created_by === u.id,
    async canApprove() {
      const s = await q(db.from('tc_settings').select('value').eq('key', 'approve_policy').maybeSingle()) as any;
      const p = s?.value || 'admin';
      return p === 'all' || isAdmin || (p === 'approvers' && !!m.approver);
    },
    canEditMsg: (x: any) => x.author_id === u.id && x.kind === 'text' && !x.deleted_at,
    canDeleteMsg: (x: any) => !x.deleted_at && (x.author_id === u.id || isAdmin),
    canSetStatus: (x: any) => isAdmin || x.author_id === u.id || (x.data?.assignee || '') === u.name,
  };
}

// ───────── สิทธิ์เห็นห้อง/โฟลเดอร์ (visibility: all = ทุกคนในทีมที่เห็นห้อง · selected = เฉพาะที่เลือก) ─────────
async function chan(id: string) { return q(db.from('tc_channels').select('*').eq('id', id).maybeSingle()) as Promise<any>; }
async function isAdminU(u: User) { return (await member(u.id)).role === 'admin'; }
async function canSeeRoom(u: User, c: any): Promise<boolean> {
  if (!c || c.deleted_at) return false;
  if (await isAdminU(u)) return true;
  if (c.created_by === u.id) return true;
  if ((c.visibility || 'all') !== 'selected') return true;
  const r = await q(db.from('tc_room_members').select('user_id').eq('channel_id', c.id).eq('user_id', u.id).maybeSingle());
  return !!r;
}
async function canSeeFolder(u: User, f: any): Promise<boolean> {
  if (!f || f.deleted_at) return false;
  if (!(await canSeeRoom(u, await chan(f.channel_id)))) return false;
  if (await isAdminU(u)) return true;
  if (f.created_by === u.id) return true;
  if ((f.visibility || 'all') !== 'selected') return true;
  const r = await q(db.from('tc_folder_members').select('user_id').eq('folder_id', f.id).eq('user_id', u.id).maybeSingle());
  return !!r;
}
const needSeeRoom = async (u: User, c: any) => need(await canSeeRoom(u, c), 'คุณมองไม่เห็นห้องนี้ (ห้องนี้เปิดเฉพาะคนที่ผู้สร้างเลือก)', 403);
const cleanMemberIds = async (ids: unknown): Promise<string[]> => {
  const list = [...new Set((Array.isArray(ids) ? ids : []).map((x) => String(x)))];
  const out: string[] = [];
  for (const id of list) { const m = await q(db.from('tc_members').select('user_id').eq('user_id', id).maybeSingle()); if (m) out.push(id); }
  return out;
};
async function setRoomMembers(channelId: string, creatorId: string, ids: string[]) {
  await q(db.from('tc_room_members').delete().eq('channel_id', channelId));
  const rows = [...new Set([creatorId, ...ids])].filter(Boolean).map((user_id) => ({ channel_id: channelId, user_id }));
  if (rows.length) await q(db.from('tc_room_members').insert(rows));
}
async function setFolderMembers(folderId: unknown, creatorId: string, ids: string[]) {
  await q(db.from('tc_folder_members').delete().eq('folder_id', folderId as any));
  const rows = [...new Set([creatorId, ...ids])].filter(Boolean).map((user_id) => ({ folder_id: folderId, user_id }));
  if (rows.length) await q(db.from('tc_folder_members').insert(rows));
}

// ───────── token เปิดไฟล์ (ลายเซ็น HMAC ด้วย service role key ฝั่งเซิร์ฟเวอร์เท่านั้น · อายุ 1 ชม.) ─────────
async function signFile(id: string) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const sig = hex(await hmac(enc.encode(env('SUPABASE_SERVICE_ROLE_KEY')), `${id}.${exp}`));
  return { exp, t: `${exp}.${sig}` };
}
async function verifyFileToken(id: string, t: string | null): Promise<boolean> {
  if (!t) return false;
  const [expS, sig] = t.split('.');
  const exp = Number(expS);
  if (!exp || exp < Math.floor(Date.now() / 1000) || !sig) return false;
  const expect = hex(await hmac(enc.encode(env('SUPABASE_SERVICE_ROLE_KEY')), `${id}.${exp}`));
  return sig === expect;
}

// ───────── Google Drive (OAuth refresh token ของบัญชีบริษัทที่เป็นเจ้าของโฟลเดอร์หลัก) ─────────
let gTok = { v: '', exp: 0 };
async function googleToken() {
  if (gTok.v && Date.now() < gTok.exp - 60e3) return gTok.v;
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET'), refresh_token: env('GOOGLE_REFRESH_TOKEN'), grant_type: 'refresh_token' }),
  });
  const j = await r.json();
  if (!r.ok) throw new Fail('Google token: ' + (j.error_description || j.error), 502);
  gTok = { v: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return gTok.v;
}
// ข้อความ error จาก Google Drive ที่ผู้ใช้ต้องจัดการเอง (ไฟล์ลูกในโฟลเดอร์ที่แอปไม่มีสิทธิ์เขียน)
// แปลเป็นไทยและบอกทางแก้ แทนข้อความดิบภาษาอังกฤษจาก Google
function humanDriveMsg(raw: unknown): string {
  const msg = String(raw ?? '');
  const m = msg.match(/child file\s+([\w-]+)/i);
  if (/has not granted the app/i.test(msg) && /write access to the child file/i.test(msg)) {
    const id = m ? m[1] : '-';
    return `ทำรายการนี้ไม่ได้ เพราะในโฟลเดอร์มีไฟล์ที่แอปไม่มีสิทธิ์จัดการ (ไฟล์ไอดี ${id})`
      + ` — ให้เจ้าของไฟล์ย้ายไฟล์นั้นออกจากโฟลเดอร์นี้ก่อน หรือแชร์ไฟล์ให้บัญชี peerapong@proinventive.co.th เป็นผู้แก้ไข แล้วลองใหม่`
      + (m ? ` (เปิดไฟล์นั้น: https://drive.google.com/file/d/${id}/view)` : '')
      + ` · โฟลเดอร์และไฟล์ยังอยู่ครบ ไม่ได้ถูกลบ`;
  }
  return 'Drive: ' + msg;
}
async function driveCreateFolder(name: string) {
  const r = await fetch('https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id,name,webViewLink', {
    method: 'POST', headers: { authorization: 'Bearer ' + (await googleToken()), 'content-type': 'application/json' },
    body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: env('DRIVE_FOLDER_ID') ? [env('DRIVE_FOLDER_ID')] : undefined }),
  });
  const j = await r.json();
  if (!r.ok) throw new Fail(humanDriveMsg(j.error?.message || r.status), 502);
  return j as { id: string; name: string; webViewLink: string };
}
async function drivePatch(id: string, body: any) {
  const r = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?supportsAllDrives=true`, {
    method: 'PATCH', headers: { authorization: 'Bearer ' + (await googleToken()), 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Fail(humanDriveMsg(j.error?.message || r.status), 502); }
  return r;
}
async function driveUpload(blob: Blob, name: string, mime: string, parent?: string | null) {
  const boundary = 'tc' + crypto.randomUUID();
  const meta = { name, parents: [parent || env('DRIVE_FOLDER_ID')].filter(Boolean) };
  const body = new Blob([
    `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
    `--${boundary}\r\ncontent-type: ${mime || 'application/octet-stream'}\r\n\r\n`, blob, `\r\n--${boundary}--`,
  ]);
  const r = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,mimeType,size,webViewLink', {
    method: 'POST', headers: { authorization: 'Bearer ' + (await googleToken()), 'content-type': `multipart/related; boundary=${boundary}` }, body,
  });
  const j = await r.json();
  if (!r.ok) throw new Fail(humanDriveMsg(j.error?.message || r.status), 502);
  return { drive_id: j.id, name: j.name, mime: j.mimeType, size: Number(j.size || blob.size), web_link: j.webViewLink };
}
// ───────── ห้องประชุม (Meeting) · ต้นฉบับอยู่ Google Drive อย่างเดียว ไม่เก็บลงตาราง ─────────
// โฟลเดอร์ประชุม = โฟลเดอร์ย่อยใต้โฟลเดอร์ห้อง · _meeting.json = รายชื่อเลขา/ผู้บันทึกของห้อง
// ข้อความในการประชุม (พิมพ์/บทถอดสด) เขียนลง transcript-original.json ผ่าน meeting_append เท่านั้น
async function driveCreateFolderIn(name: string, parent: string) {
  const r = await fetch('https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id,name,webViewLink,parents', {
    method: 'POST', headers: { authorization: 'Bearer ' + (await googleToken()), 'content-type': 'application/json' },
    body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [parent] }),
  });
  const j = await r.json();
  if (!r.ok) throw new Fail(humanDriveMsg(j.error?.message || r.status), 502);
  return j as { id: string; name: string; webViewLink: string; parents?: string[] };
}
async function driveMeta(id: string) {
  const r = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?supportsAllDrives=true&fields=id,name,mimeType,parents,trashed`, { headers: { authorization: 'Bearer ' + (await googleToken()) } });
  if (!r.ok) throw new Fail('Drive: ไม่พบไฟล์/โฟลเดอร์ (' + r.status + ')', 502);
  return r.json() as Promise<any>;
}
async function driveFind(parent: string, name: string) {
  const q = `'${parent.replace(/'/g, "\\'")}' in parents and name = '${name.replace(/'/g, "\\'")}' and trashed = false`;
  const r = await fetch(`https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=files(id,name)&pageSize=5&q=${encodeURIComponent(q)}`, { headers: { authorization: 'Bearer ' + (await googleToken()) } });
  const j = await r.json();
  if (!r.ok) throw new Fail(humanDriveMsg(j.error?.message || r.status), 502);
  return (j.files || [])[0] as { id: string; name: string } | undefined;
}
async function driveReadText(id: string) {
  const r = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media&supportsAllDrives=true`, { headers: { authorization: 'Bearer ' + (await googleToken()) } });
  if (!r.ok) throw new Fail('Drive อ่านไฟล์ไม่ได้ (' + r.status + ')', 502);
  return r.text();
}
async function driveUpdateText(id: string, text: string, mime: string) {
  const r = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${id}?uploadType=media&supportsAllDrives=true`, {
    method: 'PATCH', headers: { authorization: 'Bearer ' + (await googleToken()), 'content-type': mime }, body: text,
  });
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Fail(humanDriveMsg(j.error?.message || r.status), 502); }
  return r;
}
async function driveWriteText(name: string, text: string, mime: string, parent: string) {
  const hit = await driveFind(parent, name);
  if (hit) { await driveUpdateText(hit.id, text, mime); return { drive_id: hit.id, name, updated: true }; }
  const up = await driveUpload(new Blob([text], { type: mime }), name, mime, parent);
  return { drive_id: up.drive_id, name, updated: false };
}
const meetingParent = (ch: any) => ch.drive_folder_id || env('DRIVE_FOLDER_ID');
async function meetingConfigOf(ch: any) {
  const parent = meetingParent(ch);
  const def = { secretary: [] as string[], recorders: [] as string[], updated_at: null as string | null, updated_by: null as string | null };
  if (!parent) return def;
  try {
    const hit = await driveFind(parent, '_meeting.json');
    if (!hit) return def;
    const j = JSON.parse(await driveReadText(hit.id));
    return { secretary: Array.isArray(j.secretary) ? j.secretary.map(String) : [], recorders: Array.isArray(j.recorders) ? j.recorders.map(String) : [], updated_at: j.updated_at || null, updated_by: j.updated_by || null };
  } catch (e) { console.error('meetingConfigOf', e); return def; }
}
async function isMeetingSecretary(u: User, ch: any, cfg?: { secretary: string[] }) {
  if (await isAdminU(u)) return true;
  if (ch.created_by === u.id) return true;
  const c = cfg || (await meetingConfigOf(ch));
  return c.secretary.includes(u.id);
}
async function verifyMeetingFolder(ch: any, folderId: string) {
  need(/^[\w-]{10,}$/.test(folderId || ''), 'โฟลเดอร์การประชุมไม่ถูกต้อง');
  const meta = await driveMeta(folderId);
  need(meta.mimeType === 'application/vnd.google-apps.folder', 'ไม่ใช่โฟลเดอร์การประชุม', 400);
  need((meta.parents || []).includes(meetingParent(ch)), 'โฟลเดอร์นี้ไม่ได้อยู่ใต้โฟลเดอร์ของห้องนี้', 403);
  return meta;
}
async function meetingReadJson(folderId: string, name: string, def: any) {
  const hit = await driveFind(folderId, name);
  if (!hit) return def;
  try { return JSON.parse(await driveReadText(hit.id)); } catch { return def; }
}
function fileIdsOf(data: unknown): string[] {
  const out: string[] = [];
  const walk = (v: any) => { if (!v || typeof v !== 'object') return; if (typeof v.drive_id === 'string') out.push(v.drive_id); Object.values(v).forEach(walk); };
  walk(data);
  return out;
}

// ───────── Telegram ─────────
async function tg(method: string, body: unknown) {
  if (!BOT) return null;
  const r = await fetch(`https://api.telegram.org/bot${BOT}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
}
const htmlEsc = (s: string) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!));
async function notify(m: any) {
  const chat = env('TELEGRAM_CHAT_ID');
  if (!chat || m.source === 'telegram') return;
  const ch = await q(db.from('tc_channels').select('name,icon,notify').eq('id', m.channel_id).maybeSingle()) as any;
  if (!ch || ch.notify === false) return; // ห้องที่ปิดแจ้ง Telegram
  const d = m.data || {};
  const what = m.kind === 'text' ? m.body : `${KIND_LABEL[m.kind] || ''} ${d.title || d.site || d.name || ''}`;
  const text = `<b>${htmlEsc(m.author_name)}</b> · ${htmlEsc(ch.icon)} ${htmlEsc(ch.name)}\n${htmlEsc(what).slice(0, 3500)}`;
  const link = env('TELEGRAM_APP_LINK');
  await tg('sendMessage', { chat_id: chat, text, parse_mode: 'HTML', ...(link ? { reply_markup: { inline_keyboard: [[{ text: 'เปิด Team Chat', url: link }]] } } : {}) });
}

async function fromTelegram(update: any) {
  const msg = update.message;
  if (!msg) return;
  const u = msg.from || {};
  // แชทส่วนตัวกับบอท: สมาชิกกลุ่มทีมส่งเข้าห้อง "ทั่วไป" ได้ (และส่งต่อเข้ากลุ่มให้ทุกคนเห็น) · คำสั่ง /… = ตอบวิธีใช้
  const isPrivate = msg.chat?.type === 'private';
  if (isPrivate) {
    const appLink = env('TELEGRAM_APP_LINK');
    if ((msg.text || '').startsWith('/')) {
      await tg('sendMessage', { chat_id: msg.chat.id, text: `พิมพ์ข้อความหรือส่งรูปที่นี่ = เข้า Team Chat ห้อง "ทั่วไป"${appLink ? `\nเปิดแอป: ${appLink}` : ''}` });
      return;
    }
    if (!(await isGroupMember(u.id))) {
      await tg('sendMessage', { chat_id: msg.chat.id, text: 'ใช้ได้เฉพาะสมาชิกกลุ่มทีม' });
      return;
    }
  } else if (String(msg.chat?.id) !== env('TELEGRAM_CHAT_ID')) return;
  const chId = env('TELEGRAM_CHANNEL', 'general');
  const row: any = {
    channel_id: chId, author_id: 'tg:' + u.id,
    author_name: [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || 'Telegram',
    kind: 'text', body: msg.text || msg.caption || '', data: {}, source: 'telegram',
  };
  const f = msg.document || (msg.photo && msg.photo.at(-1));
  if (f) {
    const info = await tg('getFile', { file_id: f.file_id }); // บอทดาวน์โหลดได้ ≤20MB
    if (info?.ok) {
      const bin = await fetch(`https://api.telegram.org/file/bot${BOT}/${info.result.file_path}`).then((r) => r.blob());
      const ch = await q(db.from('tc_channels').select('drive_folder_id').eq('id', chId).maybeSingle()) as any;
      row.kind = 'file';
      row.data = await driveUpload(bin, msg.document?.file_name || `telegram_${msg.message_id}.jpg`, msg.document?.mime_type || 'image/jpeg', ch?.drive_folder_id);
      row.file_ids = fileIdsOf(row.data);
    }
  }
  if (!(row.body || row.kind === 'file')) return;
  if (isPrivate) row.data = { ...row.data, via: 'private' };
  const { data: saved } = await db.from('tc_messages').insert(row).select().single();
  if (isPrivate && saved) {
    await notify({ ...saved, source: 'app' }).catch(() => {}); // ให้คนในกลุ่มเห็นด้วย
    await tg('sendMessage', { chat_id: msg.chat.id, text: '✅ ส่งเข้า Team Chat ห้อง "ทั่วไป" แล้ว', reply_to_message_id: msg.message_id });
  }
}

// ───────── คำสั่งเขียน ─────────
const room = async (id: string) => { const c = await q(db.from('tc_channels').select('*').eq('id', id).is('deleted_at', null).maybeSingle()); need(c, 'ไม่พบห้อง', 404); return c as any; };
const msgById = async (id: number) => { const m = await q(db.from('tc_messages').select('*').eq('id', id).maybeSingle()); need(m, 'ไม่พบข้อความ', 404); return m as any; };
const updMsg = async (id: number, patch: any) => q(db.from('tc_messages').update(patch).eq('id', id).select().single());

const OPS: Record<string, (u: User, b: any, req?: Request) => Promise<unknown>> = {
  async hello(u) {
    const old = await q(db.from('tc_members').select('*').eq('user_id', u.id).maybeSingle()) as any;
    if (u.via === 'auth') {
      // อีเมลต้องมีแถวในรายชื่อทีมก่อน (สร้างจาก migration หรือผู้ดูแลเชิญใน ⚙️) — ห้ามสร้างสิทธิ์เอง
      need(old, 'อีเมลนี้ยังไม่อยู่ในรายชื่อผู้ใช้ทีม — ให้ผู้ดูแลเชิญที่ ⚙️ สิทธิ์และการตั้งค่า', 403);
      const adminEmails = env('ADMIN_EMAILS').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      const role = adminEmails.includes(u.id) ? 'admin' : old.role;
      return q(db.from('tc_members').update({ name: old.name || u.name, email: u.email, auth_id: u.authId || old.auth_id || null, role, last_seen: now() }).eq('user_id', u.id).select().single());
    }
    const admins = env('ADMIN_IDS').split(',').map((s) => s.trim()).filter(Boolean);
    const role = admins.includes(u.id) ? 'admin' : old?.role || 'member';
    return q(db.from('tc_members').upsert({ user_id: u.id, name: old?.name || u.name, role, approver: old?.approver ?? false, last_seen: now() }).select().single());
  },
  async file_tokens(u, { ids }: any) {
    const out: Record<string, unknown> = {};
    for (const id of [...new Set((Array.isArray(ids) ? ids : []).map((x: any) => String(x)))].slice(0, 200)) {
      if (!/^[\w-]{10,}$/.test(id)) continue;
      const msg = await q(db.from('tc_messages').select('channel_id').contains('file_ids', [id]).is('deleted_at', null).limit(1).maybeSingle()) as any;
      if (!msg) continue;
      if (!(await canSeeRoom(u, await chan(msg.channel_id)))) continue; // ไม่มีสิทธิ์เห็นห้อง = ไม่แจก token (ไม่บอกเหตุผล)
      out[id] = await signFile(id);
    }
    return out;
  },
  async send(u, b) {
    await needSeeRoom(u, await room(b.channel_id));
    need(KINDS.includes(b.kind), 'ชนิดข้อความไม่ถูกต้อง');
    need(b.kind !== 'text' || String(b.body || '').trim(), 'ข้อความว่าง');
    const row = { channel_id: b.channel_id, author_id: u.id, author_name: u.name, kind: b.kind, body: String(b.body || '').slice(0, 8000), data: b.data || {}, file_ids: fileIdsOf(b.data), reply_to: b.reply_to || null, source: 'app' };
    const m = await q(db.from('tc_messages').insert(row).select().single());
    notify(m).catch((e) => console.error('notify', e));
    return m;
  },
  async edit(u, { id, body }) {
    const m = await msgById(id); await needSeeRoom(u, await chan(m.channel_id)); const R = await rulesFor(u);
    need(R.canEditMsg(m), 'แก้ได้เฉพาะข้อความตัวอักษรของตัวเอง', 403); need(String(body || '').trim(), 'ข้อความว่าง');
    return updMsg(id, { body: String(body).slice(0, 8000), edited_at: now() });
  },
  async delete(u, { id }) {
    const m = await msgById(id); await needSeeRoom(u, await chan(m.channel_id)); const R = await rulesFor(u);
    need(R.canDeleteMsg(m), 'ลบได้เฉพาะข้อความของตัวเอง (ผู้ดูแลลบได้ทุกข้อความ)', 403);
    return updMsg(id, { deleted_at: now(), deleted_by: u.name, body: '', data: {}, file_ids: [], pinned: false });
  },
  async pin(u, { id, pinned }) {
    const m = await msgById(id); await needSeeRoom(u, await chan(m.channel_id)); need(!m.deleted_at, 'ข้อความถูกลบแล้ว');
    return updMsg(id, { pinned: !!pinned, pinned_by: pinned ? u.name : null });
  },
  async card(u, { id, action, value }) {
    const m = await msgById(id); await needSeeRoom(u, await chan(m.channel_id)); need(!m.deleted_at, 'ข้อความถูกลบแล้ว');
    const R = await rulesFor(u); const d = { ...m.data };
    if (action === 'approve') {
      need(m.kind === 'approval', 'ไม่ใช่การ์ดขออนุมัติ'); need(await R.canApprove(), 'คุณไม่มีสิทธิ์อนุมัติ', 403);
      need(d.status === 'pending', 'การ์ดนี้ตัดสินแล้ว'); need(['approved', 'rejected'].includes(value), 'สถานะไม่ถูกต้อง');
      Object.assign(d, { status: value, by: u.name, at: now() });
      tg('sendMessage', { chat_id: env('TELEGRAM_CHAT_ID'), text: `${value === 'approved' ? '✔ อนุมัติ' : '✖ ไม่อนุมัติ'}: ${d.title} (โดย ${u.name})` }).catch(() => {});
    } else if (action === 'check') {
      need(m.kind === 'checklist', 'ไม่ใช่เช็กลิสต์'); d.items = (d.items || []).map((x: any) => ({ ...x }));
      const it = d.items[value]; need(it, 'ไม่พบรายการ');
      it.done = !it.done; it.by = it.done ? u.name : null; it.at = it.done ? now() : null;
    } else if (action === 'status') {
      need(m.kind === 'workorder', 'ไม่ใช่ใบงาน'); need(R.canSetStatus(m), 'เปลี่ยนสถานะได้เฉพาะผู้สร้าง ช่างที่รับงาน หรือผู้ดูแล', 403);
      need(['open', 'doing', 'done'].includes(value), 'สถานะไม่ถูกต้อง');
      Object.assign(d, { status: value, status_by: u.name, status_at: now() });
    } else if (action === 'rsvp') {
      need(m.kind === 'appointment', 'ไม่ใช่นัดหมาย');
      const s = new Set<string>(d.going || []); s.has(u.name) ? s.delete(u.name) : s.add(u.name); d.going = [...s];
    } else throw new Fail('คำสั่งไม่ถูกต้อง');
    return updMsg(id, { data: d });
  },
  async room_create(u, { name, icon, notify, visibility, member_ids }: any) {
    need(String(name || '').trim(), 'ใส่ชื่อห้อง');
    const vis = visibility === 'selected' ? 'selected' : 'all';
    const ids = vis === 'selected' ? await cleanMemberIds(member_ids || []) : [];
    const { count } = await db.from('tc_channels').select('id', { count: 'exact', head: true });
    const row = await q(db.from('tc_channels').insert({ id: 'r' + crypto.randomUUID().slice(0, 8), name: String(name).trim().slice(0, 60), icon: icon || '💬', notify: notify !== false, visibility: vis, created_by: u.id, created_by_name: u.name, sort: (count || 0) + 1 }).select().single());
    if (vis === 'selected') await setRoomMembers((row as any).id, u.id, ids);
    return row;
  },
  async room_update(u, { id, name, icon, notify, visibility, member_ids }: any) {
    const c = await room(id); const R = await rulesFor(u);
    need(R.canEditRoom(c), 'แก้ไขห้องได้เฉพาะผู้สร้างห้องหรือผู้ดูแล', 403);
    const patch: any = {};
    if (name !== undefined) { need(String(name).trim(), 'ใส่ชื่อห้อง'); patch.name = String(name).trim().slice(0, 60); }
    if (icon !== undefined) patch.icon = icon;
    if (notify !== undefined) patch.notify = !!notify;
    let ids: string[] | null = null;
    if (visibility !== undefined) { patch.visibility = visibility === 'selected' ? 'selected' : 'all'; ids = patch.visibility === 'selected' ? await cleanMemberIds(member_ids || []) : []; }
    const row = await q(db.from('tc_channels').update(patch).eq('id', id).select().single());
    if (ids) {
      if ((row as any).visibility === 'selected') await setRoomMembers(id, c.created_by, ids);
      else await q(db.from('tc_room_members').delete().eq('channel_id', id));
    }
    return row;
  },
  async room_delete(u, { id }) {
    need(id !== 'general', 'ห้อง "ทั่วไป" ลบไม่ได้');
    const c = await room(id); const R = await rulesFor(u);
    need(R.canEditRoom(c), 'ลบห้องได้เฉพาะผู้สร้างห้องหรือผู้ดูแล', 403);
    return q(db.from('tc_channels').update({ deleted_at: now() }).eq('id', id).select().single()); // ไฟล์ใน Drive ไม่ถูกลบ
  },
  async folder_create(u, { channel_id, job, visibility, member_ids }: any) {
    const ch = await room(channel_id); await needSeeRoom(u, ch); need(String(job || '').trim(), 'ใส่ชื่องาน');
    const vis = visibility === 'selected' ? 'selected' : 'all';
    const ids = vis === 'selected' ? await cleanMemberIds(member_ids || []) : [];
    const name = `${String(job).trim().slice(0, 80)} - ${u.name}`;
    const f = await driveCreateFolder(name);
    const row = await q(db.from('tc_folders').insert({ channel_id, name, drive_id: f.id, web_link: f.webViewLink, visibility: vis, created_by: u.id, created_by_name: u.name }).select().single());
    if (vis === 'selected') await setFolderMembers((row as any).id, u.id, ids);
    // ตั้งเป็นโฟลเดอร์เก็บไฟล์ประจำห้องได้เฉพาะผู้สร้างห้อง/ผู้ดูแล (เดิมใครก็ตั้งได้ — แก้แล้ว)
    const R = await rulesFor(u);
    if (R.canEditRoom(ch)) await db.from('tc_channels').update({ drive_folder_id: f.id }).eq('id', channel_id);
    // แจ้งกลุ่มทีมว่าใครสร้างโฟลเดอร์อะไร + ปุ่มเปิดใน Drive / เปิดแอป (การสื่อสาร Telegram เดิม ไม่เปลี่ยนแปลง)
    const chat = env('TELEGRAM_CHAT_ID'), link = env('TELEGRAM_APP_LINK');
    if (chat) tg('sendMessage', {
      chat_id: chat, parse_mode: 'HTML',
      text: `📁 <b>${htmlEsc(u.name)}</b> สร้างโฟลเดอร์\n<b>${htmlEsc(name)}</b>\nห้อง ${htmlEsc(ch.icon)} ${htmlEsc(ch.name)}`,
      reply_markup: { inline_keyboard: [[{ text: 'เปิดใน Drive', url: f.webViewLink }, ...(link ? [{ text: 'เปิด Team Chat', url: link }] : [])]] },
    }).catch(() => {});
    return row;
  },
  async folder_update(u, { id, job, visibility, member_ids }: any) {
    const f = await q(db.from('tc_folders').select('*').eq('id', id).is('deleted_at', null).maybeSingle()) as any;
    need(f, 'ไม่พบโฟลเดอร์', 404);
    const R = await rulesFor(u);
    need(R.isAdmin || f.created_by === u.id, 'เปลี่ยนชื่อโฟลเดอร์ได้เฉพาะผู้สร้างโฟลเดอร์หรือผู้ดูแล', 403);
    const patch: any = {};
    if (job !== undefined) {
      need(String(job).trim(), 'ใส่ชื่องาน');
      patch.name = `${String(job).trim().slice(0, 80)} - ${f.created_by_name}`;
      await drivePatch(f.drive_id, { name: patch.name }); // เปลี่ยนชื่อใน Drive ให้ตรงกัน
    }
    let ids: string[] | null = null;
    if (visibility !== undefined) { patch.visibility = visibility === 'selected' ? 'selected' : 'all'; ids = patch.visibility === 'selected' ? await cleanMemberIds(member_ids || []) : []; }
    const row = await q(db.from('tc_folders').update(patch).eq('id', id).select().single());
    if (ids) {
      if ((row as any).visibility === 'selected') await setFolderMembers(id, f.created_by, ids);
      else await q(db.from('tc_folder_members').delete().eq('folder_id', id));
    }
    return row;
  },
  async folder_delete(u, { id }: any) {
    const f = await q(db.from('tc_folders').select('*').eq('id', id).is('deleted_at', null).maybeSingle()) as any;
    need(f, 'ไม่พบโฟลเดอร์', 404);
    const R = await rulesFor(u);
    need(R.isAdmin || f.created_by === u.id, 'ลบโฟลเดอร์ได้เฉพาะผู้สร้างโฟลเดอร์หรือผู้ดูแล', 403);
    try { await drivePatch(f.drive_id, { trashed: true }); }
    catch (e) {
      // โฟลเดอร์ใน Drive หายไปแล้ว (404) ให้ลบรายการในแอปต่อได้ — เคสอื่นหยุดและบอกผู้ใช้
      if (!String((e as Error).message).includes('404')) throw e;
    }
    const row = await q(db.from('tc_folders').update({ deleted_at: now() }).eq('id', id).select().single());
    const c = await chan(f.channel_id);
    if (c && c.drive_folder_id === f.drive_id) await db.from('tc_channels').update({ drive_folder_id: null }).eq('id', f.channel_id);
    return row;
  },
  async use_folder(u, { channel_id, drive_id }) {
    const ch = await room(channel_id); const R = await rulesFor(u);
    need(R.canEditRoom(ch), 'เลือกโฟลเดอร์เก็บไฟล์ห้องได้เฉพาะผู้สร้างห้องหรือผู้ดูแล', 403);
    const f = await q(db.from('tc_folders').select('id').eq('drive_id', drive_id).eq('channel_id', channel_id).is('deleted_at', null).maybeSingle());
    need(f, 'ไม่พบโฟลเดอร์', 404);
    return q(db.from('tc_channels').update({ drive_folder_id: drive_id }).eq('id', channel_id).select().single());
  },
  async member_role(u, { user_id, role, approver, name }: any) {
    const R = await rulesFor(u); need(R.isAdmin, 'เฉพาะผู้ดูแลเท่านั้น', 403);
    const m = await member(user_id); need(m.name, 'ไม่พบสมาชิก', 404);
    const patch: any = {};
    if (role) {
      need(['admin', 'member'].includes(role), 'บทบาทไม่ถูกต้อง');
      if (role !== 'admin' && m.role === 'admin') {
        const { count } = await db.from('tc_members').select('user_id', { count: 'exact', head: true }).eq('role', 'admin');
        need((count || 0) > 1, 'ต้องมีผู้ดูแลอย่างน้อย 1 คน');
      }
      patch.role = role;
    }
    if (approver !== undefined) patch.approver = !!approver;
    if (name !== undefined) { need(String(name).trim(), 'ใส่ชื่อผู้ใช้'); patch.name = String(name).trim().slice(0, 60); }
    return q(db.from('tc_members').update(patch).eq('user_id', user_id).select().single());
  },
  async member_invite(u, { email, name, role }: any, req?: Request) {
    const R = await rulesFor(u); need(R.isAdmin, 'เฉพาะผู้ดูแลเท่านั้น', 403);
    const em = String(email || '').trim().toLowerCase();
    need(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em), 'อีเมลไม่ถูกต้อง');
    need(!role || ['admin', 'member'].includes(role), 'บทบาทไม่ถูกต้อง');
    const exists = await q(db.from('tc_members').select('user_id').eq('user_id', em).maybeSingle());
    need(!exists, 'อีเมลนี้มีในรายชื่อผู้ใช้แล้ว');
    let authId: string | null = null;
    let invited = false;
    try {
      const { data: listed } = await db.auth.admin.listUsers({ page: 1, perPage: 1000 });
      authId = listed?.users?.find((x: any) => String(x.email || '').toLowerCase() === em)?.id || null;
    } catch {}
    if (!authId) {
      const originRaw = req?.headers.get('origin') || '';
      const origin = /^https?:\/\/[^\s/]+(:\d+)?$/.test(originRaw) ? originRaw : env('APP_URL', 'https://teamchat-eih.pages.dev');
      const { data, error } = await db.auth.admin.inviteUserByEmail(em, {
        redirectTo: origin.replace(/\/$/, '') + '/',
        data: { name: String(name || '').trim() || undefined },
      });
      if (error) throw new Fail(`ส่งคำเชิญไม่สำเร็จ: ${error.message} (ตรวจการส่งอีเมลของ Supabase Auth และ redirect URL ของเว็บนี้)`, 502);
      authId = data?.user?.id || null;
      invited = true;
    }
    const row = await q(db.from('tc_members').insert({ user_id: em, email: em, name: String(name || '').trim().slice(0, 60) || em.split('@')[0], role: role || 'member', approver: false, auth_id: authId }).select().single());
    return { member: row, invited };
  },
  async member_remove(u, { user_id }: any) {
    const R = await rulesFor(u); need(R.isAdmin, 'เฉพาะผู้ดูแลเท่านั้น', 403);
    need(String(user_id) !== u.id, 'ลบตัวเองออกจากทีมไม่ได้ (ให้ผู้ดูแลอีกคนลบ)', 403);
    const m = await member(user_id); need(m.name, 'ไม่พบสมาชิก', 404);
    if (m.role === 'admin') {
      const { count } = await db.from('tc_members').select('user_id', { count: 'exact', head: true }).eq('role', 'admin');
      need((count || 0) > 1, 'ต้องเหลือผู้ดูแลอย่างน้อย 1 คน');
    }
    await db.from('tc_room_members').delete().eq('user_id', user_id);
    await db.from('tc_folder_members').delete().eq('user_id', user_id);
    const row = await q(db.from('tc_members').delete().eq('user_id', user_id).select().single());
    let authDeleted = false;
    if ((m as any).auth_id) {
      try { const r = await db.auth.admin.deleteUser((m as any).auth_id); authDeleted = !r.error; if (r.error) console.error('delete auth user', r.error); }
      catch (e) { console.error('delete auth user', e); }
    }
    return { ...(row as any), auth_deleted: authDeleted };
  },
  async setting(u, { key, value }) {
    const R = await rulesFor(u); need(R.isAdmin, 'เฉพาะผู้ดูแลเท่านั้น', 403);
    need(key === 'approve_policy' && ['admin', 'approvers', 'all'].includes(value), 'ค่าตั้งไม่ถูกต้อง');
    return q(db.from('tc_settings').upsert({ key, value }).select().single());
  },
  // แชร์โฟลเดอร์หลัก Team Chat ให้ทีม (โฟลเดอร์ย่อย/ไฟล์ข้างในได้สิทธิ์ตามโดยอัตโนมัติ)
  // DRIVE_SHARE = "proinventive.co.th,someone@gmail.com" (ไม่มี @ = ทั้งโดเมน) · ค่าเริ่ม proinventive.co.th
  // drive_id ว่าง = โฟลเดอร์หลัก (เฉพาะผู้ดูแล) · drive_id ของโฟลเดอร์ห้อง = ผู้สร้างโฟลเดอร์หรือผู้ดูแล
  async drive_share(u, { drive_id } = {}) {
    const R = await rulesFor(u);
    let id = env('DRIVE_FOLDER_ID');
    if (drive_id && drive_id !== id) {
      const f = await q(db.from('tc_folders').select('drive_id,created_by').eq('drive_id', drive_id).maybeSingle()) as any;
      need(f, 'ไม่พบโฟลเดอร์ใน Team Chat', 404);
      need(R.isAdmin || f.created_by === u.id, 'แชร์ได้เฉพาะผู้สร้างโฟลเดอร์หรือผู้ดูแล', 403);
      id = f.drive_id;
    } else need(R.isAdmin, 'แชร์โฟลเดอร์หลักได้เฉพาะผู้ดูแล', 403);
    need(id, 'ยังไม่ได้ตั้ง DRIVE_FOLDER_ID');
    const H = { authorization: 'Bearer ' + (await googleToken()), 'content-type': 'application/json' };
    const info = await (await fetch(`https://www.googleapis.com/drive/v3/files/${id}?supportsAllDrives=true&fields=name,webViewLink,owners(emailAddress)`, { headers: H })).json();
    const results: { target: string; ok: boolean; error?: string }[] = [];
    for (const t of env('DRIVE_SHARE', 'proinventive.co.th').split(',').map((s) => s.trim()).filter(Boolean)) {
      const body = t.includes('@') ? { type: 'user', role: 'writer', emailAddress: t } : { type: 'domain', role: 'writer', domain: t };
      const r = await fetch(`https://www.googleapis.com/drive/v3/files/${id}/permissions?supportsAllDrives=true&sendNotificationEmail=false`, { method: 'POST', headers: H, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      results.push({ target: t, ok: r.ok, error: r.ok ? undefined : humanDriveMsg(j.error?.message || ('HTTP ' + r.status)) });
    }
    return { owner: info.owners?.[0]?.emailAddress || '(ไม่ทราบ)', link: info.webViewLink, results };
  },
  // ───────── ห้องประชุม: ตั้งค่าเลขา/ผู้บันทึก (_meeting.json ในโฟลเดอร์ห้อง) ─────────
  async meeting_config_get(u, { channel_id }: any) {
    const ch = await room(String(channel_id || 'general'));
    await needSeeRoom(u, ch);
    const cfg = await meetingConfigOf(ch);
    return { ...cfg, is_secretary: await isMeetingSecretary(u, ch, cfg), is_admin: await isAdminU(u) };
  },
  async meeting_config_set(u, { channel_id, secretary, recorders }: any) {
    const ch = await room(String(channel_id || 'general'));
    const R = await rulesFor(u);
    need(R.canEditRoom(ch), 'ตั้งค่าเลขาประชุมได้เฉพาะผู้สร้างห้องหรือผู้ดูแล', 403);
    const cfg = {
      secretary: await cleanMemberIds(secretary || []),
      recorders: await cleanMemberIds(recorders || []),
      updated_at: now(), updated_by: u.id,
    };
    need(meetingParent(ch), 'ห้องนี้ยังไม่มีโฟลเดอร์ Drive ของห้อง');
    await driveWriteText('_meeting.json', JSON.stringify(cfg, null, 2), 'application/json', meetingParent(ch));
    return cfg;
  },
  // ───────── ห้องประชุม: โปรแกรมเลขา/หน้าเซสชัน ─────────
  async meeting_start(u, { channel_id, title }: any) {
    const ch = await room(String(channel_id || 'general'));
    await needSeeRoom(u, ch);
    const cfg = await meetingConfigOf(ch);
    need(await isMeetingSecretary(u, ch, cfg), 'เริ่มการประชุมได้เฉพาะเลขาที่ประชุม ผู้สร้างห้อง หรือผู้ดูแล', 403);
    need(meetingParent(ch), 'ห้องนี้ยังไม่มีโฟลเดอร์ Drive ของห้อง');
    const t = String(title || 'ประชุมทั่วไป').trim().slice(0, 60) || 'ประชุมทั่วไป';
    const stamp = now().slice(0, 16).replace('T', ' ');
    const f = await driveCreateFolderIn(`ประชุม - ${t} - ${stamp}`, meetingParent(ch));
    const meta = { status: 'live', title: t, channel_id: ch.id, started_at: now(), started_by: u.id, started_by_name: u.name, secretary: cfg.secretary, folder_id: f.id };
    await driveWriteText('meeting.json', JSON.stringify(meta, null, 2), 'application/json', f.id);
    await driveWriteText('transcript-original.json', JSON.stringify({ title: t, channel_id: ch.id, started_at: meta.started_at, lines: [] }, null, 2), 'application/json', f.id);
    return meta;
  },
  async meeting_append(u, { channel_id, folder_id, line, lines }: any) {
    const ch = await room(String(channel_id || 'general'));
    await needSeeRoom(u, ch);
    await verifyMeetingFolder(ch, String(folder_id || ''));
    const pick = (x: any) => ({
      author: u.name, author_id: u.id,
      text: String(x?.text || '').trim().slice(0, 2000),
      kind: x?.kind === 'voice' ? 'voice' : 'typed',
      at: (x?.at && !isNaN(Date.parse(String(x.at)))) ? String(x.at) : now(),
      received_at: now(),
    });
    const incoming = (Array.isArray(lines) ? lines : [line]).map(pick).filter((x) => x.text);
    need(incoming.length, 'ข้อความว่าง');
    // อ่านทั้งไฟล์ → ต่อท้าย → เขียนกลับ (ประชุมเดียวมีเลขาคุมจบคนเดียว ความเสี่ยงเขียนทับกันต่ำ · MVP)
    const cur = await meetingReadJson(String(folder_id), 'transcript-original.json', { lines: [] });
    const all = [...(Array.isArray(cur.lines) ? cur.lines : []), ...incoming].slice(-5000);
    await driveWriteText('transcript-original.json', JSON.stringify({ ...cur, lines: all }, null, 2), 'application/json', String(folder_id));
    return { ok: true, count: all.length };
  },
  async meeting_end(u, { channel_id, folder_id }: any) {
    const ch = await room(String(channel_id || 'general'));
    await needSeeRoom(u, ch);
    const cfg = await meetingConfigOf(ch);
    need(await isMeetingSecretary(u, ch, cfg), 'จบการประชุมได้เฉพาะเลขาที่ประชุม ผู้สร้างห้อง หรือผู้ดูแล', 403);
    await verifyMeetingFolder(ch, String(folder_id || ''));
    const meta = await meetingReadJson(String(folder_id), 'meeting.json', {});
    const upd = { ...meta, status: 'ended', ended_at: now(), ended_by: u.id, ended_by_name: u.name };
    await driveWriteText('meeting.json', JSON.stringify(upd, null, 2), 'application/json', String(folder_id));
    await tg('sendMessage', { chat_id: env('TELEGRAM_CHAT_ID'), text: `✔ จบการประชุม: ${htmlEsc(upd.title || '')} · ห้อง ${htmlEsc(ch.name)} (โดย ${htmlEsc(u.name)})` }).catch(() => {});
    return upd;
  },
  async meeting_transcript_get(u, { channel_id, folder_id }: any) {
    const ch = await room(String(channel_id || 'general'));
    await needSeeRoom(u, ch);
    const cfg = await meetingConfigOf(ch);
    need(await isMeetingSecretary(u, ch, cfg), 'ดึงบทถอดได้เฉพาะเลขาที่ประชุม ผู้สร้างห้อง หรือผู้ดูแล', 403);
    await verifyMeetingFolder(ch, String(folder_id || ''));
    const [tr, meta] = await Promise.all([
      meetingReadJson(String(folder_id), 'transcript-original.json', { lines: [] }),
      meetingReadJson(String(folder_id), 'meeting.json', {}),
    ]);
    return { title: tr.title || meta.title || '', status: meta.status || '', started_at: meta.started_at || tr.started_at || null, ended_at: meta.ended_at || null, lines: Array.isArray(tr.lines) ? tr.lines : [] };
  },
};

// ───────── อ่านข้อมูลผ่านเซิร์ฟเวอร์ (กรองห้อง/โฟลเดอร์ที่ผู้ใช้เห็นได้ก่อนส่งออก) ─────────
async function readLoad(u: User) {
  const allCh = await q(db.from('tc_channels').select('*').is('deleted_at', null).order('sort')) as any[];
  const channels: any[] = [];
  for (const c of allCh) if (await canSeeRoom(u, c)) channels.push(c);
  const chIds = new Set(channels.map((c) => c.id));
  const allF = await q(db.from('tc_folders').select('*').is('deleted_at', null).order('created_at')) as any[];
  const folders: any[] = [];
  for (const f of allF) if (chIds.has(f.channel_id) && (await canSeeFolder(u, f))) folders.push(f);
  const fIds = new Set(folders.map((f) => String(f.id)));
  const members = await q(db.from('tc_members').select('*'));
  const sRows = await q(db.from('tc_settings').select('*')) as any[];
  const roomMembers = (await q(db.from('tc_room_members').select('*')) as any[]).filter((r) => chIds.has(r.channel_id));
  const folderMembers = (await q(db.from('tc_folder_members').select('*')) as any[]).filter((r) => fIds.has(String(r.folder_id)));
  return { channels, folders, members, settings: Object.fromEntries(sRows.map((r: any) => [r.key, r.value])), room_members: roomMembers, folder_members: folderMembers };
}
async function readList(u: User, b: any) {
  const c = await room(String(b.channel_id || 'general'));
  await needSeeRoom(u, c);
  const limit = Math.min(300, Math.max(1, Number(b.limit) || 100));
  const before = b.before ? Number(b.before) : null;
  let qq = db.from('tc_messages').select('*').eq('channel_id', c.id).order('id', { ascending: false }).limit(limit);
  if (before) qq = qq.lt('id', before);
  const rows = (await q(qq) as any[]).reverse();
  return { rows, has_more: rows.length === limit };
}
async function readSearch(u: User, b: any) {
  const s = String(b.q || '').replace(/[%,()*\\]/g, ' ').trim();
  if (!s) return { rows: [] };
  if (b.channel_id) await needSeeRoom(u, await room(String(b.channel_id)));
  const allCh = await q(db.from('tc_channels').select('*').is('deleted_at', null)) as any[];
  const visible = new Set<string>();
  for (const c of allCh) if (await canSeeRoom(u, c)) visible.add(c.id);
  let qq = db.from('tc_messages').select('*').is('deleted_at', null).ilike('search_text', `%${s}%`).order('id', { ascending: false }).limit(100);
  if (b.channel_id) qq = qq.eq('channel_id', String(b.channel_id));
  const rows = ((await q(qq) as any[]).filter((m) => visible.has(m.channel_id))).reverse();
  return { rows };
}

// ───────── router ─────────
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  const url = new URL(req.url);
  const path = url.pathname.replace(/^.*\/teamchat/, '') || '/';
  try {
    if (path === '/tg-webhook') {
      need(env('TELEGRAM_WEBHOOK_SECRET') && req.headers.get('x-telegram-bot-api-secret-token') === env('TELEGRAM_WEBHOOK_SECRET'), 'forbidden', 403);
      await fromTelegram(await req.json());
      return json({ ok: true });
    }

    if (path === '/file' && req.method === 'GET') {
      const id = url.searchParams.get('id') || '';
      need(/^[\w-]{10,}$/.test(id), 'bad id');
      need(await verifyFileToken(id, url.searchParams.get('t')), 'forbidden', 403); // ต้องขอ token จาก file_tokens ก่อน (ตรวจสิทธิ์เห็นห้องตอนแจก token แล้ว)
      const hit = await q(db.from('tc_messages').select('id').contains('file_ids', [id]).limit(1)) as any[];
      need(hit.length, 'not found', 404); // ดูได้เฉพาะไฟล์ที่ส่งในแชท (ข้อความที่ลบแล้ว file_ids ว่าง)
      // ส่ง Range ต่อ → เลื่อนดูวิดีโอ/เสียงได้
      const range = req.headers.get('range');
      const r = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media&supportsAllDrives=true`, { headers: { authorization: 'Bearer ' + (await googleToken()), ...(range ? { range } : {}) } });
      need(r.ok, 'drive ' + r.status, r.status);
      const h: Record<string, string> = { ...CORS, 'content-type': r.headers.get('content-type') || 'application/octet-stream', 'cache-control': 'private, max-age=300', 'accept-ranges': 'bytes' };
      for (const k of ['content-length', 'content-range']) { const v = r.headers.get(k); if (v) h[k] = v; }
      return new Response(r.body, { status: r.status, headers: h });
    }

    const me = await whoAmI(req);
    need(me, 'ไม่มีสิทธิ์ — ต้องล็อกอินด้วยอีเมลทีม หรือเป็นสมาชิกกลุ่มทีมใน Telegram', 401);

    if (path === '/read/load' && req.method === 'POST') return json(await readLoad(me!));
    if (path === '/read/list' && req.method === 'POST') return json(await readList(me!, await req.json().catch(() => ({}))));
    if (path === '/read/search' && req.method === 'POST') return json(await readSearch(me!, await req.json().catch(() => ({}))));

    if (path === '/upload' && req.method === 'POST') {
      const fd = await req.formData();
      const f = fd.get('file');
      need(f instanceof File, 'ไม่มีไฟล์');
      need((f as File).size <= MAX_MB * 1048576, `ไฟล์ใหญ่เกิน ${MAX_MB} MB`);
      const ch = await room(String(fd.get('channel_id') || 'general'));
      await needSeeRoom(me!, ch);
      let parent: string | null = ch.drive_folder_id || null;
      if (parent) {
        const active = await q(db.from('tc_folders').select('*').eq('drive_id', parent).maybeSingle()) as any;
        if (!active || !(await canSeeFolder(me!, active))) parent = null; // โฟลเดอร์ประจำห้องที่เราเห็นไม่ได้ → เก็บโฟลเดอร์หลักแทน
      }
      const mf = String(fd.get('folder_id') || '');
      if (mf) { // อัปเข้ากับโฟลเดอร์การประชุมย่อยใต้โฟลเดอร์ห้อง (โปรแกรมเลขาส่งบันทึกประชุมกลับ)
        await verifyMeetingFolder(ch, mf);
        parent = mf;
      }
      const file = f as File, ext = (file.name.split('.').pop() || '').toLowerCase();
      return json(await driveUpload(file, file.name, file.type || EXT_MIME[ext] || 'application/octet-stream', parent));
    }

    const op = path.match(/^\/op\/(\w+)$/)?.[1];
    if (op && req.method === 'POST' && OPS[op]) return json(await OPS[op](me!, await req.json().catch(() => ({})), req));

    return json({ error: 'not found' }, 404);
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
