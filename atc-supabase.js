/* Aptitude Command: sign-in, callsigns and score saving through Supabase.
   Load after the Supabase library:
     <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>
     <script src="atc-supabase.js"></script>
   Games call window.ATCScore.offer({ gameId, score, rawScore, duration, notes }) when a run ends.
   The dashboard uses window.ATCAuth (client, onChange, openPanel, signOut). */
(function () {
  'use strict';

  var SUPABASE_URL = 'https://puhjeouvsxmktregwrvo.supabase.co';
  // Publishable key: safe in the browser. Database rules decide what it can read and write.
  var SUPABASE_KEY = 'sb_publishable_XBti1CjlnkTuXAmRahqB4g_y4-xwVMd';
  var DASHBOARD_URL = 'index.html';
  var CALLSIGN_KEY = 'atc_callsign';       // read by the dashboard for display
  var PENDING_KEY = 'atc_pending_score';   // a result waiting for sign-in
  var PENDING_MAX_AGE_MS = 24 * 60 * 60 * 1000;
  var GAME_IDS = ['behavioural', 'relationships', 'radar', 'accuracy', 'coded', 'spatial', 'diffdash'];

  if (!window.supabase || !window.supabase.createClient) {
    console.error('Aptitude Command: the Supabase library did not load, so scores cannot be saved.');
    window.ATCScore = { offer: function () {} };
    return;
  }

  var client = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });

  var state = { ready: false, user: null, profile: null };
  var listeners = [];

  // ---------- small helpers ----------
  function store(key, value) {
    try {
      if (value === null || value === undefined) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {}
  }
  function load(key) {
    try { var raw = window.localStorage.getItem(key); return raw === null ? null : JSON.parse(raw); } catch (e) { return null; }
  }
  function sanitizeCallsign(v) {
    return String(v || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 16);
  }
  function el(tag, className, text) {
    var n = document.createElement(tag);
    if (className) n.className = className;
    if (text) n.textContent = text;
    return n;
  }
  function shortText(v, max) {
    return String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
  }
  function friendlyError(err) {
    var msg = (err && (err.message || err.error_description)) || String(err || 'Something went wrong');
    if (/duplicate key|23505|profiles_callsign_key/i.test(msg)) return 'That callsign is taken. Try another.';
    if (/rate limit|too many/i.test(msg)) return msg.replace(/^.*?(Too many|Hourly)/i, '$1');
    if (/Failed to fetch|NetworkError/i.test(msg)) return 'No connection. Check your internet and try again.';
    return msg;
  }
  function notify() {
    if (state.profile) store(CALLSIGN_KEY, state.profile.callsign);
    listeners.forEach(function (fn) { try { fn(state.profile, state.user); } catch (e) { console.error(e); } });
  }
  function stopKeys(input, onEnter) {
    // Keep typing from triggering the game's keyboard shortcuts.
    ['keydown', 'keyup', 'keypress'].forEach(function (type) {
      input.addEventListener(type, function (e) {
        e.stopPropagation();
        if (type === 'keydown' && e.key === 'Enter' && onEnter) { e.preventDefault(); onEnter(); }
      });
    });
  }

  // ---------- profile ----------
  async function loadProfile() {
    if (!state.user) { state.profile = null; return null; }
    var res = await client.from('profiles').select('callsign').eq('id', state.user.id).maybeSingle();
    if (res.error) throw res.error;
    state.profile = res.data || null;
    return state.profile;
  }

  async function claimCallsign(raw) {
    var callsign = sanitizeCallsign(raw);
    if (callsign.length < 2) throw new Error('Callsign must be 2 to 16 letters, numbers or hyphens.');
    var res = await client.from('profiles').insert({ id: state.user.id, callsign: callsign });
    if (res.error) throw res.error;
    state.profile = { callsign: callsign };
    notify();
    return callsign;
  }

  // ---------- saving ----------
  function cleanResult(result) {
    var gameId = String(result && result.gameId || '');
    if (GAME_IDS.indexOf(gameId) === -1) throw new Error('Unknown game: ' + gameId);
    var score = Math.round(Math.max(0, Math.min(100, Number(result.score) || 0)) * 10) / 10;
    return {
      gameId: gameId,
      score: score,
      rawScore: shortText(result.rawScore, 24),
      duration: shortText(result.duration, 24),
      notes: shortText(result.notes, 140)
    };
  }

  async function insertScore(r) {
    var res = await client.from('scores').insert({
      game_id: r.gameId, score: r.score,
      raw_score: r.rawScore || null, duration: r.duration || null, notes: r.notes || null
    });
    if (res.error) throw res.error;
  }

  // ---------- panel ----------
  var extraCss = '#atc-score-panel .atc-sub{margin:0 0 10px;font-size:12px;color:#94a3b8}' +
    '#atc-score-panel input[type=email]{text-transform:none;color:#e2e8f0;font:500 14px system-ui,sans-serif}' +
    '#atc-score-panel .atc-or{margin:10px 0;text-align:center;font-size:11px;color:#64748b;text-transform:uppercase;letter-spacing:.08em}' +
    '#atc-score-panel .atc-link{background:none;border:0;padding:0;color:#67e8f9;font:600 12px system-ui,sans-serif;cursor:pointer;text-decoration:underline;flex:none}' +
    '#atc-score-panel .atc-foot{display:flex;justify-content:space-between;gap:8px;margin-top:10px;font-size:12px;color:#94a3b8}' +
    '#atc-score-panel .atc-close{position:absolute;top:8px;right:10px;flex:none;padding:2px 8px;border:0;color:#94a3b8;font-size:18px;line-height:1}';
  (function addCss() {
    var s = document.createElement('style');
    s.textContent = extraCss;
    document.head.appendChild(s);
  })();

  function openPanel(opts) {
    opts = opts || {};
    var old = document.getElementById('atc-score-panel');
    if (old) old.remove();

    var panel = el('div');
    panel.id = 'atc-score-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Aptitude Command sign-in');
    var close = el('button', 'atc-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close');
    close.addEventListener('click', function () { panel.remove(); });
    panel.appendChild(close);

    panel.appendChild(el('p', 'atc-title', 'Leaderboard'));
    if (opts.result) {
      var summary = el('p', 'atc-summary', opts.result.score + '%');
      if (opts.result.rawScore) summary.appendChild(el('span', '', opts.result.rawScore));
      panel.appendChild(summary);
    }
    var body = el('div');
    var status = el('p', 'atc-status');
    status.setAttribute('aria-live', 'polite');
    panel.append(body, status);
    document.body.appendChild(panel);

    function setStatus(text, tone) {
      status.textContent = text || '';
      status.className = 'atc-status' + (tone ? ' atc-' + tone : '');
    }

    function render() {
      body.replaceChildren();
      setStatus('');
      if (!state.ready) { setStatus('Connecting...'); return; }

      if (!state.user) {
        body.appendChild(el('p', 'atc-sub', opts.result
          ? 'Sign in to save this score. It is kept on this device until you do.'
          : 'Sign in to save your scores and own your callsign.'));
        var google = el('button', 'atc-primary', 'Continue with Google');
        google.type = 'button';
        google.addEventListener('click', async function () {
          google.disabled = true;
          var r = await client.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: window.location.href } });
          if (r.error) { setStatus(friendlyError(r.error), 'error'); google.disabled = false; }
        });
        var row1 = el('div', 'atc-actions'); row1.appendChild(google);
        body.appendChild(row1);
        body.appendChild(el('p', 'atc-or', 'or email me a sign-in link'));
        var email = el('input');
        email.type = 'email';
        email.autocomplete = 'email';
        email.placeholder = 'you@example.com';
        email.setAttribute('aria-label', 'Email address');
        var send = el('button', '', 'Send link');
        send.type = 'button';
        async function sendLink() {
          var addr = email.value.trim();
          if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(addr)) { setStatus('Enter a valid email address.', 'error'); return; }
          send.disabled = true;
          setStatus('Sending...');
          var r = await client.auth.signInWithOtp({ email: addr, options: { emailRedirectTo: window.location.href } });
          if (r.error) { setStatus(friendlyError(r.error), 'error'); send.disabled = false; return; }
          setStatus('Check your email and open the link on this device.', 'ok');
        }
        stopKeys(email, sendLink);
        send.addEventListener('click', sendLink);
        var row2 = el('div', 'atc-actions'); row2.appendChild(send);
        body.append(email, row2);
        return;
      }

      if (!state.profile) {
        body.appendChild(el('p', 'atc-sub', 'Choose your callsign. It shows publicly on the leaderboard, so don\'t use your real name.'));
        var input = el('input');
        input.maxLength = 16;
        input.autocomplete = 'off';
        input.placeholder = 'e.g. SYD-TWR';
        input.setAttribute('aria-label', 'Callsign');
        input.value = sanitizeCallsign(load(CALLSIGN_KEY));
        input.addEventListener('input', function () { input.value = sanitizeCallsign(input.value); });
        var claim = el('button', 'atc-primary', 'Claim callsign');
        claim.type = 'button';
        async function doClaim() {
          claim.disabled = true;
          setStatus('Claiming...');
          try {
            await claimCallsign(input.value);
            render();
            if (opts.onReady) opts.onReady();
          } catch (e) { setStatus(friendlyError(e), 'error'); claim.disabled = false; }
        }
        stopKeys(input, doClaim);
        claim.addEventListener('click', doClaim);
        var row = el('div', 'atc-actions'); row.appendChild(claim);
        body.append(input, row);
        setTimeout(function () { input.focus(); }, 50);
        return;
      }

      var foot = el('div', 'atc-foot');
      foot.appendChild(el('span', '', 'Signed in as ' + state.profile.callsign));
      var out = el('button', 'atc-link', 'Sign out');
      out.type = 'button';
      out.addEventListener('click', async function () { await signOut(); render(); });
      foot.appendChild(out);
      body.appendChild(foot);
      if (opts.onReady) opts.onReady(setStatus);
    }

    panel._render = render;
    render();
    return { panel: panel, setStatus: setStatus, render: render };
  }

  async function signOut() {
    await client.auth.signOut();
    state.user = null;
    state.profile = null;
    store(CALLSIGN_KEY, null);
    notify();
  }

  // Called by each game when a run ends.
  function offer(result) {
    var r;
    try { r = cleanResult(result); } catch (e) { console.error('ATCScore:', e.message); return; }
    // Only park the result when it can't be saved straight away.
    var parked = !state.profile;
    if (parked) store(PENDING_KEY, { result: r, at: Date.now() });

    var saved = false;
    var ui = openPanel({
      result: r,
      onReady: async function (setStatus) {
        if (saved) return;
        setStatus = setStatus || ui.setStatus;
        if (!state.profile) return;
        saved = true;
        if (parked && !load(PENDING_KEY)) {
          // Another tab already saved it after signing in.
          setStatus('Saved for ' + state.profile.callsign + '.', 'ok');
          return;
        }
        setStatus('Saving for ' + state.profile.callsign + '...');
        try {
          await insertScore(r);
          store(PENDING_KEY, null);
          setStatus('Saved for ' + state.profile.callsign + '.', 'ok');
          setTimeout(function () { var p = document.getElementById('atc-score-panel'); if (p) p.remove(); }, 3000);
        } catch (e) {
          saved = false;
          console.error('ATCScore save failed:', e);
          setStatus('Could not save: ' + friendlyError(e), 'error');
        }
      }
    });
  }

  // A score finished before signing in is saved once the player is signed in with a callsign.
  var pendingBusy = false;
  async function savePending() {
    if (pendingBusy || document.getElementById('atc-score-panel')) return;
    var p = load(PENDING_KEY);
    if (!p || !p.result || !state.profile) return;
    if (!p.at || Date.now() - p.at > PENDING_MAX_AGE_MS) { store(PENDING_KEY, null); return; }
    try {
      pendingBusy = true;
      var r = cleanResult(p.result);
      store(PENDING_KEY, null);
      await insertScore(r);
      var ui = openPanel({ result: r });
      ui.setStatus('Your earlier score was saved for ' + state.profile.callsign + '.', 'ok');
      setTimeout(function () { var x = document.getElementById('atc-score-panel'); if (x) x.remove(); }, 4000);
    } catch (e) {
      console.error('Pending score not saved:', e);
    } finally {
      pendingBusy = false;
    }
  }

  // ---------- back button on game pages ----------
  (function addBackButton() {
    var path = window.location.pathname;
    if (/(^|\/)(index\.html)?$/.test(path)) return;
    if (document.getElementById('atc-back-dashboard')) return;
    var link = document.createElement('a');
    link.id = 'atc-back-dashboard';
    link.href = DASHBOARD_URL;
    link.textContent = '← Back to Dashboard';
    var spacer = document.createElement('div');
    spacer.setAttribute('aria-hidden', 'true');
    spacer.style.height = '72px';
    function add() { document.body.append(spacer, link); }
    if (document.body) add(); else document.addEventListener('DOMContentLoaded', add);
  })();

  // ---------- session tracking ----------
  async function syncSession(session) {
    state.user = session ? session.user : null;
    try { await loadProfile(); } catch (e) { console.error('Profile load failed:', e); state.profile = null; }
    state.ready = true;
    notify();
    var p = document.getElementById('atc-score-panel');
    if (p && p._render) p._render();
    savePending();
  }

  client.auth.onAuthStateChange(function (event, session) {
    // Run outside the auth callback, as the Supabase docs advise.
    setTimeout(function () { syncSession(session); }, 0);
  });

  window.ATCAuth = {
    client: client,
    openPanel: openPanel,
    signOut: signOut,
    onChange: function (fn) { listeners.push(fn); if (state.ready) fn(state.profile, state.user); },
    get profile() { return state.profile; },
    get ready() { return state.ready; }
  };
  window.ATCScore = { offer: offer };
})();
