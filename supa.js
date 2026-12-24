/* DealHub on Supabase: provides window.claude.use('db' | 'user' | 'assets')
   on top of supabase-js, plus the sign-in screen. */
(() => {
  const SB_URL = 'https://auxqeblnkagpygchiggw.supabase.co';
  const SB_KEY = 'sb_publishable_S_WmFPMDBVIozMLfvEFDnA_i0Pjw9FZ';
  const LANDING = location.hash + location.search;
  const LP = new URLSearchParams(location.hash.slice(1) + '&' + location.search.slice(1));
  const LINK_ERR = LP.get('error_code') || LP.get('error') || '';
  document.documentElement.classList.add('dh-wait');
  { const st = document.createElement('style');
    st.textContent = 'html.dh-wait body>*:not(.dh-auth){visibility:hidden}html.dh-wait body{background:linear-gradient(105deg,#1f93a8 0%,#2f86c8 32%,#3b58a7 66%,#1b3f96 100%);min-height:100vh}';
    document.head.append(st); }
  const unwait = () => document.documentElement.classList.remove('dh-wait');
  const sb = window.supabase.createClient(SB_URL, SB_KEY);
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let session = null, resolveReady;
  const ready = new Promise(r => (resolveReady = r));

  /* ---------- db ---------- */
  const split = p => { const i = p.indexOf('/'); return [p.slice(0, i), p.slice(i + 1)]; };
  const snapDoc = (id, data) => ({ id, exists: data != null, data: () => data, metadata: { fromCache: false } });
  const fail = e => { throw new Error(e.message || 'Supabase error'); };
  let chan = 0;

  function watch(col, onChange) {
    const ch = sb.channel('dh-' + col + '-' + (++chan))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'docs', filter: 'col=eq.' + col }, onChange)
      .subscribe();
    return () => sb.removeChannel(ch);
  }
  function debounce(fn, ms) { let t; return () => { clearTimeout(t); t = setTimeout(fn, ms); }; }

  const db = {
    collection(col) {
      const load = async () => {
        const { data, error } = await sb.from('docs').select('id,data').eq('col', col);
        if (error) fail(error);
        return { docs: data.map(r => snapDoc(r.id, r.data)), size: data.length, empty: !data.length, metadata: { fromCache: false } };
      };
      return {
        get: load,
        onSnapshot(cb, err) {
          const run = () => load().then(cb, e => err && err(e));
          run();
          return watch(col, debounce(run, 150));
        }
      };
    },
    doc(path) {
      const [col, id] = split(path);
      const load = async () => {
        const { data, error } = await sb.from('docs').select('data').eq('col', col).eq('id', id).maybeSingle();
        if (error) fail(error);
        return snapDoc(id, data ? data.data : null);
      };
      return {
        id,
        get: load,
        async set(obj) {
          const { error } = await sb.from('docs').upsert({ col, id, data: JSON.parse(JSON.stringify(obj)) });
          if (error) fail(error);
        },
        async update(obj) {
          const cur = await load();
          const { error } = await sb.from('docs').update({ data: { ...(cur.data() || {}), ...obj } }).eq('col', col).eq('id', id);
          if (error) fail(error);
        },
        async delete() {
          const { error } = await sb.from('docs').delete().eq('col', col).eq('id', id);
          if (error) fail(error);
        },
        onSnapshot(cb, err) {
          const run = () => load().then(cb, e => err && err(e));
          run();
          return watch(col, p => { const r = p.new && p.new.id ? p.new : p.old; if (!r || r.id === id) run(); });
        }
      };
    }
  };

  /* ---------- user ---------- */
  const COLORS = ['#1e4299', '#1f93a8', '#3b58a7', '#2f86c8', '#5d6a84', '#1f9e8f'];
  const colorOf = id => COLORS[[...String(id)].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
  const avatar = (name, id) => {
    const ini = (name || '?').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" rx="32" fill="${colorOf(id)}"/><text x="32" y="41" font-family="Arial" font-size="24" font-weight="700" fill="#fff" text-anchor="middle">${esc(ini)}</text></svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  };
  const toProfile = (p, id) => ({
    id, name: p?.name || '', email: p?.email || null, avatarUrl: avatar(p?.name || p?.email, id),
    color: colorOf(id), isMe: id === session?.user?.id, guest: false, roles: null
  });
  async function myRole() {
    const { data } = await sb.from('docs').select('data').eq('col', 'users').eq('id', session.user.id).maybeSingle();
    const r = data?.data?.role || 'none';
    if (['admin', 'approver', 'presales', 'sales', 'none'].includes(r)) return r;
    const { data: c } = await sb.from('docs').select('data').eq('col', 'config').eq('id', 'roles').maybeSingle();
    return (c?.data?.list || []).find(x => x.k === r)?.base || 'none';
  }
  const user = {
    async id() { return session?.user?.id || null; },
    async me() {
      const id = session.user.id, role = await myRole();
      const { data: p } = await sb.from('profiles').select('name,email').eq('id', id).maybeSingle();
      const name = p?.name || session.user.email;
      return { id, name, email: session.user.email, avatarUrl: avatar(name, id), color: colorOf(id), isOwner: role === 'admin', canEdit: role === 'admin' };
    },
    async isOwner() { return (await myRole()) === 'admin'; },
    async canEdit() { return (await myRole()) === 'admin'; },
    async can() { return null; },
    async name() { return (await this.me()).name; },
    async email() { return session?.user?.email || null; },
    async profiles(ids) {
      ids = [...new Set([].concat(ids || []))];
      const real = ids.filter(i => UUID.test(i));
      const out = {};
      if (real.length) {
        const { data } = await sb.from('profiles').select('id,name,email').in('id', real);
        (data || []).forEach(p => (out[p.id] = toProfile(p, p.id)));
      }
      ids.forEach(i => { if (!out[i]) out[i] = toProfile(null, i); });
      return out;
    },
    async search(q) {
      let qy = sb.from('profiles').select('id,name,email').order('name').limit(8);
      q = (q || '').trim().replace(/[%,()]/g, '');
      if (q) qy = qy.or(`name.ilike.%${q}%,email.ilike.%${q}%`);
      const { data } = await qy;
      return (data || []).map(p => ({ ...toProfile(p, p.id), name: p.name || p.email }));
    }
  };

  /* ---------- assets (private bucket, opened through signed URLs) ---------- */
  const assets = {
    async upload(file) {
      const safe = (file.name || 'dokumen').replace(/[^\w.\-]+/g, '_').slice(-80);
      const path = `${session.user.id}/${crypto.randomUUID()}-${safe}`;
      const { error } = await sb.storage.from('docs').upload(path, file, { contentType: file.type || 'application/octet-stream' });
      if (error) fail(error);
      return { id: path, url: '/_blob/' + path, sizeBytes: file.size, contentType: file.type };
    },
    async list() { return { assets: [], usage: {} }; },
    async delete(id) { const { error } = await sb.storage.from('docs').remove([id]); if (error) fail(error); }
  };
  document.addEventListener('click', e => {
    const a = e.target.closest && e.target.closest('a[href^="/_blob/"]');
    if (!a) return;
    e.preventDefault();
    const w = window.open('', '_blank');
    const path = decodeURIComponent(a.getAttribute('href').slice(7));
    sb.storage.from('docs').createSignedUrl(path, 300).then(({ data, error }) => {
      if (error || !data) { if (w) w.close(); alert('Dokumen tidak bisa dibuka: ' + (error?.message || '')); return; }
      if (w) w.location = data.signedUrl; else location.href = data.signedUrl;
    });
  }, true);

  window.claude = { use: async name => { await ready; return { db, user, assets }[name] || null; } };

  /* ---------- sign-in screen ---------- */
  const css = `
  .dh-auth{position:fixed;inset:0;z-index:100;display:grid;place-items:center;padding:20px;background:linear-gradient(105deg,#1f93a8 0%,#2f86c8 32%,#3b58a7 66%,#1b3f96 100%);font:16px/1.5 Inter,system-ui,sans-serif;color:#0d1b36;overflow:auto}
  .dh-card{background:#fff;border-radius:14px;width:min(420px,100%);padding:28px;box-shadow:0 20px 60px rgb(0 0 0 / .25)}
  .dh-card img{height:42px;display:block;margin-bottom:14px}
  .dh-card h1{font:700 30px/1.1 "Space Grotesk",Inter,sans-serif;margin:0}
  .dh-card p{margin:6px 0 18px;color:#4a5b77;font-size:14px}
  .dh-tabs{display:flex;gap:6px;background:#eef6fb;border-radius:10px;padding:4px;margin-bottom:16px}
  .dh-tabs button{flex:1;border:0;background:transparent;border-radius:8px;min-height:40px;font:600 15px Inter,sans-serif;color:#4a5b77;cursor:pointer}
  .dh-tabs button[aria-selected=true]{background:#fff;color:#1e4299;box-shadow:0 1px 4px rgb(0 0 0 / .12)}
  .dh-card label{display:flex;flex-direction:column;gap:4px;font-size:13px;font-weight:600;color:#4a5b77;margin-bottom:12px}
  .dh-card input{font:16px Inter,sans-serif;min-height:46px;padding:8px 12px;border:1px solid #d2e2ee;border-radius:8px;color:#0d1b36;background:#fff}
  .dh-card input:focus{outline:3px solid #3eb9c5;outline-offset:1px}
  .dh-nt{border:0;padding:0;margin:0 0 14px;display:flex;flex-wrap:wrap;gap:6px 18px;align-items:center}
  .dh-nt legend{font-size:13px;font-weight:600;color:#4a5b77;padding:0;margin-bottom:6px;width:100%}
  .dh-card .dh-nt label{flex-direction:row;align-items:center;gap:8px;margin:0;font-size:14px;font-weight:500;color:#0d1b36;cursor:pointer;min-height:32px}
  .dh-card .dh-nt input{width:18px;height:18px;min-height:0;padding:0;accent-color:#1e4299}
  .dh-pwbox{position:relative;display:block}
  .dh-pwbox input{width:100%;box-sizing:border-box;padding-right:52px}
  .dh-eye{position:absolute;right:4px;top:50%;transform:translateY(-50%);width:44px;height:40px;border:0;border-radius:6px;background:transparent;color:#4a5b77;cursor:pointer;display:grid;place-items:center}
  .dh-eye:hover{color:#1e4299;background:#eef6fb}
  .dh-eye:focus-visible{outline:3px solid #3eb9c5;outline-offset:1px}
  .dh-go{width:100%;min-height:48px;border:0;border-radius:8px;background:#1e4299;color:#fff;font:600 16px Inter,sans-serif;cursor:pointer;margin-top:4px}
  .dh-go:disabled{opacity:.6}
  .dh-link{background:none;border:0;color:#1e4299;font:600 14px Inter,sans-serif;cursor:pointer;padding:8px 0;margin-top:6px}
  .dh-msg{font-size:14px;margin-top:12px;min-height:20px}.dh-msg.err{color:#d1243a}.dh-msg.ok{color:#0b7d48}
  .dh-ok{width:64px;height:64px;border-radius:50%;display:grid;place-items:center;margin:4px 0 16px;background:linear-gradient(135deg,#3eb9c5,#1e4299)}
  .dh-ok svg{width:30px;height:30px}
  .dh-steps{list-style:none;padding:0;margin:4px 0 20px;display:grid;gap:10px}
  .dh-steps li{display:grid;grid-template-columns:28px 1fr;gap:10px;align-items:start;font-size:14px;color:#0d1b36}
  .dh-steps li span{width:28px;height:28px;border-radius:50%;display:grid;place-items:center;font-weight:700;font-size:13px;background:#eef6fb;color:#1e4299}
  .dh-steps li.done span{background:#1f9e8f;color:#fff}
  .dh-steps b{display:block}.dh-steps small{color:#4a5b77;font-size:13px}
  .dh-out{margin-left:8px;min-height:32px!important;padding:0 12px!important;border-radius:99px!important;font-size:13px!important;background:rgb(255 255 255 / .16)!important;color:#fff!important;border:1px solid rgb(255 255 255 / .4)!important}`;
  let mode = 'in', box;
  const EYE = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.6 10.6 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7c1.9 0 3.6-.6 5-1.4"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
  let thanksEmail = '';
  function renderThanks() {
    const confirmed = mode === 'welcome';
    const tick = '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
    const step = (n, done, t, d) => `<li class="${done ? 'done' : ''}"><span>${done ? '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-label="selesai"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>' : n}</span><div><b>${t}</b><small>${d}</small></div></li>`;
    box.innerHTML = `<div class="dh-card" role="dialog" aria-labelledby="dh-ty">
      <img src="logo.png" alt="TMS">
      <div class="dh-ok">${tick}</div>
      <h1 id="dh-ty">Terima kasih telah mendaftar di DealHub</h1>
      <p>${confirmed ? 'Email Anda sudah terkonfirmasi. Akun Anda siap dipakai.' : `Akun Anda sudah dibuat${thanksEmail ? ' untuk <b>' + esc(thanksEmail) + '</b>' : ''}. Tinggal satu langkah lagi.`}</p>
      <ol class="dh-steps">
        ${step(1, true, 'Akun dibuat', 'Terdaftar sebagai Account Manager.')}
        ${step(2, confirmed, 'Konfirmasi email', confirmed ? 'Email sudah terkonfirmasi.' : 'Klik link di email dari DealHub. Cek juga folder spam.')}
        ${step(3, false, 'Mulai pakai DealHub', 'Admin dapat mengubah role Anda menjadi Presales atau Approver bila perlu.')}
      </ol>
      <button class="dh-go" type="button" id="dh-next">${confirmed ? 'Masuk ke DealHub' : 'Kembali ke halaman masuk'}</button>
    </div>`;
    const b = box.querySelector('#dh-next');
    b.onclick = () => { if (confirmed) { mode = 'in'; hideAuth(); } else { mode = 'in'; render(); } };
    b.focus();
  }
  function render() {
    if (mode === 'thanks' || mode === 'welcome') return renderThanks();
    const T = { in: 'Masuk', up: 'Daftar', reset: 'Lupa password', newpw: 'Password baru', resend: 'Kirim ulang link konfirmasi' };
    box.innerHTML = `<form class="dh-card" novalidate>
      <img src="logo.png" alt="TMS">
      <h1>DealHub</h1>
      <p>TMS Consulting · Presales &amp; Solution Architect</p>
      ${mode === 'in' || mode === 'up' ? `<div class="dh-tabs" role="tablist"><button type="button" role="tab" data-m="in" aria-selected="${mode === 'in'}">Masuk</button><button type="button" role="tab" data-m="up" aria-selected="${mode === 'up'}">Daftar</button></div>` : `<p style="margin-top:-6px"><b>${T[mode]}</b></p>`}
      ${mode === 'up' ? '<label>Nama lengkap<input id="dh-name" autocomplete="name" required></label>' : ''}
      ${mode !== 'newpw' ? '<label>Email kantor<input id="dh-email" type="email" autocomplete="email" required></label>' : ''}
      ${mode === 'up' ? '<label>Nomor WhatsApp<input id="dh-phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="mis. 0812 3456 7890"></label>' : ''}
      ${mode === 'in' || mode === 'up' || mode === 'newpw' ? `<label>Password<span class="dh-pwbox"><input id="dh-pw" aria-label="Password" type="password" autocomplete="${mode === 'in' ? 'current-password' : 'new-password'}" minlength="8" required><button type="button" class="dh-eye" aria-label="Tampilkan password" aria-pressed="false" title="Tampilkan password">${EYE}</button></span></label>` : ''}
      ${mode === 'up' ? '<fieldset class="dh-nt"><legend>Kirim notifikasi DealHub ke</legend><label><input type="checkbox" id="dh-ne" checked> Email</label><label><input type="checkbox" id="dh-nw" checked> WhatsApp</label></fieldset>' : ''}
      <button class="dh-go" type="submit">${{ in: 'Masuk', up: 'Buat akun', reset: 'Kirim link reset', newpw: 'Simpan password', resend: 'Kirim ulang link' }[mode]}</button>
      ${mode === 'in' ? '<button type="button" class="dh-link" data-m="reset">Lupa password?</button> <button type="button" class="dh-link" data-m="resend" style="margin-left:14px">Kirim ulang link konfirmasi</button>' : mode === 'reset' || mode === 'resend' ? '<button type="button" class="dh-link" data-m="in">Kembali ke halaman masuk</button>' : ''}
      ${mode === 'up' ? '<p style="margin:10px 0 0;font-size:13px">Akun baru otomatis terdaftar sebagai <b>Account Manager</b>. Admin DealHub bisa mengubah role Anda, misalnya menjadi Presales atau Approver.</p>' : ''}
      <div class="dh-msg" id="dh-msg" role="status"></div>
    </form>`;
    const f = box.querySelector('form');
    f.querySelectorAll('[data-m]').forEach(b => (b.onclick = () => { mode = b.dataset.m; render(); }));
    f.onsubmit = submit;
    const eye = f.querySelector('.dh-eye');
    if (eye) eye.onclick = () => {
      const i = f.querySelector('#dh-pw'), show = i.type === 'password';
      i.type = show ? 'text' : 'password';
      eye.innerHTML = show ? EYE_OFF : EYE;
      eye.setAttribute('aria-pressed', String(show));
      const t = show ? 'Sembunyikan password' : 'Tampilkan password';
      eye.setAttribute('aria-label', t); eye.title = t;
      i.focus();
    };
    (f.querySelector('input') || f.querySelector('button')).focus();
  }
  const human = m => /rate limit/i.test(m) ? 'Batas pengiriman email tercapai. Coba lagi sekitar 1 jam lagi, atau hubungi admin DealHub.'
    : /only request this after/i.test(m) ? 'Tunggu sekitar 1 menit sebelum mencoba lagi.'
    : /password should be|weak password/i.test(m) ? 'Password terlalu lemah. Pakai minimal 8 karakter dengan kombinasi huruf dan angka.'
    : /invalid.*email|unable to validate email/i.test(m) ? 'Format email tidak valid.'
    : m;
  const msg = (t, ok) => { const m = box.querySelector('#dh-msg'); m.textContent = ok ? t : human(t); m.className = 'dh-msg ' + (ok ? 'ok' : 'err'); };
  async function submit(e) {
    e.preventDefault();
    const v = id => (box.querySelector('#' + id)?.value || '').trim();
    const btn = box.querySelector('.dh-go'); btn.disabled = true;
    const pwi = box.querySelector('#dh-pw'); if (pwi && pwi.type === 'text') box.querySelector('.dh-eye')?.click();
    try {
      if (mode === 'in') {
        const { error } = await sb.auth.signInWithPassword({ email: v('dh-email'), password: box.querySelector('#dh-pw').value });
        if (error) msg(/invalid login/i.test(error.message) ? 'Email atau password salah.' : /not confirmed/i.test(error.message) ? 'Email belum dikonfirmasi. Klik link di email pendaftaran Anda dulu.' : error.message);
        else msg('Berhasil masuk, memuat DealHub…', true);
      } else if (mode === 'up') {
        if (!v('dh-name')) { msg('Isi nama lengkap.'); return; }
        let phone = v('dh-phone').replace(/[^\d+]/g, '');
        if (phone.startsWith('0')) phone = '+62' + phone.slice(1); else if (phone.startsWith('62')) phone = '+' + phone;
        const nw = box.querySelector('#dh-nw').checked, ne = box.querySelector('#dh-ne').checked;
        if (phone && !/^\+\d{9,15}$/.test(phone)) { msg('Nomor WhatsApp tidak valid. Contoh: 0812 3456 7890.'); return; }
        if (nw && !phone) { msg('Isi nomor WhatsApp, atau hapus centang notifikasi WhatsApp.'); return; }
        const pw = box.querySelector('#dh-pw').value;
        if (pw.length < 8) { msg('Password minimal 8 karakter.'); return; }
        const { data, error } = await sb.auth.signUp({ email: v('dh-email'), password: pw, options: { data: { name: v('dh-name'), phone: phone || null, notify_email: ne, notify_wa: nw && !!phone }, emailRedirectTo: location.origin } });
        if (error) msg(/already registered|already been registered/i.test(error.message) ? 'Email ini sudah terdaftar. Silakan masuk, atau pakai Lupa password.' : error.message);
        else if (!data.session && data.user && !(data.user.identities || []).length) msg('Email ini sudah terdaftar. Silakan masuk, atau pakai Lupa password.');
        else if (!data.session) { thanksEmail = v('dh-email'); mode = 'thanks'; render(); }
        else { mode = 'welcome'; render(); }
      } else if (mode === 'resend') {
        const { error } = await sb.auth.resend({ type: 'signup', email: v('dh-email'), options: { emailRedirectTo: location.origin } });
        if (error) msg(error.message); else msg('Link konfirmasi baru sudah dikirim. Cek email Anda, juga folder spam.', true);
      } else if (mode === 'reset') {
        const { error } = await sb.auth.resetPasswordForEmail(v('dh-email'), { redirectTo: location.origin });
        if (error) msg(error.message); else msg('Link reset password sudah dikirim ke email Anda.', true);
      } else if (mode === 'newpw') {
        const pw = box.querySelector('#dh-pw').value;
        if (pw.length < 8) { msg('Password minimal 8 karakter.'); return; }
        const { error } = await sb.auth.updateUser({ password: pw });
        if (error) msg(error.message); else { msg('Password tersimpan, memuat DealHub…', true); history.replaceState(null, '', location.pathname); setTimeout(() => { mode = 'in'; hideAuth(); }, 600); }
      }
    } finally { btn.disabled = false; }
  }
  function showAuth(m) {
    mode = m || 'in';
    if (!box) {
      const st = document.createElement('style'); st.textContent = css; document.head.append(st);
      box = document.createElement('div'); box.className = 'dh-auth'; document.body.append(box);
    }
    box.hidden = false; unwait();
    [...document.body.children].forEach(el => { if (el !== box && el.tagName !== 'SCRIPT') el.inert = true; });
    render();
  }
  function hideAuth() {
    unwait();
    if (box) box.hidden = true;
    [...document.body.children].forEach(el => { el.inert = false; });
  }
  function addLogout() {
    const add = () => {
      const brand = document.querySelector('.brand');
      if (!brand || brand.querySelector('.dh-out')) return;
      const b = document.createElement('button'); b.className = 'dh-out'; b.type = 'button'; b.textContent = 'Keluar';
      b.onclick = () => sb.auth.signOut();
      const who = brand.querySelector('#who'); if (who) who.after(b); else brand.append(b);
    };
    add(); new MutationObserver(add).observe(document.body, { childList: true, subtree: true });
  }

  async function boot() {
    const st = document.createElement('style'); st.textContent = css; document.head.append(st);
    // Supabase holds its auth lock while this callback runs: any Supabase call made from here
    // (directly or by the app we wake up) would wait forever. So work is deferred with setTimeout.
    const recovering = /type=recovery/.test(LANDING);
    const confirmedSignup = /type=(signup|email)/.test(LANDING);
    const start = s => {
      if (session) return;
      session = s; addLogout(); resolveReady();
    };
    sb.auth.onAuthStateChange((ev, s) => {
      setTimeout(() => {
        if (ev === 'PASSWORD_RECOVERY') { if (s) start(s); showAuth('newpw'); return; }
        if (ev === 'SIGNED_OUT') { location.reload(); return; }
        if (s) { if (mode !== 'newpw' && mode !== 'welcome' && mode !== 'thanks') hideAuth(); start(s); }
      }, 0);
    });
    setTimeout(() => { if (!session && (!box || box.hidden)) showAuth('in'); }, 8000);
    const { data } = await sb.auth.getSession();
    if (recovering) showAuth('newpw');
    else if (confirmedSignup && data.session) { showAuth('welcome'); history.replaceState(null, '', location.pathname); }
    if (data.session) { if (!recovering && !confirmedSignup) hideAuth(); start(data.session); }
    else if (!recovering) {
      showAuth('in');
      if (LINK_ERR) {
        history.replaceState(null, '', location.pathname);
        msg(/expired|otp/i.test(LINK_ERR)
          ? 'Link di email sudah pernah dipakai atau kedaluwarsa. Kalau Anda sudah pernah mengklik link konfirmasi, akun Anda sudah aktif: silakan masuk. Kalau belum, klik Kirim ulang link konfirmasi.'
          : 'Link di email tidak valid. Silakan masuk, atau klik Kirim ulang link konfirmasi.');
      }
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
