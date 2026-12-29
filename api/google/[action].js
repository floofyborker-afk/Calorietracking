// Google Health (Fitbit) sleep for health.html. Runs on Vercel.
//
//   GET  /api/google/login     start Google sign-in
//   GET  /api/google/callback  Google returns here
//   GET  /api/google/sleep     recent sleep for this browser
//   POST /api/google/code      a 10-minute code to connect another device
//   POST /api/google/link      connect this browser with such a code
//   POST /api/google/logout    disconnect this browser
//
// The Google refresh token is kept only in an encrypted, HttpOnly cookie in the
// browser that signed in. It is never stored in Supabase, which has no login.
// Needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (see SLEEP_SETUP.md).
const crypto = require('crypto');

const SCOPE = 'https://www.googleapis.com/auth/googlehealth.sleep.readonly';
const SLEEP_URL = 'https://health.googleapis.com/v4/users/me/dataTypes/sleep/dataPoints:reconcile';
const COOKIE = '__Host-gh', STATE = '__Host-gh_state';
const YEAR = 400 * 24 * 3600; // the longest browsers allow

function key() { return Buffer.from(crypto.hkdfSync('sha256', process.env.GOOGLE_CLIENT_SECRET, '', 'dashboard-sleep-v1', 32)); }
function seal(purpose, value) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  c.setAAD(Buffer.from(purpose));
  const body = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
}
function open(purpose, text) {
  try {
    const b = Buffer.from(String(text), 'base64url'), d = crypto.createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12), { authTagLength: 16 });
    d.setAAD(Buffer.from(purpose));
    d.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
  } catch (e) { return null; }
}
function readCookie(req, name) {
  const hit = String(req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(name + '='));
  return hit ? hit.slice(name.length + 1) : '';
}
function cookie(name, value, maxAge) { return name + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + maxAge; }
function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}
function go(res, url) { res.statusCode = 302; res.setHeader('Location', url); res.end(); }

async function token(params) {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams(Object.assign({ client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET }, params))
  });
  return { ok: r.ok, data: await r.json().catch(() => ({})) };
}

// ---------- sleep ----------
function local(time, offset) { return new Date(Date.parse(time) + (parseFloat(offset) || 0) * 1000).toISOString(); }
function session(s) {
  const i = s.interval, stages = {}, sum = s.summary || {}, meta = s.metadata || {};
  (sum.stagesSummary || []).forEach(x => { stages[x.type] = Number(x.minutes) || 0; });
  if (!sum.stagesSummary) (s.stages || []).forEach(x => { stages[x.type] = (stages[x.type] || 0) + (Date.parse(x.endTime) - Date.parse(x.startTime)) / 60000; });
  Object.keys(stages).forEach(k => { stages[k] = Math.round(stages[k]); });
  const n = k => stages[k] || 0, period = Math.round((Date.parse(i.endTime) - Date.parse(i.startTime)) / 60000);
  const counted = n('LIGHT') + n('DEEP') + n('REM') + n('ASLEEP');
  const end = local(i.endTime, i.endUtcOffset);
  return {
    day: end.slice(0, 10), start: local(i.startTime, i.startUtcOffset).slice(11, 16), end: end.slice(11, 16),
    asleep: sum.minutesAsleep != null ? Number(sum.minutesAsleep) : counted || period,
    awake: sum.minutesAwake != null ? Number(sum.minutesAwake) : n('AWAKE'),
    stages: s.type === 'STAGES' ? { deep: n('DEEP'), light: n('LIGHT'), rem: n('REM') } : null,
    main: !!meta.mainSleep, processing: meta.processed === false
  };
}
// One entry per day (the day you woke up): the main sleep, plus any nap minutes.
function byDay(points) {
  const days = {};
  points.filter(p => p.sleep && p.sleep.interval).map(p => session(p.sleep)).forEach(s => { (days[s.day] = days[s.day] || []).push(s); });
  return Object.keys(days).sort().map(day => {
    const all = days[day].sort((a, b) => b.main - a.main || b.asleep - a.asleep), best = Object.assign({}, all[0]);
    delete best.main;
    best.naps = all.slice(1).reduce((t, x) => t + x.asleep, 0);
    return best;
  });
}
async function getSleep(access) {
  const from = new Date(Date.now() - 9 * 864e5).toISOString().slice(0, 10), points = [];
  let page = '';
  for (let n = 0; n < 5; n++) {
    const q = new URLSearchParams({ filter: 'sleep.interval.civil_end_time >= "' + from + '"', pageSize: '25' });
    if (page) q.set('pageToken', page);
    const r = await fetch(SLEEP_URL + '?' + q, { headers: { Authorization: 'Bearer ' + access, Accept: 'application/json' } });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return { status: r.status, detail: JSON.stringify(d.error || {}) };
    points.push(...(d.dataPoints || []));
    page = d.nextPageToken;
    if (!page) break;
  }
  return { nights: byDay(points) };
}

