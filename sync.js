// =============================================================
// Shared cloud-sync helper. Each page calls initCloudSync({...}).
// Uses the same Supabase project URL + publishable key as
// topbar.js / gym.html.
//
// Changes are merged key by key: a push re-reads the cloud row and
// only touches keys edited here, so pages that share a row (health
// and water) and devices with old data can't wipe each other.
// =============================================================
(function () {
  'use strict';
  const SUPABASE_URL = 'https://yimkeakutpuefcdsyvfo.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_RJTD-oHk8ZEIjs86mhXk0A_d8Xl_6kK';

  // JSON with sorted keys: Postgres jsonb does not preserve key order.
  function canon(v) {
    return JSON.stringify(v, function (_, x) {
      if (!x || typeof x !== 'object' || Array.isArray(x)) return x;
      const out = {};
      Object.keys(x).sort().forEach(function (k) { out[k] = x[k]; });
      return out;
    });
  }
  function parse(v) { try { return JSON.parse(v); } catch (e) { return v; } }

  window.initCloudSync = function (config) {
    const appKey = config && config.appKey;
    const syncedKeys = (config && config.syncedKeys) || [];
    const syncedPrefixes = (config && config.syncedPrefixes) || [];
    const onApplied = config && config.onApplied;
    // Called once, after the first load from the cloud has worked or failed.
    const ready = function () { if (config && typeof config.onReady === 'function') config.onReady(); };
    if (!appKey || !window.supabase || !SUPABASE_URL || !SUPABASE_KEY ||
        SUPABASE_URL.indexOf('PASTE-') === 0 || SUPABASE_KEY.indexOf('PASTE-') === 0) { ready(); return; }

    const origSet = localStorage.setItem.bind(localStorage);
    const origRemove = localStorage.removeItem.bind(localStorage);

    // Remembered between visits:
    //   dirty = keys edited here but not yet in the cloud
    //   seen  = keys known to have been in the cloud, so a missing one
    //           means "deleted elsewhere", not "never uploaded"
    const META_KEY = 'cloudsync:' + appKey + ':' + window.location.pathname;
    const meta = parse(localStorage.getItem(META_KEY)) || {};
    const dirty = new Set(meta.dirty || []);
    let seen = new Set(meta.seen || []);
    function saveMeta() {
      try { origSet(META_KEY, JSON.stringify({ dirty: [...dirty], seen: [...seen] })); } catch (e) {}
    }

    let pushTimer = null, pushing = false, lastRow = null;

    function matches(k) {
      return !!k && (syncedKeys.indexOf(k) !== -1 ||
        syncedPrefixes.some(function (p) { return k.indexOf(p) === 0; }));
    }
    function listAllKeys() {
      const out = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (matches(k)) out.push(k);
      }
      return out;
    }
    function rememberRow(row) {
      lastRow = row;
      seen = new Set(Object.keys(row).filter(matches));
      saveMeta();
    }
    function schedulePush() { clearTimeout(pushTimer); pushTimer = setTimeout(pushNow, 250); }
    function markDirty(k) { dirty.add(k); saveMeta(); schedulePush(); }

    // Always do the real write first; sync errors must never block it.
    localStorage.setItem = function (k, v) {
      origSet(k, v);
      try { if (matches(k)) markDirty(k); } catch (e) {}
    };
    localStorage.removeItem = function (k) {
      origRemove(k);
      try { if (matches(k)) markDirty(k); } catch (e) {}
    };

    function applyRemote(remote) {
      if (!remote || typeof remote !== 'object') return;
      let changed = false;
      Object.keys(remote).forEach(function (k) {
        if (!matches(k) || dirty.has(k)) return;
        const local = localStorage.getItem(k);
        if (local !== null && canon(parse(local)) === canon(remote[k])) return;
        try { origSet(k, JSON.stringify(remote[k])); changed = true; } catch (e) {}
      });
      listAllKeys().forEach(function (k) {
        if (k in remote || dirty.has(k)) return;
        if (seen.has(k)) { origRemove(k); changed = true; }
        else dirty.add(k); // only exists here so far: upload it
      });
      rememberRow(remote);
      if (dirty.size) schedulePush();
      if (changed && typeof onApplied === 'function') { try { onApplied(); } catch (e) {} }
    }

    // The cloud row with this device's unsynced edits laid on top.
    function withEdits(row) {
      const out = Object.assign({}, row);
      dirty.forEach(function (k) {
        const v = localStorage.getItem(k);
        if (v === null) delete out[k]; else out[k] = parse(v);
      });
      return out;
    }

    const supa = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

    async function fetchRow() {
      const { data, error } = await supa.from('app_state').select('data').eq('key', appKey).maybeSingle();
      if (error) throw error;
      return (data && data.data) || {};
    }
    async function pull() {
      try { applyRemote(await fetchRow()); }
      catch (e) { console.warn('Cloud sync: could not load "' + appKey + '"', e); }
    }
    async function pushNow() {
      if (!dirty.size) return;
      if (pushing) { schedulePush(); return; }
      pushing = true;
      try {
        const row = await fetchRow();
        const sent = new Map([...dirty].map(function (k) { return [k, localStorage.getItem(k)]; }));
        const state = withEdits(row);
        if (canon(state) !== canon(row)) {
          const { error } = await supa.from('app_state').upsert(
            { key: appKey, data: state, updated_at: new Date().toISOString() },
            { onConflict: 'key' }
          );
          if (error) throw error;
        }
        // Keys edited again while the request was running stay dirty.
        sent.forEach(function (v, k) { if (localStorage.getItem(k) === v) dirty.delete(k); });
        applyRemote(state);
      } catch (e) {
        console.warn('Cloud sync: could not save "' + appKey + '"', e);
      } finally { pushing = false; }
    }

    // Last-chance push when the page is closed or backgrounded.
    function flush() {
      if (!dirty.size || !lastRow || navigator.onLine === false) return;
      const state = withEdits(lastRow);
      const keys = [...dirty];
      function restore() { keys.forEach(function (k) { dirty.add(k); }); saveMeta(); }
      clearTimeout(pushTimer);
      dirty.clear();
      rememberRow(state);
      try {
        fetch(SUPABASE_URL + '/rest/v1/app_state?on_conflict=key', {
          method: 'POST',
          headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': 'Bearer ' + SUPABASE_KEY,
            'Content-Type': 'application/json',
            'Prefer': 'resolution=merge-duplicates',
          },
          body: JSON.stringify({ key: appKey, data: state, updated_at: new Date().toISOString() }),
          keepalive: true,
        }).then(function (r) { if (!r.ok) restore(); }).catch(restore);
      } catch (e) { restore(); }
    }

    pull().then(ready);
    supa.channel('app_state_' + appKey)
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'app_state', filter: 'key=eq.' + appKey,
      }, function (payload) {
        if (payload.new && payload.new.data) applyRemote(payload.new.data);
      })
      .subscribe();

    // An edit made in another tab on this device.
    window.addEventListener('storage', function (e) {
      if (!e.key || !matches(e.key)) return;
      const inCloud = lastRow && e.key in lastRow ? canon(lastRow[e.key]) : null;
      const now = e.newValue === null ? null : canon(parse(e.newValue));
      if (now !== inCloud) markDirty(e.key);
    });
    window.addEventListener('beforeunload', flush);
    window.addEventListener('pagehide', flush);
    // Phones drop the live connection in the background, so catch up on return.
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) flush(); else pull();
    });
  };
})();