module.exports = async function handler(req, res) {
  const url = new URL(req.url, 'https://' + req.headers.host);
  const action = url.pathname.split('/').pop(), origin = 'https://' + req.headers.host;
  res.setHeader('Cache-Control', 'private, no-store');
  const post = ['code', 'link', 'logout'].includes(action);
  if (!post && !['login', 'callback', 'sleep'].includes(action)) return json(res, 404, { error: 'not_found' });
  if (req.method !== (post ? 'POST' : 'GET')) return json(res, 405, { error: 'method' });
  if (post && req.headers.origin !== origin) return json(res, 403, { error: 'origin' });
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) return json(res, 503, { error: 'setup' });
  const redirect = origin + '/api/google/callback';

  try {
    if (action === 'login') {
      const state = crypto.randomBytes(24).toString('base64url');
      res.setHeader('Set-Cookie', cookie(STATE, state, 600));
      return go(res, 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
        client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: redirect, response_type: 'code',
        scope: SCOPE, access_type: 'offline', prompt: 'consent', state
      }));
    }
    if (action === 'callback') {
      const state = readCookie(req, STATE), clear = cookie(STATE, '', 0);
      const fail = why => { res.setHeader('Set-Cookie', clear); return go(res, '/health.html?sleep=' + why); };
      if (!state || url.searchParams.get('state') !== state) return fail('expired');
      if (!url.searchParams.get('code')) return fail('declined');
      const t = await token({ grant_type: 'authorization_code', code: url.searchParams.get('code'), redirect_uri: redirect });
      if (!t.ok || !t.data.refresh_token) { console.error('google sign-in failed:', t.data.error); return fail('failed'); }
      if (!String(t.data.scope || '').split(' ').includes(SCOPE)) return fail('declined');
      res.setHeader('Set-Cookie', [clear, cookie(COOKIE, seal('cookie', { rt: t.data.refresh_token }), YEAR)]);
      return go(res, '/health.html?sleep=connected');
    }
    if (action === 'logout') { res.setHeader('Set-Cookie', cookie(COOKIE, '', 0)); return json(res, 200, { ok: true }); }
    if (action === 'link') {
      const got = open('link', req.body && req.body.code);
      if (!got || got.exp < Date.now()) return json(res, 400, { error: 'code' });
      res.setHeader('Set-Cookie', cookie(COOKIE, seal('cookie', { rt: got.rt }), YEAR));
      return json(res, 200, { ok: true });
    }

    const saved = open('cookie', readCookie(req, COOKIE));
    if (!saved) return json(res, 401, { error: 'disconnected' });
    if (action === 'code') return json(res, 200, { code: seal('link', { rt: saved.rt, exp: Date.now() + 600000 }) });

    const t = await token({ grant_type: 'refresh_token', refresh_token: saved.rt });
    if (!t.ok) {
      if (t.data.error !== 'invalid_grant') { console.error('google token failed:', t.data.error); return json(res, 502, { error: 'google' }); }
      res.setHeader('Set-Cookie', cookie(COOKIE, '', 0));
      return json(res, 401, { error: 'expired' });
    }
    const s = await getSleep(t.data.access_token);
    if (!s.nights) {
      console.error('google health failed:', s.status, s.detail);
      return json(res, 502, { error: /ACCOUNT_NOT_LINKED/.test(s.detail) ? 'not_linked' : s.status === 403 ? 'denied' : 'google' });
    }
    res.setHeader('Set-Cookie', cookie(COOKIE, seal('cookie', { rt: t.data.refresh_token || saved.rt }), YEAR));
    return json(res, 200, { nights: s.nights });
  } catch (e) {
    console.error('sleep api error:', e && e.message);
    return json(res, 502, { error: 'google' });
  }
};
