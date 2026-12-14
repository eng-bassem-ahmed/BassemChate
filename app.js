/* ============================================================
   BASSEM — منطق التطبيق
   تسجيل دخول باسم مستخدم (بدون إيميل) + رسايل لحظية + ستوريهات
   كل النصوص بتترسم بـ textContent (حماية من XSS)
   ============================================================ */
(() => {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  /* ---------------- الإعدادات ---------------- */
  const cfg = window.BASSEM_CONFIG || {};
  const cfgKey = typeof cfg.SUPABASE_ANON_KEY === 'string' ? cfg.SUPABASE_ANON_KEY.trim() : '';
  const CONFIGURED =
    typeof cfg.SUPABASE_URL === 'string' &&
    /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(cfg.SUPABASE_URL.trim()) &&
    !/PUT_YOUR/i.test(cfgKey) &&
    (cfgKey.startsWith('sb_publishable_') || cfgKey.length > 60);

  /* ---------------- الثيمات ---------------- */
  const THEMES = [
    { id: 'violet', name: 'بنفسجي', c1: '#7c5cff', c2: '#5b3ee8' },
    { id: 'gold', name: 'ذهبي', c1: '#d9a64b', c2: '#9a6a1a' },
    { id: 'ocean', name: 'محيط', c1: '#38bdf8', c2: '#0369a1' },
    { id: 'emerald', name: 'زمرد', c1: '#34d399', c2: '#047857' },
    { id: 'rose', name: 'وردي', c1: '#fb7185', c2: '#be123c' }
  ];

  const state = {
    sb: null,
    demo: false,
    user: null,
    profile: null,
    profiles: new Map(),
    convs: [],
    activeId: null,
    messages: [],
    hasMore: false,
    channel: null,
    presence: new Map(),
    typingTimer: null,
    typingSentAt: 0,
    authMode: 'login',
    booted: false,
    sending: false,
    query: '',
    peopleQuery: '',
    lastSentAt: 0,
    /* ستوريهات */
    stories: [],
    storyViews: new Set(),
    storyGroups: [],
    pendingStory: null,
    viewer: { g: 0, s: 0, raf: null, video: null, timer: null },
    /* ستريك */
    streaks: new Map(),
    streakTimer: null,
    /* بروفايل + حضور */
    pendingAvatar: null,
    avatarPreview: null,
    heartbeatTimer: null,
    seenTimer: null,
    lastOnline: new Set(),
    /* طلبات المحادثة */
    requests: [],
    requestBusyIds: new Set(),
    requestsMissing: false,
    /* مواقيت الصلاة + التذكيرات */
    prayer: {
      enabled: true, salawat: true, sound: true, cityId: 'cairo', method: '5',
      cityName: '', times: null, day: '', next: null,
      tomorrow: null, tomorrowDay: '', loading: false, error: '',
      timer: null, countTimer: null, salawatTimer: null, salawatHide: null,
      fired: '', geo: null, voice: 'chime', audio: null
    },
    /* مكالمات */
    call: {
      active: false, incoming: null, role: null, id: null, kind: 'audio',
      peerId: null, peerName: '', state: 'idle', demo: false,
      channel: null, pc: null, local: null, remote: null, pendingIce: [],
      startedAt: 0, timer: null, ringTimer: null, retry: null, ringing: false,
      ctx: null, ringTimerBeep: null, mediaStarting: false
    }
  };

  /* ---------------- أدوات ---------------- */
  const AV_GRADIENTS = [
    ['#7c5cff', '#4c1d95'], ['#22d3ee', '#0e7490'], ['#f472b6', '#9d174d'],
    ['#34d399', '#065f46'], ['#fbbf24', '#b45309'], ['#60a5fa', '#1e3a8a'],
    ['#fb7185', '#881337'], ['#a78bfa', '#5b21b6']
  ];

  function hashStr(s) {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return Math.abs(h);
  }

  function initials(name) {
    const parts = String(name || '؟').trim().split(/\s+/).slice(0, 2);
    return parts.map(p => p[0]).join('').toUpperCase();
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }

  function avatarEl(name, size = 40, online = false, avatarUrl = null) {
    const wrap = el('div', 'avatar');
    wrap.style.width = size + 'px';
    wrap.style.height = size + 'px';
    const makePh = () => {
      const [c1, c2] = AV_GRADIENTS[hashStr(name || '?') % AV_GRADIENTS.length];
      const ph = el('div', 'ph', initials(name));
      ph.style.background = `linear-gradient(135deg,${c1},${c2})`;
      ph.style.fontSize = Math.max(11, Math.round(size * 0.36)) + 'px';
      return ph;
    };
    if (avatarUrl) {
      const img = document.createElement('img');
      img.className = 'avatar-img';
      img.src = avatarUrl;
      img.alt = name || '';
      img.loading = 'lazy';
      img.addEventListener('error', () => { img.replaceWith(makePh()); }, { once: true });
      wrap.appendChild(img);
    } else {
      wrap.appendChild(makePh());
    }
    if (online) wrap.appendChild(el('span', 'status'));
    return wrap;
  }

  const timeFmt = new Intl.DateTimeFormat('ar-EG', { hour: '2-digit', minute: '2-digit' });
  const dateFmt = new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'long' });
  const fullFmt = new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' });

  const timeText = iso => timeFmt.format(new Date(iso));
  const dayKey = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

  function dayLabel(iso) {
    const d = new Date(iso);
    const now = new Date();
    const diff = Math.round((dayKey(now) - dayKey(d)) / 86400000);
    if (diff === 0) return 'اليوم';
    if (diff === 1) return 'أمس';
    return (d.getFullYear() === now.getFullYear() ? dateFmt : fullFmt).format(d);
  }

  function ago(iso) {
    const s = Math.max(1, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (s < 60) return 'دلوقتي';
    const m = Math.floor(s / 60);
    if (m < 60) return `من ${m} دقيقة`;
    const h = Math.floor(m / 60);
    if (h < 24) return `من ${h} ساعة`;
    return `من ${Math.floor(h / 24)} يوم`;
  }

  function shortPreview(msg) {
    if (!msg) return '';
    if (msg.attachment_url && !msg.body) return '📷 صورة';
    const t = String(msg.body || '').replace(/\s+/g, ' ').trim();
    return t.length > 60 ? t.slice(0, 60) + '…' : t;
  }

  function toast(message, type = '') {
    const box = $('#toasts');
    if (!box) return;
    const t = el('div', 'toast' + (type ? ' ' + type : ''), message);
    box.appendChild(t);
    setTimeout(() => {
      t.style.opacity = '0';
      t.style.transition = 'opacity .2s';
      setTimeout(() => t.remove(), 220);
    }, 3200);
  }

  function show(view) {
    $('#setupView').hidden = view !== 'setup';
    $('#authView').hidden = view !== 'auth';
    $('#appView').hidden = view !== 'app';
    document.body.classList.toggle('app-mode', view === 'app');
  }

  function safe(fn, fallback) {
    try { return fn(); } catch (e) { console.warn(e); return fallback; }
  }

  /* ---------------- الألوان ---------------- */
  function applyTheme(id, save = true) {
    const t = THEMES.find(x => x.id === id) || THEMES[0];
    document.documentElement.dataset.theme = t.id;
    if (save) safe(() => localStorage.setItem('bassem:theme', t.id));
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', '#06070d');
    renderSwatches();
  }

  function renderSwatches() {
    const box = $('#themeSwatches');
    if (!box) return;
    box.innerHTML = '';
    const current = document.documentElement.dataset.theme || 'violet';
    THEMES.forEach(t => {
      const b = el('button', 'swatch' + (t.id === current ? ' active' : ''));
      b.type = 'button';
      b.title = t.name;
      b.setAttribute('aria-label', 'لون ' + t.name);
      b.style.background = `linear-gradient(135deg,${t.c1},${t.c2})`;
      b.addEventListener('click', () => {
        applyTheme(t.id);
        $('#themePop').hidden = true;
        toast('اتغيّرت الألوان: ' + t.name, 'ok');
      });
      box.appendChild(b);
    });
  }

  /* ---------------- تهيئة ---------------- */
  document.addEventListener('DOMContentLoaded', init);

  async function init() {
    let saved = 'violet';
    safe(() => { saved = localStorage.getItem('bassem:theme') || 'violet'; });
    applyTheme(saved, false);

    bindShell();
    registerServiceWorker();

    if (new URLSearchParams(location.search).has('demo')) {
      startDemo();
      return;
    }
    if (!CONFIGURED) { show('setup'); return; }
    if (!window.supabase || !window.supabase.createClient) {
      show('setup');
      toast('محتاج إنترنت عشان تحمّل مكتبة Supabase', 'error');
      return;
    }

    state.sb = window.supabase.createClient(
      cfg.SUPABASE_URL.trim(),
      cfg.SUPABASE_ANON_KEY.trim(),
      { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } }
    );

    bindAuth();
    show('auth');

    const { data } = await state.sb.auth.getSession();
    if (data && data.session) boot(data.session.user);

    state.sb.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') { teardown(); show('auth'); return; }
      if (session && !state.booted) boot(session.user);
    });
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol !== 'https:' && location.hostname !== 'localhost') return;
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  /* ---------------- المصادقة (اسم مستخدم بدون إيميل) ---------------- */
  function normalizeUsername(u) {
    return String(u || '').trim().replace(/\s+/g, '').toLowerCase();
  }

  async function usernameToEmail(username) {
    const norm = normalizeUsername(username);
    const bytes = new TextEncoder().encode('bassem.v1:' + norm);
    let hex = '';
    try {
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      hex = Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
    } catch (_) {
      let h1 = 0x811c9dc5;
      let h2 = 0x01000193;
      for (let i = 0; i < bytes.length; i++) {
        h1 = Math.imul(h1 ^ bytes[i], 16777619) >>> 0;
        h2 = Math.imul(h2 + bytes[i], 2246822519) >>> 0;
      }
      hex = (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).repeat(3);
    }
    return 'u' + hex.slice(0, 40) + '@bassem.app';
  }

  function bindAuth() {
    $$('.tab[data-mode]').forEach(btn => {
      btn.addEventListener('click', () => setAuthMode(btn.dataset.mode));
    });
    $('#authForm').addEventListener('submit', onAuthSubmit);
  }

  function setAuthMode(mode) {
    state.authMode = mode;
    $$('.tab[data-mode]').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
    $('#nameField').hidden = mode !== 'signup';
    $('#authName').required = mode === 'signup';
    $('#authNote').hidden = mode !== 'signup';
    $('#authPassword').autocomplete = mode === 'signup' ? 'new-password' : 'current-password';
    $('#authSubmit').textContent = mode === 'signup' ? 'إنشاء الحساب' : 'دخول';
    authMsg('');
  }

  function authMsg(text, type = '') {
    const p = $('#authMsg');
    p.textContent = text || '';
    p.className = 'auth-msg' + (type ? ' ' + type : '');
  }

  function arError(message) {
    const m = String(message || '');
    if (/invalid login credentials/i.test(m)) return 'اسم المستخدم أو كلمة السر غلط';
    if (/email not confirmed/i.test(m)) return 'لازم تقفل خيار Confirm email في Supabase (Authentication → Providers → Email)';
    if (/user already registered|already been registered/i.test(m)) return 'اسم المستخدم ده محجوز — جرّب اسم تاني';
    if (/password should be at least/i.test(m)) return 'كلمة السر قصيرة، 8 حروف على الأقل';
    if (/rate limit|too many requests/i.test(m)) return 'محاولات كتير… استنى شوية وجرب تاني';
    if (/weak password/i.test(m)) return 'كلمة السر ضعيفة — استخدم حروف وأرقام';
    if (/signups not allowed|signup is disabled/i.test(m)) return 'التسجيل مقفول في إعدادات Supabase — فعّل Email provider';
    return m || 'حصل خطأ غير متوقع';
  }

  async function onAuthSubmit(e) {
    e.preventDefault();
    if (!state.sb) return;

    const name = $('#authName').value.trim();
    const username = normalizeUsername($('#authUser').value);
    const password = $('#authPassword').value;
    const btn = $('#authSubmit');

    if (!/^[\p{L}\p{N}_.]{3,20}$/u.test(username)) {
      return authMsg('اسم المستخدم لازم 3–20 حرف (حروف/أرقام/_) وبدون مسافات', 'error');
    }
    if (state.authMode === 'signup') {
      if (name.length < 2) return authMsg('اكتب اسمك (حرفين على الأقل)', 'error');
      if (password.length < 8) return authMsg('كلمة السر لازم 8 حروف على الأقل', 'error');
    } else if (!password) {
      return authMsg('اكتب كلمة السر', 'error');
    }

    btn.disabled = true;
    const oldText = btn.textContent;
    btn.textContent = 'لحظة…';
    authMsg('');

    try {
      const email = await usernameToEmail(username);

      if (state.authMode === 'signup') {
        const { data, error } = await state.sb.auth.signUp({
          email,
          password,
          options: { data: { display_name: name, username } }
        });
        if (error) throw error;

        if (!data.session) {
          authMsg('الحساب اتعمل ✅ بس محتاج تقفل Confirm email في Supabase عشان تدخل على طول.', 'ok');
          setAuthMode('login');
          $('#authUser').value = username;
        }
      } else {
        const { error } = await state.sb.auth.signInWithPassword({ email, password });
        if (error) throw error;
      }
    } catch (err) {
      authMsg(arError(err.message), 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = oldText;
    }
  }

  /* ---------------- تشغيل التطبيق ---------------- */
  async function boot(user) {
    state.user = user;
    state.booted = true;
    show('app');
    $('#appView').classList.add('ready');

    const meta = user.user_metadata || {};
    const username = normalizeUsername(meta.username || '');
    const fallbackName = meta.display_name || (user.email ? user.email.split('@')[0] : 'مستخدم');

    let profile = null;
    try {
      const res = await state.sb.from('profiles').select('*').eq('id', user.id).maybeSingle();
      profile = res.data;
      if (res.error && res.error.code === '42P01') {
        toast('نفّذ ملف supabase.sql في Supabase الأول', 'error');
      }
    } catch (_) { /* ignore */ }

    if (!profile) {
      let ins = await state.sb
        .from('profiles')
        .upsert({ id: user.id, display_name: fallbackName, username: username || null })
        .select()
        .maybeSingle();
      if (ins.error) {
        ins = await state.sb
          .from('profiles')
          .upsert({ id: user.id, display_name: fallbackName })
          .select()
          .maybeSingle();
      }
      profile = ins.data || { id: user.id, display_name: fallbackName, username };
    }

    state.profile = profile;
    renderMe();
    await refreshAll();
    await loadStories();
    subscribe();
    loadRequests();
    loadStreaks();
    updateNotifyBtn();
    startHeartbeat();

    const deep = (location.hash || '').match(/^#c=([0-9a-f-]{30,})$/i);
    if (deep && state.convs.some(c => c.id === deep[1])) openConv(deep[1]);
  }

  function teardown() {
    closeCall('');
    stopHeartbeat();
    stopAdhan();
    closeProfileModal();
    state.booted = false;
    state.user = null;
    state.profile = null;
    state.convs = [];
    state.messages = [];
    state.activeId = null;
    state.stories = [];
    state.storyGroups = [];
    state.storyViews.clear();
    state.profiles.clear();
    state.presence.clear();
    state.requests = [];
    state.requestBusyIds.clear();
    state.requestsMissing = false;
    if (state.channel) {
      safe(() => state.channel.untrack());
      safe(() => state.sb.removeChannel(state.channel));
      state.channel = null;
    }
    document.title = 'BASSEM — دردشة آمنة';
  }

  async function refreshAll() {
    if (state.demo) return renderConvs();
    const me = state.user.id;

    const mem = await state.sb
      .from('conversation_members')
      .select('conversation_id,last_read_at')
      .eq('user_id', me);
    if (mem.error) { toast('تعذر تحميل المحادثات', 'error'); return; }

    const ids = (mem.data || []).map(m => m.conversation_id);
    if (!ids.length) { state.convs = []; renderConvs(); return; }

    const [cRes, mRes, pRes] = await Promise.all([
      state.sb.from('conversations').select('*').in('id', ids),
      state.sb.from('conversation_members').select('conversation_id,user_id').in('conversation_id', ids),
      loadProfiles()
    ]);

    state.profiles = new Map((pRes.data || []).map(p => [p.id, p]));

    const members = new Map();
    (mRes.data || []).forEach(m => {
      if (!members.has(m.conversation_id)) members.set(m.conversation_id, []);
      members.get(m.conversation_id).push(m.user_id);
    });

    const lastRead = new Map((mem.data || []).map(m => [m.conversation_id, m.last_read_at]));

    const recent = await state.sb
      .from('messages')
      .select('id,conversation_id,sender_id,body,created_at,attachment_url')
      .in('conversation_id', ids)
      .order('created_at', { ascending: false })
      .limit(400);

    const preview = new Map();
    const unread = new Map();
    (recent.data || []).forEach(msg => {
      if (!preview.has(msg.conversation_id)) preview.set(msg.conversation_id, msg);
      const lr = lastRead.get(msg.conversation_id);
      if (msg.sender_id !== me && (!lr || new Date(msg.created_at) > new Date(lr))) {
        unread.set(msg.conversation_id, (unread.get(msg.conversation_id) || 0) + 1);
      }
    });

    state.convs = (cRes.data || []).map(c => {
      const pm = preview.get(c.id);
      return {
        id: c.id,
        is_group: !!c.is_group,
        title: c.title,
        created_at: c.created_at,
        members: members.get(c.id) || [],
        lastReadAt: lastRead.get(c.id) || null,
        preview: pm ? shortPreview(pm) : 'ابدا المحادثة…',
        lastAt: pm ? pm.created_at : c.created_at,
        unread: unread.get(c.id) || 0
      };
    }).sort((a, b) => new Date(b.lastAt) - new Date(a.lastAt));

    renderConvs();
    updateTitleCount();
  }

  /* ---------------- رندر ---------------- */
  function profileOf(id) {
    return state.profiles.get(id) || { id, display_name: 'مستخدم', username: '', avatar_url: null };
  }

  async function loadProfiles() {
    if (state.demo || !state.sb) {
      return { data: Array.from(state.profiles.values()), error: null };
    }
    let res = await state.sb.from('profiles')
      .select('id,display_name,username,avatar_url,location,last_seen_at,show_last_seen');
    if (res.error) {
      res = await state.sb.from('profiles').select('id,display_name,username,avatar_url');
    }
    return res;
  }

  async function refreshProfiles() {
    if (state.demo || !state.sb || !state.user) return;
    const res = await loadProfiles();
    if (res.error || !res.data) return;
    state.profiles = new Map(res.data.map(p => [p.id, p]));
    const self = state.profiles.get(state.user.id);
    if (self && state.profile) state.profile = Object.assign({}, state.profile, self);
    renderConvs();
    renderChatHeader();
    renderStories();
    if (!$('#newChatModal').hidden) renderPeople();
  }

  function locationText(p) {
    const loc = p && p.location ? String(p.location).trim() : '';
    return loc;
  }

  function lastSeenLabel(iso) {
    if (!iso) return '';
    const s = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (s < 60) return 'آخر ظهور دلوقتي';
    const m = Math.floor(s / 60);
    if (m < 60) return `آخر ظهور من ${m} دقيقة`;
    const h = Math.floor(m / 60);
    if (h < 24) return `آخر ظهور من ${h} ساعة`;
    const d = Math.floor(h / 24);
    if (d < 7) return `آخر ظهور من ${d} يوم`;
    return 'آخر ظهور ' + dateFmt.format(new Date(iso));
  }

  function presenceLine(p, online) {
    if (online) return 'متصل الآن';
    if (p && p.show_last_seen !== false && p.last_seen_at) return lastSeenLabel(p.last_seen_at);
    return 'غير متصل';
  }

  function touchLastSeen() {
    if (state.demo || !state.sb || !state.user || !state.profile) return;
    if (state.profile.show_last_seen === false) return;
    const now = new Date().toISOString();
    state.profile.last_seen_at = now;
    safe(() => state.sb.from('profiles').update({ last_seen_at: now }).eq('id', state.user.id));
  }

  function startHeartbeat() {
    stopHeartbeat();
    touchLastSeen();
    state.heartbeatTimer = setInterval(touchLastSeen, 30000);
    state.seenTimer = setInterval(() => {
      if (state.activeId) renderChatHeader();
      if (!$('#newChatModal').hidden) renderPeople();
    }, 60000);
  }

  function stopHeartbeat() {
    clearInterval(state.heartbeatTimer);
    state.heartbeatTimer = null;
    clearInterval(state.seenTimer);
    state.seenTimer = null;
  }

  const otherMember = c => c.members.find(x => x !== (state.user && state.user.id));

  function convTitle(c) {
    if (c.is_group) return c.title || 'مجموعة';
    const other = otherMember(c);
    return other ? profileOf(other).display_name : 'محادثة';
  }

  const isOnline = id => state.presence.has(id);

  function convOnline(c) {
    if (c.is_group) return c.members.some(x => x !== state.user.id && isOnline(x));
    const other = otherMember(c);
    return other ? isOnline(other) : false;
  }

  function convAvatarEl(c, size) {
    if (c.is_group) return avatarEl(c.title || 'مجموعة', size, convOnline(c), null);
    const other = otherMember(c);
    const p = other ? profileOf(other) : null;
    return avatarEl(p ? p.display_name : convTitle(c), size, convOnline(c), p ? p.avatar_url : null);
  }

  function renderMe() {
    const box = $('#meBox');
    box.innerHTML = '';
    if (!state.profile) return;
    box.title = 'تعديل الملف الشخصي';
    box.appendChild(avatarEl(state.profile.display_name, 42, true, state.profile.avatar_url));
    const info = el('div');
    info.style.flex = '1';
    info.style.minWidth = '0';
    info.appendChild(el('div', 'name', state.profile.display_name));
    const sub = el('div', 'sub');
    sub.appendChild(el('span', 'dot'));
    const un = state.profile.username ? '@' + state.profile.username : 'متصل الآن';
    sub.appendChild(el('span', '', un));
    info.appendChild(sub);
    box.appendChild(info);
    box.appendChild(el('span', 'edit-hint', 'تعديل ✏️'));
  }

  function renderConvs() {
    const list = $('#convList');
    list.innerHTML = '';
    const q = state.query.trim();

    const reqs = incomingRequests();
    renderRequestBadge(reqs.length);
    if (reqs.length) list.appendChild(renderRequestBox(reqs));

    const items = state.convs.filter(c => {
      if (!q) return true;
      const names = c.members.map(id => {
        const p = profileOf(id);
        return p.display_name + ' ' + (p.username || '');
      }).join(' ');
      return (convTitle(c) + ' ' + c.preview + ' ' + names).includes(q);
    });

    if (!items.length) {
      const empty = el('div', 'people-empty');
      empty.textContent = q ? 'مفيش نتائج للبحث' : 'مفيش محادثات — اضغط + وابعت لحد';
      empty.style.padding = '30px 10px';
      list.appendChild(empty);
      return;
    }

    items.forEach(c => {
      const btn = el('button', 'conv' + (c.id === state.activeId ? ' active' : ''));
      btn.type = 'button';
      btn.appendChild(convAvatarEl(c, 44));

      const body = el('div', 'conv-body');
      const top = el('div', 'conv-top');
      const nameRow = el('div', 'conv-name-row');
      nameRow.appendChild(el('div', 'conv-name', convTitle(c)));
      const st = c.is_group ? null : streakOf(c.id);
      if (st && st.days >= 2) {
        const badge = el('span', 'streak-badge');
        applyStreakBadge(badge, st);
        nameRow.appendChild(badge);
      }
      top.appendChild(nameRow);
      top.appendChild(el('div', 'conv-time', c.lastAt ? timeText(c.lastAt) : ''));
      body.appendChild(top);

      const bottom = el('div', 'conv-top');
      bottom.appendChild(el('div', 'conv-preview', c.preview || ''));
      if (c.unread > 0) bottom.appendChild(el('span', 'badge', String(c.unread)));
      body.appendChild(bottom);

      btn.appendChild(body);
      btn.addEventListener('click', () => openConv(c.id));
      list.appendChild(btn);
    });
  }

  function updateTitleCount() {
    const n = state.convs.reduce((a, c) => a + (c.unread > 0 ? 1 : 0), 0) + incomingRequests().length;
    document.title = n ? `(${n}) BASSEM` : 'BASSEM — دردشة آمنة';
  }

  /* ---------------- الستريك (أيام متتالية) ---------------- */
  function todayStr() {
    const d = new Date();
    return d.getFullYear() + '-' +
      String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }

  function streakOf(convId) {
    return state.streaks.get(convId) || null;
  }

  function applyStreakBadge(node, st) {
    if (!node) return;
    if (!st) { node.hidden = true; return; }
    const risk = String(st.lastDay) < todayStr();
    node.hidden = false;
    node.textContent = '';
    node.appendChild(el('span', '', '🔥'));
    node.appendChild(el('span', 'n', String(st.days)));
    node.className = 'streak-badge' + (st.days >= 7 ? ' hot' : '') + (risk ? ' risk' : '');
    node.title = `${st.days} يوم ستريك متواصل` + (risk ? ' — ابعت رسالة النهاردة عشان متضيعش' : '');
  }

  async function loadStreaks() {
    if (!state.user || state.demo) {
      renderConvs();
      renderChatHeader();
      return;
    }
    const { data, error } = await state.sb.rpc('my_streaks');
    if (error) return;
    const map = new Map();
    (data || []).forEach(r => map.set(r.conversation_id, { days: r.days, lastDay: r.last_day }));
    state.streaks = map;
    renderConvs();
    renderChatHeader();
  }

  function scheduleStreaks() {
    clearTimeout(state.streakTimer);
    state.streakTimer = setTimeout(loadStreaks, 2500);
  }

  /* ---------------- إشعارات المتصفح ---------------- */
  function notifyAllowed() {
    return ('Notification' in window) && Notification.permission === 'granted' && notifyEnabled();
  }

  function notifyEnabled() {
    return safe(() => localStorage.getItem('bassem:notify') !== '0', true);
  }

  function setNotifyEnabled(on) {
    safe(() => localStorage.setItem('bassem:notify', on ? '1' : '0'));
  }

  function updateNotifyBtn() {
    const btn = $('#notifyBtn');
    if (!btn) return;
    const supported = ('Notification' in window);
    const on = supported && Notification.permission === 'granted' && notifyEnabled();
    btn.classList.toggle('off', !on);
    btn.classList.toggle('on', on);
    btn.title = !supported
      ? 'المتصفح مش بيدعم الإشعارات'
      : on ? 'الإشعارات شغّالة — اضغط لإيقافها'
           : 'تشغيل إشعارات الرسايل';
    btn.setAttribute('aria-label', btn.title);
  }

  async function toggleNotify() {
    if (!('Notification' in window)) {
      return toast('المتصفح ده مش بيدعم الإشعارات', 'error');
    }
    if (Notification.permission === 'denied') {
      return toast('الإشعارات مرفوضة — فعّلها من إعدادات المتصفح', 'error');
    }
    if (Notification.permission === 'default') {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        updateNotifyBtn();
        return toast('الإشعارات مقفولة', 'error');
      }
      setNotifyEnabled(true);
      toast('تم تشغيل الإشعارات ✅', 'ok');
    } else {
      setNotifyEnabled(!notifyEnabled());
      toast(notifyEnabled() ? 'الإشعارات شغّالة ✅' : 'الإشعارات اتقفلت', 'ok');
    }
    updateNotifyBtn();
  }

  async function pushSystemNotification(title, opts) {
    try {
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg && reg.showNotification) {
          await reg.showNotification(title, opts);
          return;
        }
      }
    } catch (_) { /* fallback */ }
    try {
      const n = new Notification(title, opts);
      n.onclick = () => { safe(() => window.focus()); n.close(); };
    } catch (_) { /* ignore */ }
  }

  function maybeNotify(title, body, convId) {
    if (!notifyAllowed()) return;
    const visible = document.visibilityState === 'visible' && document.hasFocus();
    if (visible) {
      if (convId && convId !== state.activeId) {
        toast(title + ' — ' + body);
      }
      return;
    }
    pushSystemNotification(title, {
      body,
      icon: 'icon-192.png',
      badge: 'icon-192.png',
      tag: convId || 'bassem-call',
      renotify: true,
      data: { convId: convId || null, url: convId ? './#c=' + convId : './' }
    });
  }

  function renderChatHeader() {
    const c = state.convs.find(x => x.id === state.activeId);
    const titleEl = $('#chatTitle');
    const subEl = $('#chatSub');
    const avBox = $('#chatAvatar');
    avBox.innerHTML = '';

    if (!c) {
      titleEl.textContent = 'اختر محادثة';
      subEl.textContent = '';
      $('#callActions').hidden = true;
      applyStreakBadge($('#chatStreak'), null);
      return;
    }
    titleEl.textContent = convTitle(c);
    avBox.appendChild(convAvatarEl(c, 38));
    $('#callActions').hidden = !!c.is_group;
    applyStreakBadge($('#chatStreak'), c.is_group ? null : streakOf(c.id));

    if (c.is_group) {
      subEl.textContent = c.members.length + ' أعضاء';
      subEl.className = 'chat-sub';
      return;
    }
    const other = otherMember(c);
    if (!other) {
      subEl.textContent = '';
      subEl.className = 'chat-sub';
      return;
    }
    const op = profileOf(other);
    const online = isOnline(other);
    const loc = locationText(op);
    subEl.textContent = presenceLine(op, online) + (loc ? ' • 📍 ' + loc : '');
    subEl.className = 'chat-sub' + (online ? ' online' : '');
  }

  function renderMessages(keepScroll = false) {
    const box = $('#messages');
    const prevHeight = box.scrollHeight;
    const prevTop = box.scrollTop;
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 140;

    box.innerHTML = '';
    if (!state.activeId) {
      const empty = el('div', 'empty-chat');
      empty.appendChild(el('div', 'brand brand-md', 'BASSEM'));
      empty.appendChild(el('p', '', 'ابدأ محادثة جديدة من القائمة'));
      box.appendChild(empty);
      return;
    }

    if (!state.messages.length) {
      const empty = el('div', 'empty-chat');
      empty.appendChild(el('div', 'brand brand-md', 'BASSEM'));
      empty.appendChild(el('p', '', 'مفيش رسايل هنا — اكتب أول رسالة 👋'));
      box.appendChild(empty);
      return;
    }

    let lastDay = null;
    let lastSender = null;

    state.messages.forEach(m => {
      const dk = dayKey(new Date(m.created_at));
      if (dk !== lastDay) {
        box.appendChild(el('div', 'day', dayLabel(m.created_at)));
        lastDay = dk;
        lastSender = null;
      }

      const mine = m.sender_id === (state.user && state.user.id);
      const row = el('div', 'msg' + (mine ? ' mine' : ''));
      const bubble = el('div', 'bubble');

      if (m.attachment_url) {
        const img = document.createElement('img');
        img.className = 'attach';
        img.src = m.attachment_url;
        img.alt = 'مرفق';
        img.loading = 'lazy';
        img.addEventListener('click', () => window.open(m.attachment_url, '_blank', 'noopener'));
        bubble.appendChild(img);
      }

      if (m.body) {
        const txt = el('div', 'txt');
        txt.textContent = m.body;
        bubble.appendChild(txt);
      }

      const meta = el('div', 'meta');
      meta.appendChild(el('span', '', timeText(m.created_at)));
      if (mine) {
        const del = el('button', 'del', 'حذف');
        del.type = 'button';
        del.title = 'حذف الرسالة';
        del.addEventListener('click', () => deleteMessage(m.id));
        meta.appendChild(del);
      }
      bubble.appendChild(meta);

      if (!mine) {
        const p = profileOf(m.sender_id);
        if (lastSender !== m.sender_id) row.appendChild(avatarEl(p.display_name, 28, false, p.avatar_url));
        else {
          const spacer = el('span');
          spacer.style.width = '28px';
          row.appendChild(spacer);
        }
      }

      row.appendChild(bubble);
      box.appendChild(row);
      lastSender = m.sender_id;
    });

    if (keepScroll) {
      box.scrollTop = box.scrollHeight - prevHeight + prevTop;
    } else if (nearBottom || !prevHeight) {
      scrollBottom();
    }
  }

  function scrollBottom(smooth = false) {
    const box = $('#messages');
    box.scrollTo({ top: box.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  }

  /* ---------------- فتح المحادثة ---------------- */
  async function openConv(id) {
    state.activeId = id;
    state.messages = [];
    state.hasMore = false;
    renderConvs();
    renderChatHeader();
    $('#typingBar').hidden = true;
    $('#sidebar').classList.remove('open');

    await loadMessages();
    markRead(id);
  }

  async function loadMessages() {
    if (!state.activeId) return;
    if (state.demo) {
      state.messages = DEMO.messages[state.activeId] = DEMO.messages[state.activeId] || [];
      state.hasMore = false;
      renderMessages();
      return;
    }
    const { data, error } = await state.sb
      .from('messages')
      .select('*')
      .eq('conversation_id', state.activeId)
      .order('created_at', { ascending: false })
      .limit(60);
    if (error) { toast('تعذر تحميل الرسائل', 'error'); return; }
    state.messages = (data || []).reverse();
    state.hasMore = (data || []).length === 60;
    renderMessages();
    scrollBottom();
  }

  async function loadOlder() {
    if (!state.activeId || !state.hasMore || state.demo || !state.messages.length) return;
    const first = state.messages[0];
    const { data } = await state.sb
      .from('messages')
      .select('*')
      .eq('conversation_id', state.activeId)
      .lt('created_at', first.created_at)
      .order('created_at', { ascending: false })
      .limit(50);
    if (!data || !data.length) { state.hasMore = false; return; }
    state.messages = data.reverse().concat(state.messages);
    state.hasMore = data.length === 50;
    renderMessages(true);
  }

  async function markRead(id) {
    const c = state.convs.find(x => x.id === id);
    if (c) { c.unread = 0; renderConvs(); updateTitleCount(); }
    if (state.demo || !state.sb) return;
    const now = new Date().toISOString();
    safe(() => state.sb
      .from('conversation_members')
      .update({ last_read_at: now })
      .eq('conversation_id', id)
      .eq('user_id', state.user.id));
  }

  /* ---------------- ربط الواجهة ---------------- */
  function bindShell() {
    $('#composer').addEventListener('submit', e => { e.preventDefault(); sendMessage(); });
    const input = $('#msgInput');
    input.addEventListener('input', () => {
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, 140) + 'px';
      onTyping();
    });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
    });

    $('#attachBtn').addEventListener('click', () => $('#fileInput').click());
    $('#fileInput').addEventListener('change', e => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f) uploadImage(f);
    });

    $('#searchInput').addEventListener('input', e => {
      state.query = e.target.value;
      renderConvs();
    });

    $('#backBtn').addEventListener('click', () => $('#sidebar').classList.add('open'));
    $('#newChatBtn').addEventListener('click', openPeopleModal);
    $('#modalClose').addEventListener('click', closePeopleModal);
    $('#newChatModal').addEventListener('click', e => {
      if (e.target.id === 'newChatModal') closePeopleModal();
    });
    $('#peopleSearch').addEventListener('input', e => {
      state.peopleQuery = e.target.value;
      renderPeople();
    });
    $('#signOutBtn').addEventListener('click', () => {
      if (state.demo) { location.href = location.pathname; return; }
      safe(() => state.sb.auth.signOut());
    });

    /* الملف الشخصي */
    $('#meBox').addEventListener('click', openProfileModal);
    $('#profileClose').addEventListener('click', closeProfileModal);
    $('#profileCancel').addEventListener('click', closeProfileModal);
    $('#profileModal').addEventListener('click', e => {
      if (e.target.id === 'profileModal') closeProfileModal();
    });
    $('#avatarBtn').addEventListener('click', () => $('#avatarInput').click());
    $('#avatarInput').addEventListener('change', e => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f) onAvatarPick(f);
    });
    $('#profileSave').addEventListener('click', saveProfile);
    $('#profileName').addEventListener('input', () => {
      if (!state.avatarPreview && !(state.profile && state.profile.avatar_url)) renderProfileAvatar();
    });
    document.addEventListener('visibilitychange', () => {
      if (state.user && !state.demo) touchLastSeen();
    });
    window.addEventListener('pagehide', touchLastSeen);

    $('#messages').addEventListener('scroll', e => {
      if (e.target.scrollTop < 60) loadOlder();
    });

    /* الألوان */
    $('#themeBtn').addEventListener('click', e => {
      e.stopPropagation();
      const pop = $('#themePop');
      pop.hidden = !pop.hidden;
    });

    /* التنبيهات */
    $('#notifyBtn').addEventListener('click', toggleNotify);
    updateNotifyBtn();
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', e => {
        const d = e.data || {};
        if (d.type === 'open-conv' && d.convId) {
          const go = () => {
            if (state.convs.some(c => c.id === d.convId)) openConv(d.convId);
          };
          if (state.convs.length) go();
          else refreshAll().then(go);
        } else if (d.type === 'open-people') {
          openPeopleModal();
        }
      });
    }
    document.addEventListener('click', e => {
      const pop = $('#themePop');
      if (pop && !pop.hidden && !e.target.closest('.theme-wrap')) pop.hidden = true;
    });

    /* مواقيت الصلاة والتذكيرات */
    $('#prayerBtn').addEventListener('click', openPrayerModal);
    $('#prayerClose').addEventListener('click', closePrayerModal);
    $('#prayerModal').addEventListener('click', e => {
      if (e.target.id === 'prayerModal') closePrayerModal();
    });
    $('#prayerCity').addEventListener('change', e => {
      state.prayer.cityId = e.target.value;
      lsSet(PRAYER_LS.city, state.prayer.cityId);
      state.prayer.times = null;
      refreshPrayer();
    });
    $('#prayerMethod').addEventListener('change', e => {
      state.prayer.method = e.target.value;
      lsSet(PRAYER_LS.method, state.prayer.method);
      state.prayer.times = null;
      refreshPrayer();
    });
    $('#prayerEnabled').addEventListener('change', e => {
      const p = state.prayer;
      p.enabled = e.target.checked;
      lsSet(PRAYER_LS.on, p.enabled ? '1' : '0');
      p.fired = '';
      if (p.enabled) refreshPrayer();
      else p.next = null;
      renderPrayerModal();
      updatePrayerBtn();
      toast(p.enabled ? 'تذكير الصلوات شغّال ✅' : 'تذكير الصلوات اتقفل', 'ok');
    });
    $('#salawatEnabled').addEventListener('change', e => {
      const p = state.prayer;
      p.salawat = e.target.checked;
      lsSet(PRAYER_LS.salawat, p.salawat ? '1' : '0');
      startSalawatClock();
      renderPrayerModal();
      if (p.salawat) {
        toast('تذكير الصلاة على النبي كل ١٠ دقايق ✅', 'ok');
        showSalawatCard();
      } else {
        hideSalawatCard();
      }
    });
    $('#prayerTest').addEventListener('click', () => {
      const p = state.prayer;
      const name = p.next ? p.next.name : 'المغرب';
      firePrayerReminder(name, Date.now() + 60000);
    });
    $('#prayerSound').addEventListener('change', e => {
      const p = state.prayer;
      p.sound = e.target.checked;
      lsSet(PRAYER_LS.sound, p.sound ? '1' : '0');
      if (!p.sound) stopAdhan();
      else {
        ensureAudio();
        if (p.voice === 'chime') chime();
      }
      toast(p.sound ? 'صوت التذكير شغّال 🔔' : 'صوت التذكير اتقفل', 'ok');
    });
    $('#adhanVoice').addEventListener('change', e => {
      const p = state.prayer;
      p.voice = e.target.value;
      lsSet(PRAYER_LS.voice, p.voice);
      stopAdhan();
      const v = ADHAN_VOICES.find(x => x.id === p.voice);
      toast('صوت التذكير: ' + (v ? v.name : 'نغمة هادئة'), 'ok');
    });
    $('#prPrayed').addEventListener('click', () => {
      hidePrayerReminder();
      toast('تقبل الله 🤲', 'ok');
    });
    $('#prLater').addEventListener('click', hidePrayerReminder);
    $('#prayerReminder').addEventListener('click', e => {
      if (e.target.id === 'prayerReminder') hidePrayerReminder();
    });
    $('#salawatClose').addEventListener('click', hideSalawatCard);
    $('#salawatCard').addEventListener('click', hideSalawatCard);

    initPrayer();

    /* الستوريهات */
    $('#storyFile').addEventListener('change', e => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f) prepareStory(f);
    });
    $('#storyComposeClose').addEventListener('click', closeStoryCompose);
    $('#storyCancel').addEventListener('click', closeStoryCompose);
    $('#storyCompose').addEventListener('click', e => {
      if (e.target.id === 'storyCompose') closeStoryCompose();
    });
    $('#storyPublish').addEventListener('click', publishStory);

    $('#storyClose').addEventListener('click', closeStoryViewer);
    $('#storyPrev').addEventListener('click', prevStory);
    $('#storyNext').addEventListener('click', nextStory);
    $('#storyViewer').addEventListener('click', e => {
      if (e.target.id === 'storyViewer') closeStoryViewer();
    });
    document.addEventListener('keydown', e => {
      if ($('#storyViewer').hidden) return;
      if (e.key === 'Escape') closeStoryViewer();
      if (e.key === 'ArrowLeft') nextStory();
      if (e.key === 'ArrowRight') prevStory();
    });
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      if (!$('#profileModal').hidden) { closeProfileModal(); return; }
      if (!$('#newChatModal').hidden) { closePeopleModal(); return; }
      if (!$('#prayerReminder').hidden) { hidePrayerReminder(); return; }
      if (!$('#prayerModal').hidden) { closePrayerModal(); return; }
    });

    /* المكالمات */
    $('#callAudioBtn').addEventListener('click', () => startCall('audio'));
    $('#callVideoBtn').addEventListener('click', () => startCall('video'));
    $('#callAccept').addEventListener('click', acceptCall);
    $('#callDecline').addEventListener('click', declineIncoming);
    $('#callEnd').addEventListener('click', () => endCall('انتهت المكالمة'));
    $('#callMute').addEventListener('click', toggleMute);
    $('#callCam').addEventListener('click', toggleCam);
    window.addEventListener('beforeunload', () => {
      if (state.call.active) sendCall('hangup', {});
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && state.call.incoming && !state.call.active) declineIncoming();
    });
  }

  /* ---------------- إرسال ---------------- */
  async function sendMessage() {
    const input = $('#msgInput');
    const body = input.value.trim();
    if (!body || !state.activeId) return;
    if (Date.now() - state.lastSentAt < 600) return;
    if (body.length > 4000) return toast('الرسالة طويلة جدًا', 'error');
    await deliver(body, null);
    input.value = '';
    input.style.height = 'auto';
  }

  async function deliver(body, attachmentUrl) {
    state.lastSentAt = Date.now();

    if (state.demo) {
      const arr = DEMO.messages[state.activeId] = DEMO.messages[state.activeId] || [];
      const msg = {
        id: 'm' + Date.now(),
        conversation_id: state.activeId,
        sender_id: state.user.id,
        body,
        attachment_url: attachmentUrl,
        created_at: new Date().toISOString()
      };
      arr.push(msg);
      state.messages = arr;
      renderMessages(); scrollBottom(true);
      updateConvFromMessage(msg);
      demoReply();
      return;
    }

    if (state.sending) return;
    state.sending = true;
    const payload = {
      conversation_id: state.activeId,
      sender_id: state.user.id,
      body,
      attachment_url: attachmentUrl
    };
    const { data, error } = await state.sb.from('messages').insert(payload).select().single();
    state.sending = false;
    if (error) {
      toast(error.message.includes('row-level') ? 'غير مسموح بإرسال الرسالة' : 'فشل إرسال الرسالة', 'error');
      return;
    }
    if (data && !state.messages.some(m => m.id === data.id)) {
      state.messages.push(data);
      renderMessages(); scrollBottom(true);
    }
    updateConvFromMessage(data || payload);
    scheduleStreaks();
  }

  function updateConvFromMessage(msg) {
    const c = state.convs.find(x => x.id === msg.conversation_id);
    if (!c) { refreshAll(); return; }
    c.preview = shortPreview(msg);
    c.lastAt = msg.created_at || new Date().toISOString();
    if (msg.sender_id === state.user.id) c.unread = 0;
    state.convs.sort((a, b) => new Date(b.lastAt) - new Date(a.lastAt));
    renderConvs();
  }

  async function deleteMessage(id) {
    if (!confirm('تحذف الرسالة؟')) return;
    if (state.demo) {
      state.messages = state.messages.filter(m => m.id !== id);
      DEMO.messages[state.activeId] = state.messages;
      renderMessages();
      return;
    }
    const { error } = await state.sb.from('messages').delete().eq('id', id);
    if (error) return toast('مش مسموح تحذف الرسالة دي', 'error');
    state.messages = state.messages.filter(m => m.id !== id);
    renderMessages();
  }

  async function uploadImage(file) {
    if (!state.activeId) return toast('اختار محادثة الأول', 'error');
    if (!file.type.startsWith('image/')) return toast('صور فقط مسموحة', 'error');
    if (file.size > 8 * 1024 * 1024) return toast('أقصى حجم للصورة 8 ميجا', 'error');

    if (state.demo) { deliver('📷 صورة', URL.createObjectURL(file)); return; }

    const btn = $('#attachBtn');
    btn.disabled = true;
    try {
      const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5);
      const path = `${state.user.id}/${Date.now()}-${Math.random().toString(16).slice(2)}.${ext}`;
      const up = await state.sb.storage.from('attachments').upload(path, file, {
        cacheControl: '3600',
        upsert: false,
        contentType: file.type
      });
      if (up.error) { toast('فشل رفع الصورة: ' + up.error.message, 'error'); return; }
      const pub = state.sb.storage.from('attachments').getPublicUrl(path);
      const url = pub && pub.data ? pub.data.publicUrl : null;
      if (!url) return toast('فشل تجهيز رابط الصورة', 'error');
      await deliver('📷 صورة', url);
    } finally {
      btn.disabled = false;
    }
  }

  /* ---------------- مؤشرات الكتابة ---------------- */
  function onTyping() {
    if (!state.activeId) return;
    const now = Date.now();
    if (now - state.typingSentAt < 1500) return;
    state.typingSentAt = now;
    if (state.demo) return;
    if (state.channel) {
      safe(() => state.channel.send({
        type: 'broadcast',
        event: 'typing',
        payload: {
          conv: state.activeId,
          uid: state.user.id,
          name: state.profile ? state.profile.display_name : ''
        }
      }));
    }
  }

  function showTyping(name) {
    const bar = $('#typingBar');
    bar.innerHTML = '';
    const dots = el('span', 'd');
    dots.appendChild(el('i')); dots.appendChild(el('i')); dots.appendChild(el('i'));
    bar.appendChild(dots);
    bar.appendChild(el('span', '', name + ' بيكتب…'));
    bar.hidden = false;
    clearTimeout(state.typingTimer);
    state.typingTimer = setTimeout(() => { bar.hidden = true; }, 2400);
  }

  /* ---------------- Realtime ---------------- */
  function subscribe() {
    if (state.channel || !state.sb) return;
    const ch = state.sb.channel('bassem-live', {
      config: { presence: { key: state.user.id } }
    });

    ch.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, p => handleNewMessage(p.new));
    ch.on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'messages' }, p => handleDeletedMessage(p.old && p.old.id));
    ch.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'conversation_members', filter: `user_id=eq.${state.user.id}` }, () => refreshAll());
    ch.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'stories' }, () => loadStories());
    ch.on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'stories' }, () => loadStories());
    ch.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'calls', filter: `callee_id=eq.${state.user.id}` }, p => handleIncomingCall(p.new));
    ch.on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'calls' }, p => handleCallUpdate(p.new));
    ch.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_requests' }, p => handleRequestEvent('INSERT', p.new));
    ch.on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'chat_requests' }, p => handleRequestEvent('UPDATE', p.new));
    ch.on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'chat_requests' }, p => handleRequestEvent('DELETE', p.old));

    ch.on('broadcast', { event: 'typing' }, ({ payload }) => {
      if (!payload || payload.uid === state.user.id) return;
      if (payload.conv === state.activeId) showTyping(payload.name || 'حد');
    });

    ch.on('presence', { event: 'sync' }, () => {
      const map = new Map();
      const st = ch.presenceState();
      Object.keys(st).forEach(key => {
        (st[key] || []).forEach(p => { if (p.user_id) map.set(p.user_id, p); });
      });
      const wentOffline = Array.from(state.lastOnline).some(id => id !== state.user.id && !map.has(id));
      state.lastOnline = new Set(map.keys());
      state.presence = map;
      renderConvs();
      renderChatHeader();
      renderStories();
      if (wentOffline) refreshProfiles();
    });

    ch.subscribe(status => {
      if (status === 'SUBSCRIBED') {
        safe(() => ch.track({ user_id: state.user.id, name: state.profile ? state.profile.display_name : '' }));
      }
    });

    state.channel = ch;
  }

  function handleNewMessage(msg) {
    if (!msg) return;
    const me = state.user.id;

    if (msg.conversation_id === state.activeId) {
      if (!state.messages.some(m => m.id === msg.id)) {
        state.messages.push(msg);
        renderMessages();
        if (msg.sender_id !== me) scrollBottom(true);
      }
      if (msg.sender_id !== me) markRead(state.activeId);
    } else if (msg.sender_id !== me) {
      const c = state.convs.find(x => x.id === msg.conversation_id);
      if (c) c.unread = (c.unread || 0) + 1;
    }

    updateConvFromMessage(msg);
    updateTitleCount();

    if (msg.sender_id !== me) {
      const c = state.convs.find(x => x.id === msg.conversation_id);
      const who = profileOf(msg.sender_id).display_name;
      const title = c && c.is_group ? who + ' • ' + convTitle(c) : (c ? convTitle(c) : who);
      maybeNotify('💬 ' + title, shortPreview(msg) || 'رسالة جديدة', msg.conversation_id);
      scheduleStreaks();
    }
  }

  function handleDeletedMessage(id) {
    if (!id) return;
    if (state.messages.some(m => m.id === id)) {
      state.messages = state.messages.filter(m => m.id !== id);
      renderMessages();
    }
  }

  /* ---------------- طلبات المحادثة ---------------- */
  function incomingRequests() {
    const me = state.user && state.user.id;
    if (!me) return [];
    return state.requests
      .filter(r => r.status === 'pending' && r.to_user === me)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  }

  function incomingReqFrom(userId) {
    const me = state.user && state.user.id;
    if (!me) return null;
    return state.requests.find(r => r.status === 'pending' && r.to_user === me && r.from_user === userId) || null;
  }

  function outgoingReqTo(userId) {
    const me = state.user && state.user.id;
    if (!me) return null;
    return state.requests.find(r => r.status === 'pending' && r.from_user === me && r.to_user === userId) || null;
  }

  async function loadRequests() {
    if (state.demo || !state.sb || !state.user) return;
    const { data, error } = await state.sb
      .from('chat_requests')
      .select('id,from_user,to_user,status,created_at')
      .eq('status', 'pending')
      .order('created_at', { ascending: false });
    if (error) {
      if (/chat_requests|schema cache|does not exist|42P01|PGRST205/i.test((error.message || '') + ' ' + (error.code || ''))) {
        state.requestsMissing = true;
      }
      return;
    }
    state.requestsMissing = false;
    state.requests = data || [];
    renderConvs();
    updateTitleCount();
    if (!$('#newChatModal').hidden) renderPeople();
  }

  function renderRequestBadge(count) {
    const b = $('#newChatBadge');
    if (!b) return;
    const n = typeof count === 'number' ? count : incomingRequests().length;
    b.hidden = n <= 0;
    b.textContent = n > 9 ? '9+' : String(n);
  }

  function renderRequestBox(reqs) {
    const box = el('div', 'req-box');
    box.appendChild(el('div', 'req-title', `طلبات محادثة مستنية موافقتك (${reqs.length})`));
    reqs.forEach(r => {
      const p = profileOf(r.from_user);
      const card = el('div', 'req-card');
      card.appendChild(avatarEl(p.display_name, 42, isOnline(p.id), p.avatar_url));
      const info = el('div', 'req-info');
      info.appendChild(el('div', 'req-name', p.display_name));
      const sub = (p.username ? '@' + p.username + ' • ' : '') + 'عايز يبدأ محادثة معاك';
      info.appendChild(el('div', 'req-sub', sub));
      card.appendChild(info);
      const acts = el('div', 'req-actions');
      const busy = state.requestBusyIds.has(r.id);
      const ok = el('button', 'req-btn req-accept', 'موافقة');
      ok.type = 'button';
      ok.disabled = busy;
      ok.title = 'اقبل الطلب وافتح المحادثة';
      ok.addEventListener('click', e => { e.stopPropagation(); respondRequest(r, true); });
      const no = el('button', 'req-btn req-decline', 'رفض');
      no.type = 'button';
      no.disabled = busy;
      no.addEventListener('click', e => { e.stopPropagation(); respondRequest(r, false); });
      acts.appendChild(ok);
      acts.appendChild(no);
      card.appendChild(acts);
      box.appendChild(card);
    });
    return box;
  }

  async function respondRequest(req, accept) {
    if (!req || !state.user || state.requestBusyIds.has(req.id)) return;
    state.requestBusyIds.add(req.id);
    renderConvs();
    if (!$('#newChatModal').hidden) renderPeople();
    const who = profileOf(req.from_user).display_name;
    try {
      if (state.demo) {
        state.requests = state.requests.filter(x => x.id !== req.id);
        let convId = null;
        if (accept) {
          let c = state.convs.find(x => !x.is_group && x.members.includes(req.from_user));
          if (!c) {
            c = {
              id: 'c' + Date.now(),
              is_group: false,
              title: null,
              created_at: new Date().toISOString(),
              members: [state.user.id, req.from_user],
              lastReadAt: new Date().toISOString(),
              preview: 'ابدا المحادثة…',
              lastAt: new Date().toISOString(),
              unread: 0
            };
            state.convs.unshift(c);
            DEMO.messages[c.id] = [];
          }
          convId = c.id;
        }
        state.requestBusyIds.delete(req.id);
        renderConvs();
        if (!$('#newChatModal').hidden) renderPeople();
        if (accept) {
          toast('وافقت على طلب ' + who + ' ✅', 'ok');
          closePeopleModal();
          openConv(convId);
        } else {
          toast('رفضت طلب ' + who);
        }
        return;
      }

      const { data, error } = await state.sb.rpc('respond_chat_request', { req: req.id, accept: !!accept });
      if (error) throw error;
      const res = data || {};
      state.requests = state.requests.filter(x => x.id !== req.id);
      if (accept) {
        toast('وافقت على طلب ' + who + ' ✅', 'ok');
        closePeopleModal();
        await refreshAll();
        if (res.conversation_id) openConv(res.conversation_id);
      } else {
        toast('رفضت طلب ' + who);
      }
    } catch (err) {
      const msg = String((err && err.message) || '');
      if (/chat_requests|schema cache|does not exist|function|PGRST202/i.test(msg)) {
        toast('نفّذ ملف supabase.sql في Supabase عشان طلبات المحادثة تشتغل', 'error');
      } else {
        toast('تعذر تنفيذ الطلب: ' + (msg || 'خطأ'), 'error');
      }
    } finally {
      state.requestBusyIds.delete(req.id);
      renderConvs();
      if (!$('#newChatModal').hidden) renderPeople();
    }
  }

  function handleRequestEvent(type, row) {
    if (!row || !state.user) return;
    const me = state.user.id;
    if (type === 'DELETE') {
      state.requests = state.requests.filter(r => r.id !== row.id);
      afterRequestsChanged();
      return;
    }
    if (row.status === 'pending') {
      const known = state.requests.some(r => r.id === row.id);
      state.requests = state.requests.filter(r => r.id !== row.id);
      state.requests.push(row);
      afterRequestsChanged();
      if (!known && row.to_user === me) notifyIncomingRequest(row);
      return;
    }
    const prev = state.requests.find(r => r.id === row.id);
    state.requests = state.requests.filter(r => r.id !== row.id);
    afterRequestsChanged();
    if (row.status === 'accepted' && row.from_user === me && prev) {
      const who = profileOf(row.to_user).display_name;
      toast(who + ' وافق على طلب المحادثة ✅', 'ok');
      refreshAll().then(() => {
        const c = state.convs.find(x => !x.is_group && x.members.includes(row.to_user));
        if (c) openConv(c.id);
      });
    }
  }

  function afterRequestsChanged() {
    renderConvs();
    updateTitleCount();
    if (!$('#newChatModal').hidden) renderPeople();
  }

  function notifyIncomingRequest(row) {
    const p = profileOf(row.from_user);
    const name = p.display_name || 'مستخدم';
    toast('👋 ' + name + ' عايز يبدأ محادثة معاك — وافق أو ارفض', 'ok');
    if (!notifyAllowed()) return;
    if (document.visibilityState === 'visible' && document.hasFocus()) return;
    pushSystemNotification('طلب محادثة جديد 👋', {
      body: name + (p.username ? ' (@' + p.username + ')' : '') + ' عايز يكلمك — افتح BASSEM للموافقة',
      icon: 'icon-192.png',
      badge: 'icon-192.png',
      tag: 'bassem-req-' + row.id,
      renotify: true,
      data: { convId: null, requests: true, url: './' }
    });
  }

  async function sendChatRequest(p) {
    if (!p || !state.user) return;
    const busyKey = 'send:' + p.id;
    if (state.requestBusyIds.has(busyKey)) return;

    if (state.demo) {
      state.requests.push({
        id: 'req' + Date.now(),
        from_user: state.user.id,
        to_user: p.id,
        status: 'pending',
        created_at: new Date().toISOString()
      });
      if (!$('#newChatModal').hidden) renderPeople();
      toast('اتبعت طلب محادثة لـ ' + p.display_name + ' — مستني موافقته ✅', 'ok');
      return;
    }

    state.requestBusyIds.add(busyKey);
    if (!$('#newChatModal').hidden) renderPeople();
    try {
      const { data, error } = await state.sb.rpc('send_chat_request', { target: p.id });
      if (error) throw error;
      const res = data || {};
      if (res.status === 'exists' && res.conversation_id) {
        closePeopleModal();
        await refreshAll();
        openConv(res.conversation_id);
        return;
      }
      await loadRequests();
      if (res.status === 'incoming') {
        toast(p.display_name + ' بعتلك طلب محادثة — وافق أو ارفض من فوق');
      } else {
        toast('اتبعت طلب محادثة لـ ' + p.display_name + ' — مستني موافقته ✅', 'ok');
      }
    } catch (err) {
      const msg = String((err && err.message) || '');
      if (/chat_requests|schema cache|does not exist|function|PGRST202/i.test(msg)) {
        toast('نفّذ ملف supabase.sql في Supabase عشان طلبات المحادثة تشتغل', 'error');
      } else {
        toast('تعذر إرسال الطلب: ' + (msg || 'خطأ'), 'error');
      }
    } finally {
      state.requestBusyIds.delete(busyKey);
      if (!$('#newChatModal').hidden) renderPeople();
    }
  }

  /* ---------------- مودال الناس ---------------- */
  function openPeopleModal() {
    state.peopleQuery = '';
    $('#peopleSearch').value = '';
    renderPeople();
    refreshProfiles();
    loadRequests();
    $('#newChatModal').hidden = false;
    setTimeout(() => $('#peopleSearch').focus(), 40);
  }

  function closePeopleModal() { $('#newChatModal').hidden = true; }

  function handlePersonClick(p) {
    const me = state.user ? state.user.id : null;
    if (!p || p.id === me) return;
    if (incomingReqFrom(p.id)) {
      return toast(p.display_name + ' بعتلك طلب — وافق أو ارفض من هنا', '');
    }
    const c = state.convs.find(x => !x.is_group && x.members.includes(p.id));
    if (c) { closePeopleModal(); return openConv(c.id); }
    if (outgoingReqTo(p.id)) return toast('الطلب اتبعت لـ ' + p.display_name + ' — مستني موافقته');
    sendChatRequest(p);
  }

  function renderPersonRow(p) {
    const online = isOnline(p.id);
    const incoming = incomingReqFrom(p.id);
    const outgoing = outgoingReqTo(p.id);
    const conv = state.convs.find(x => !x.is_group && x.members.includes(p.id));

    const row = el('div', 'person person-row');

    const main = el('button', 'person-main');
    main.type = 'button';
    main.appendChild(avatarEl(p.display_name, 40, online, p.avatar_url));

    const info = el('div', 'pinfo');
    info.appendChild(el('div', 'pname', p.display_name));
    if (p.username) info.appendChild(el('div', 'psub', '@' + p.username));
    const st = el('div', 'pstatus');
    st.appendChild(el('span', online ? 'st-online' : '', presenceLine(p, online)));
    const loc = locationText(p);
    if (loc) {
      st.appendChild(el('span', 'st-sep', '•'));
      st.appendChild(el('span', '', '📍 ' + loc));
    }
    info.appendChild(st);
    main.appendChild(info);

    if (!incoming) {
      let tagText = '➕ طلب محادثة';
      let tagCls = 'p-tag go';
      if (conv) { tagText = '💬 فتح المحادثة'; tagCls = 'p-tag'; }
      else if (outgoing) { tagText = '⏳ في انتظار الموافقة'; tagCls = 'p-tag wait'; }
      main.appendChild(el('span', tagCls, tagText));
    }
    main.addEventListener('click', () => handlePersonClick(p));
    row.appendChild(main);

    if (incoming) {
      const acts = el('div', 'person-actions');
      const busy = state.requestBusyIds.has(incoming.id);
      const ok = el('button', 'req-btn req-accept', 'موافقة');
      ok.type = 'button';
      ok.disabled = busy;
      ok.addEventListener('click', () => respondRequest(incoming, true));
      const no = el('button', 'req-btn req-decline', 'رفض');
      no.type = 'button';
      no.disabled = busy;
      no.addEventListener('click', () => respondRequest(incoming, false));
      acts.appendChild(ok);
      acts.appendChild(no);
      row.appendChild(acts);
    }
    return row;
  }

  function renderPeople() {
    const list = $('#peopleList');
    list.innerHTML = '';
    const rawQ = state.peopleQuery.trim().toLowerCase();
    const q = rawQ.replace(/^@+/, '');
    const me = state.user ? state.user.id : null;
    const matches = p => !q
      || String(p.display_name || '').toLowerCase().includes(q)
      || String(p.username || '').toLowerCase().includes(q);

    if (state.requestsMissing) {
      list.appendChild(el('div', 'people-warn', 'طلبات المحادثة مش مفعّلة لسه — نفّذ ملف supabase.sql في Supabase SQL Editor وبعدها اعمل تحديث للصفحة.'));
    }

    const incoming = incomingRequests()
      .map(r => profileOf(r.from_user))
      .filter(matches);

    if (incoming.length) {
      list.appendChild(el('div', 'people-section-title', `طلبات مستنية موافقتك (${incoming.length})`));
      incoming.forEach(p => list.appendChild(renderPersonRow(p)));
    }

    const people = Array.from(state.profiles.values())
      .filter(p => p.id !== me)
      .filter(p => !incomingReqFrom(p.id))
      .filter(matches)
      .sort((a, b) => {
        const oa = isOnline(a.id) ? 0 : 1;
        const ob = isOnline(b.id) ? 0 : 1;
        if (oa !== ob) return oa - ob;
        return String(a.display_name || '').localeCompare(String(b.display_name || ''), 'ar');
      });

    if (!people.length && !incoming.length) {
      list.appendChild(el('div', 'people-empty', q ? 'مفيش حد بالاسم ده — جرّب اسم تاني أو @اسم_المستخدم' : 'مفيش مستخدمين غيرك لسه'));
      return;
    }

    if (people.length) {
      const onlineCount = people.filter(p => isOnline(p.id)).length;
      const summary = el('div', 'people-summary');
      if (onlineCount > 0) summary.appendChild(el('span', 'on-dot'));
      summary.appendChild(el('span', '', onlineCount > 0
        ? `${onlineCount} متصل الآن من ${people.length}`
        : `مفيش حد متصل الآن — ${people.length} مستخدم`));
      list.appendChild(summary);
      list.appendChild(el('div', 'people-section-title', 'كل المستخدمين — اضغط على حد عشان تبعتله طلب محادثة'));
      people.forEach(p => list.appendChild(renderPersonRow(p)));
    }
  }

  /* ============================================================
     البروفايل (الاسم + الصورة + المكان + آخر ظهور)
     ============================================================ */
  function profileMsg(text, type = '') {
    const p = $('#profileMsg');
    p.textContent = text || '';
    p.className = 'auth-msg' + (type ? ' ' + type : '');
  }

  function renderProfileAvatar() {
    const box = $('#profileAvatar');
    box.innerHTML = '';
    const url = state.avatarPreview || (state.profile && state.profile.avatar_url) || null;
    const typed = $('#profileName') ? $('#profileName').value.trim() : '';
    const name = typed || (state.profile ? state.profile.display_name : 'أنا');
    box.appendChild(avatarEl(name, 84, false, url));
  }

  function openProfileModal() {
    if (!state.profile) return;
    state.pendingAvatar = null;
    if (state.avatarPreview) { safe(() => URL.revokeObjectURL(state.avatarPreview)); state.avatarPreview = null; }
    $('#profileUsername').textContent = state.profile.username ? '@' + state.profile.username : '';
    $('#profileName').value = state.profile.display_name || '';
    $('#profileLocation').value = state.profile.location || '';
    $('#profileShowLastSeen').checked = state.profile.show_last_seen !== false;
    renderProfileAvatar();
    profileMsg('');
    $('#profileModal').hidden = false;
    setTimeout(() => $('#profileName').focus(), 50);
  }

  function closeProfileModal() {
    const modal = $('#profileModal');
    if (modal) modal.hidden = true;
    state.pendingAvatar = null;
    if (state.avatarPreview) { safe(() => URL.revokeObjectURL(state.avatarPreview)); state.avatarPreview = null; }
  }

  function onAvatarPick(file) {
    if (!file) return;
    if (!file.type.startsWith('image/')) return profileMsg('صور فقط مسموحة', 'error');
    if (file.size > 5 * 1024 * 1024) return profileMsg('أقصى حجم للصورة 5 ميجا', 'error');
    if (state.avatarPreview) safe(() => URL.revokeObjectURL(state.avatarPreview));
    state.pendingAvatar = file;
    state.avatarPreview = URL.createObjectURL(file);
    profileMsg('');
    renderProfileAvatar();
  }

  async function saveProfile() {
    if (!state.profile) return;
    const name = $('#profileName').value.trim();
    const loc = $('#profileLocation').value.trim().slice(0, 60);
    const showLS = $('#profileShowLastSeen').checked;
    if (name.length < 2) return profileMsg('اكتب اسمك (حرفين على الأقل)', 'error');
    if (name.length > 40) return profileMsg('الاسم أقصى حاجة 40 حرف', 'error');

    const btn = $('#profileSave');
    btn.disabled = true;
    const oldText = btn.textContent;
    btn.textContent = 'جاري الحفظ…';
    profileMsg('');

    try {
      if (state.demo) {
        state.profile.display_name = name;
        state.profile.location = loc || null;
        state.profile.show_last_seen = showLS;
        if (state.avatarPreview) {
          state.profile.avatar_url = state.avatarPreview;
          state.avatarPreview = null;
        }
        state.pendingAvatar = null;
        state.profiles.set(state.user.id, state.profile);
        closeProfileModal();
        renderMe(); renderConvs(); renderChatHeader(); renderStories();
        toast('اتحفظ بروفايلك ✅', 'ok');
        return;
      }

      let avatarUrl = state.profile.avatar_url || null;
      if (state.pendingAvatar) {
        const file = state.pendingAvatar;
        const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5);
        const path = `${state.user.id}/avatars/${Date.now()}.${ext}`;
        const up = await state.sb.storage.from('attachments').upload(path, file, {
          cacheControl: '3600',
          upsert: false,
          contentType: file.type
        });
        if (up.error) throw up.error;
        const pub = state.sb.storage.from('attachments').getPublicUrl(path);
        avatarUrl = pub && pub.data ? pub.data.publicUrl : null;
        if (!avatarUrl) throw new Error('فشل تجهيز رابط الصورة');
      }

      const patch = {
        display_name: name,
        location: loc || null,
        show_last_seen: showLS,
        avatar_url: avatarUrl
      };
      if (!showLS) patch.last_seen_at = null;
      else if (state.profile.show_last_seen === false) patch.last_seen_at = new Date().toISOString();

      const { data, error } = await state.sb
        .from('profiles')
        .update(patch)
        .eq('id', state.user.id)
        .select()
        .single();
      if (error) throw error;

      state.profile = Object.assign({}, state.profile, data || patch);
      state.profiles.set(state.user.id, state.profile);
      closeProfileModal();
      renderMe(); renderConvs(); renderChatHeader(); renderStories();
      if (!$('#newChatModal').hidden) renderPeople();
      toast('اتحفظ بروفايلك ✅', 'ok');
    } catch (err) {
      const msg = String((err && err.message) || '');
      if (/column|schema cache/i.test(msg)) {
        profileMsg('نفّذ ملف supabase.sql في Supabase الأول عشان أعمدة البروفايل الجديدة', 'error');
      } else if (/bucket|policy|row-level|permission|not allowed/i.test(msg)) {
        profileMsg('تعذر رفع الصورة — صلاحيات التخزين مش مظبوطة', 'error');
      } else {
        profileMsg(msg || 'تعذر حفظ البروفايل', 'error');
      }
    } finally {
      btn.disabled = false;
      btn.textContent = oldText;
    }
  }

  /* ============================================================
     الستوريهات
     ============================================================ */
  async function loadStories() {
    if (state.demo) { buildStoryGroups(); return; }
    if (!state.sb || !state.user) return;

    const [rows, views] = await Promise.all([
      state.sb.from('stories').select('*').order('created_at', { ascending: true }),
      state.sb.from('story_views').select('story_id').eq('viewer_id', state.user.id)
    ]);
    state.stories = rows.data || [];
    state.storyViews = new Set((views.data || []).map(v => v.story_id));
    buildStoryGroups();
  }

  function buildStoryGroups() {
    const me = state.user ? state.user.id : null;
    const map = new Map();

    state.stories.forEach(s => {
      if (!map.has(s.user_id)) map.set(s.user_id, []);
      map.get(s.user_id).push(s);
    });

    const groups = [];
    map.forEach((stories, userId) => {
      stories.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
      groups.push({
        userId,
        stories,
        lastAt: stories[stories.length - 1].created_at,
        seenAll: stories.every(s => state.storyViews.has(s.id))
      });
    });

    groups.sort((a, b) => {
      if (a.userId === me) return -1;
      if (b.userId === me) return 1;
      if (a.seenAll !== b.seenAll) return a.seenAll ? 1 : -1;
      return new Date(b.lastAt) - new Date(a.lastAt);
    });

    state.storyGroups = groups;
    renderStories();
  }

  function renderStories() {
    const bar = $('#storiesBar');
    if (!bar) return;
    bar.innerHTML = '';
    const me = state.user ? state.user.id : null;
    const mine = state.storyGroups.find(g => g.userId === me);

    const add = el('button', 'story');
    add.type = 'button';
    const ring = el('div', 'story-ring' + (mine && mine.seenAll ? ' seen' : ''));
    ring.appendChild(avatarEl(state.profile ? state.profile.display_name : 'أنا', 52, false, state.profile ? state.profile.avatar_url : null));
    if (!mine) ring.appendChild(el('span', 'story-add', '+'));
    add.appendChild(ring);
    add.appendChild(el('div', 'story-name mine', mine ? 'قصتك' : 'أضف قصة'));
    add.addEventListener('click', () => {
      if (mine) openStoryViewer(state.storyGroups.indexOf(mine), 0);
      else $('#storyFile').click();
    });
    bar.appendChild(add);

    state.storyGroups.filter(g => g.userId !== me).forEach(g => {
      const p = profileOf(g.userId);
      const btn = el('button', 'story');
      btn.type = 'button';
      const r = el('div', 'story-ring' + (g.seenAll ? ' seen' : ''));
      r.appendChild(avatarEl(p.display_name, 52, isOnline(g.userId), p.avatar_url));
      btn.appendChild(r);
      btn.appendChild(el('div', 'story-name', p.display_name.split(' ')[0]));
      btn.addEventListener('click', () => openStoryViewer(state.storyGroups.indexOf(g), 0));
      bar.appendChild(btn);
    });
  }

  function prepareStory(file) {
    if (!file) return;
    const isVideo = file.type.startsWith('video/');
    if (!isVideo && !file.type.startsWith('image/')) return toast('صور أو فيديوهات بس', 'error');
    if (file.size > 20 * 1024 * 1024) return toast('أقصى حجم للقصة 20 ميجا', 'error');

    state.pendingStory = { file, type: isVideo ? 'video' : 'image', url: URL.createObjectURL(file) };

    const preview = $('#storyPreview');
    preview.innerHTML = '';
    if (isVideo) {
      const v = document.createElement('video');
      v.src = state.pendingStory.url;
      v.controls = true;
      v.playsInline = true;
      preview.appendChild(v);
    } else {
      const img = document.createElement('img');
      img.src = state.pendingStory.url;
      img.alt = 'معاينة القصة';
      preview.appendChild(img);
    }
    $('#storyCaption').value = '';
    $('#storyCompose').hidden = false;
  }

  function closeStoryCompose() {
    $('#storyCompose').hidden = true;
    if (state.pendingStory) safe(() => URL.revokeObjectURL(state.pendingStory.url));
    state.pendingStory = null;
  }

  async function publishStory() {
    if (!state.pendingStory) return;
    const { file, type } = state.pendingStory;
    const caption = $('#storyCaption').value.trim().slice(0, 120);
    const btn = $('#storyPublish');
    btn.disabled = true;
    btn.textContent = 'جاري النشر…';

    try {
      if (state.demo) {
        const story = {
          id: 's' + Date.now(),
          user_id: state.user.id,
          media_url: state.pendingStory.url,
          media_type: type,
          caption,
          created_at: new Date().toISOString()
        };
        DEMO.stories.unshift(story);
        state.stories = DEMO.stories.slice();
        state.storyViews.delete(story.id);
        buildStoryGroups();
        closeStoryCompose();
        const g = state.storyGroups.findIndex(x => x.userId === state.user.id);
        if (g >= 0) openStoryViewer(g, state.storyGroups[g].stories.length - 1);
        return;
      }

      const ext = (file.name.split('.').pop() || (type === 'video' ? 'mp4' : 'jpg'))
        .toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5);
      const path = `${state.user.id}/stories/${Date.now()}.${ext}`;
      const up = await state.sb.storage.from('attachments').upload(path, file, {
        cacheControl: '3600',
        upsert: false,
        contentType: file.type
      });
      if (up.error) throw up.error;

      const pub = state.sb.storage.from('attachments').getPublicUrl(path);
      const url = pub && pub.data ? pub.data.publicUrl : null;
      if (!url) throw new Error('فشل تجهيز رابط القصة');

      const ins = await state.sb.from('stories').insert({
        user_id: state.user.id,
        media_url: url,
        media_type: type,
        caption: caption || null
      }).select().single();
      if (ins.error) throw ins.error;

      closeStoryCompose();
      await loadStories();
      const g = state.storyGroups.findIndex(x => x.userId === state.user.id);
      if (g >= 0) openStoryViewer(g, 0);
      toast('نُشرت القصة — هتختفي بعد 24 ساعة', 'ok');
    } catch (err) {
      toast('فشل نشر القصة: ' + (err.message || 'حاول تاني'), 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'نشر لمدة 24 ساعة';
    }
  }

  function openStoryViewer(groupIndex, storyIndex) {
    const g = state.storyGroups[groupIndex];
    if (!g || !g.stories.length) return;
    state.viewer.g = groupIndex;
    state.viewer.s = Math.max(0, Math.min(storyIndex, g.stories.length - 1));
    $('#storyViewer').hidden = false;
    renderStoryViewer();
  }

  function renderStoryViewer() {
    const g = state.storyGroups[state.viewer.g];
    if (!g) return closeStoryViewer();
    const s = g.stories[state.viewer.s];
    if (!s) return nextStory();

    const p = profileOf(s.user_id);
    const mine = s.user_id === (state.user && state.user.id);

    /* الشريط العلوي */
    const bars = $('#storyBars');
    bars.innerHTML = '';
    g.stories.forEach((_, i) => {
      const bar = document.createElement('i');
      const fill = document.createElement('b');
      fill.style.width = i < state.viewer.s ? '100%' : '0%';
      bar.appendChild(fill);
      bars.appendChild(bar);
    });

    const av = $('#storyAvatar');
    av.innerHTML = '';
    av.appendChild(avatarEl(p.display_name, 36, false, p.avatar_url));
    $('#storyName').textContent = mine ? 'قصتك' : p.display_name;
    $('#storyTime').textContent = ago(s.created_at) + (mine ? ' • تختفي بعد 24 ساعة' : '');

    /* الوسائط */
    const media = $('#storyMedia');
    media.innerHTML = '';
    state.viewer.video = null;

    if (s.media_type === 'video') {
      const v = document.createElement('video');
      v.src = s.media_url;
      v.playsInline = true;
      v.autoplay = true;
      v.addEventListener('ended', nextStory);
      media.appendChild(v);
      state.viewer.video = v;
      v.play().catch(() => {});
    } else {
      const img = document.createElement('img');
      img.src = s.media_url;
      img.alt = 'قصة';
      media.appendChild(img);
    }

    $('#storyCaptionView').textContent = s.caption || '';

    /* الأسفل */
    const foot = $('#storyFoot');
    foot.innerHTML = '';
    if (mine) {
      const views = el('span', 'views', '👁️ …');
      foot.appendChild(views);
      storyViewCount(s.id).then(n => { views.textContent = `👁️ ${n} مشاهدة`; });

      const del = el('button', 'del-story', 'حذف القصة');
      del.type = 'button';
      del.addEventListener('click', () => deleteStory(s.id));
      foot.appendChild(del);
    } else {
      foot.appendChild(el('span', 'views', 'اضغط يمين/شمال للتنقل'));
    }

    if (!mine && !state.storyViews.has(s.id)) markStoryViewed(s.id);

    startStoryTimer(s);
  }

  async function storyViewCount(storyId) {
    if (state.demo) return 1 + (hashStr(storyId) % 18);
    const res = await state.sb
      .from('story_views')
      .select('*', { count: 'exact', head: true })
      .eq('story_id', storyId);
    return res.count || 0;
  }

  function markStoryViewed(storyId) {
    state.storyViews.add(storyId);
    const g = state.storyGroups[state.viewer.g];
    if (g) g.seenAll = g.stories.every(s => state.storyViews.has(s.id));
    renderStories();
    if (state.demo) return;
    safe(() => state.sb.from('story_views')
      .upsert({ story_id: storyId, viewer_id: state.user.id },
              { onConflict: 'story_id,viewer_id', ignoreDuplicates: true }));
  }

  function startStoryTimer(s) {
    stopStoryTimer();
    const fills = $$('#storyBars b');
    const cur = fills[state.viewer.s];
    if (!cur) return;

    if (s.media_type === 'video') {
      const v = state.viewer.video;
      if (!v) return;
      const onTime = () => {
        const limit = Math.min(v.duration || 15, 20);
        const p = Math.min(1, v.currentTime / limit);
        cur.style.width = (p * 100).toFixed(2) + '%';
        if (v.currentTime >= limit) nextStory();
      };
      v.addEventListener('timeupdate', onTime);
      return;
    }

    const dur = 5000;
    const t0 = performance.now();
    const step = t => {
      const p = Math.min(1, (t - t0) / dur);
      cur.style.width = (p * 100).toFixed(2) + '%';
      if (p >= 1) { nextStory(); return; }
      state.viewer.raf = requestAnimationFrame(step);
    };
    state.viewer.raf = requestAnimationFrame(step);
  }

  function stopStoryTimer() {
    if (state.viewer.raf) cancelAnimationFrame(state.viewer.raf);
    state.viewer.raf = null;
    if (state.viewer.video) {
      safe(() => state.viewer.video.pause());
    }
  }

  function nextStory() {
    const g = state.storyGroups[state.viewer.g];
    if (!g) return closeStoryViewer();
    if (state.viewer.s + 1 < g.stories.length) {
      state.viewer.s += 1;
      stopStoryTimer();
      renderStoryViewer();
      return;
    }
    if (state.viewer.g + 1 < state.storyGroups.length) {
      state.viewer.g += 1;
      state.viewer.s = 0;
      stopStoryTimer();
      renderStoryViewer();
      return;
    }
    closeStoryViewer();
  }

  function prevStory() {
    if (state.viewer.s > 0) {
      state.viewer.s -= 1;
      stopStoryTimer();
      renderStoryViewer();
      return;
    }
    if (state.viewer.g > 0) {
      state.viewer.g -= 1;
      state.viewer.s = Math.max(0, state.storyGroups[state.viewer.g].stories.length - 1);
      stopStoryTimer();
      renderStoryViewer();
    }
  }

  function closeStoryViewer() {
    stopStoryTimer();
    $('#storyViewer').hidden = true;
    $('#storyMedia').innerHTML = '';
    state.viewer.video = null;
  }

  async function deleteStory(id) {
    if (!confirm('تحذف القصة دي؟')) return;
    if (state.demo) {
      DEMO.stories = DEMO.stories.filter(s => s.id !== id);
      state.stories = DEMO.stories.slice();
      buildStoryGroups();
      closeStoryViewer();
      return;
    }
    const { error } = await state.sb.from('stories').delete().eq('id', id);
    if (error) return toast('تعذر حذف القصة', 'error');
    closeStoryViewer();
    await loadStories();
    toast('اتحذفت القصة', 'ok');
  }

  /* ============================================================
     المكالمات — صوت وفيديو (WebRTC + إشارات على Supabase Realtime)
     ============================================================ */
  const CALL_ICE = (window.BASSEM_CONFIG && Array.isArray(window.BASSEM_CONFIG.ICE_SERVERS))
    ? window.BASSEM_CONFIG.ICE_SERVERS
    : [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];

  const callSupported = () =>
    !!(window.RTCPeerConnection && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

  function fmtCallTime(ms) {
    const t = Math.max(0, Math.floor(ms / 1000));
    const m = String(Math.floor(t / 60)).padStart(2, '0');
    const s = String(t % 60).padStart(2, '0');
    return m + ':' + s;
  }

  function setCallState(text) {
    const n = $('#callState');
    if (n) n.textContent = text;
  }

  function startCallTimer() {
    const c = state.call;
    if (c.timer) return;
    c.startedAt = c.startedAt || Date.now();
    const box = $('#callTimer');
    if (box) box.hidden = false;
    const tick = () => {
      if (box) box.textContent = fmtCallTime(Date.now() - c.startedAt);
    };
    tick();
    c.timer = setInterval(tick, 1000);
  }

  function openCallUI(kind, name, stateText, avatarUrl = null) {
    const c = state.call;
    c.kind = kind;
    $('#callOverlay').hidden = false;
    $('#incomingCall').hidden = true;
    $('#callScreen').classList.remove('live');

    const av = $('#callAvatar');
    av.innerHTML = '';
    av.appendChild(avatarEl(name, 116, false, avatarUrl));
    $('#callName').textContent = name;
    $('#callKind').textContent = kind === 'video' ? '📹 مكالمة فيديو' : '📞 مكالمة صوتية';
    setCallState(stateText || 'جاري الاتصال…');

    const timer = $('#callTimer');
    timer.hidden = true;
    timer.textContent = '00:00';

    const rv = $('#remoteVideo');
    rv.srcObject = null;
    rv.hidden = kind !== 'video';
    if (kind === 'video') rv.hidden = false;

    const lv = $('#localVideo');
    lv.srcObject = null;
    lv.hidden = true;
    lv.classList.remove('on');

    $('#callCam').hidden = kind !== 'video';
    $('#callMute').classList.remove('off');
    $('#callCam').classList.remove('off');
    $('#remoteAudio').srcObject = null;
  }

  /* ---------- تشغيل مكالمة ---------- */
  async function startCall(kind) {
    if (state.call.active || !$('#callOverlay').hidden) return;
    const conv = state.convs.find(x => x.id === state.activeId);
    if (!conv) return toast('اختار محادثة الأول', 'error');
    if (conv.is_group) return toast('المكالمات للأفراد بس حاليًا', 'error');
    if (!state.demo && !callSupported()) return toast('المتصفح ده مش بيدعم المكالمات', 'error');

    const other = otherMember(conv);
    if (!other) return;
    const name = profileOf(other).display_name;

    const c = state.call;
    c.active = true;
    c.incoming = null;
    c.role = 'caller';
    c.id = null;
    c.demo = state.demo;
    c.peerId = other;
    c.peerName = name;
    c.state = 'ringing';
    c.startedAt = 0;
    c.muted = false;
    c.camOff = false;

    openCallUI(kind, name, 'بيرن…', profileOf(other).avatar_url);

    if (state.demo) return demoCallConnect(kind, name);

    let row;
    try {
      const res = await state.sb.from('calls').insert({
        conversation_id: conv.id,
        caller_id: state.user.id,
        callee_id: other,
        kind
      }).select().single();
      if (res.error) throw res.error;
      row = res.data;
    } catch (err) {
      closeCall('تعذر بدء المكالمة');
      return toast('تعذر بدء المكالمة — نفّذ جزء المكالمات في supabase.sql', 'error');
    }

    c.id = row.id;
    await subscribeCallChannel(row.id, 'caller');
    sendCall('ring', { name: state.profile ? state.profile.display_name : '', kind });

    clearTimeout(c.ringTimer);
    c.ringTimer = setTimeout(() => {
      if (c.active && !c.pc) endCall('محدش رد على المكالمة', 'missed');
    }, 45000);
  }

  function subscribeCallChannel(id, role) {
    return new Promise(resolve => {
      const c = state.call;
      if (!state.sb) return resolve();
      const ch = state.sb.channel('call-' + id, { config: { broadcast: { self: false } } });

      ch.on('broadcast', { event: 'accepted' }, () => {
        if (c.role === 'caller' && c.state === 'ringing') beginCallerMedia();
      });

      ch.on('broadcast', { event: 'offer' }, payload => {
        if (c.role !== 'callee' || !payload || !payload.sdp) return;
        clearInterval(c.retry);
        clearTimeout(c.ringTimer);
        answerOffer(payload);
      });

      ch.on('broadcast', { event: 'answer' }, async payload => {
        if (c.role !== 'caller' || !c.pc || !payload || !payload.sdp) return;
        try {
          await c.pc.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: payload.sdp }));
          await flushIce();
        } catch (_) { /* ignore */ }
      });

      ch.on('broadcast', { event: 'ice' }, payload => {
        if (!payload || !payload.candidate) return;
        addRemoteIce(payload.candidate);
      });

      ch.on('broadcast', { event: 'hangup' }, () => {
        if (c.active) closeCall('انتهت المكالمة');
      });

      ch.on('broadcast', { event: 'decline' }, () => {
        if (c.active) closeCall('تم رفض المكالمة');
      });

      let done = false;
      const finish = () => { if (!done) { done = true; c.channel = ch; resolve(); } };

      ch.subscribe(status => {
        if (status === 'SUBSCRIBED') finish();
      });
      setTimeout(finish, 4000);
    });
  }

  function sendCall(event, payload) {
    const c = state.call;
    if (!c.channel) return;
    safe(() => c.channel.send({
      type: 'broadcast',
      event,
      payload: Object.assign({ from: state.user.id }, payload || {})
    }));
  }

  /* ---------- الوسائط ---------- */
  async function startLocalMedia(kind) {
    const c = state.call;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: kind === 'video' ? { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } : false
      });
      c.local = stream;
      if (kind === 'video') {
        const lv = $('#localVideo');
        lv.srcObject = stream;
        lv.hidden = false;
        lv.play().catch(() => {});
      }
      return true;
    } catch (err) {
      const map = {
        NotAllowedError: 'لازم تسمح بالمايك والكاميرا من إعدادات المتصفح',
        SecurityError: 'المكالمات محتاجة HTTPS',
        NotFoundError: 'مفيش مايك أو كاميرا متاحة على الجهاز',
        NotReadableError: 'المايك أو الكاميرا مستخدمين في تطبيق تاني'
      };
      toast(map[err.name] || 'تعذر تشغيل المايك/الكاميرا', 'error');
      return false;
    }
  }

  function createPC() {
    const c = state.call;
    const pc = new RTCPeerConnection({ iceServers: CALL_ICE });
    c.pc = pc;
    c.pendingIce = [];

    if (c.local) c.local.getTracks().forEach(t => pc.addTrack(t, c.local));

    pc.ontrack = e => {
      const stream = (e.streams && e.streams[0]) ? e.streams[0] : new MediaStream([e.track]);
      c.remote = stream;
      if (c.kind === 'video') {
        const rv = $('#remoteVideo');
        rv.srcObject = stream;
        rv.play().catch(() => {});
        if (e.track.kind === 'video') $('#callScreen').classList.add('live');
      } else {
        const ra = $('#remoteAudio');
        ra.srcObject = stream;
        ra.play().catch(() => {});
      }
      setCallState('متصل');
    };

    pc.onicecandidate = e => {
      if (e.candidate) sendCall('ice', { candidate: e.candidate.toJSON ? e.candidate.toJSON() : e.candidate });
    };

    pc.onconnectionstatechange = () => {
      const s = pc.connectionState;
      if (s === 'connected') {
        clearTimeout(c.ringTimer);
        clearInterval(c.retry);
        c.state = 'live';
        setCallState('متصل');
        startCallTimer();
      } else if (s === 'failed') {
        endCall('المكالمة اتعطلت — جرّب تاني');
      } else if (s === 'disconnected') {
        setCallState('الاتصال ضعيف…');
      }
    };

    return pc;
  }

  async function beginCallerMedia() {
    const c = state.call;
    if (!c.active || c.pc || c.mediaStarting) return;
    c.mediaStarting = true;
    c.state = 'connecting';
    clearTimeout(c.ringTimer);
    setCallState('جاري الاتصال…');
    const ok = await startLocalMedia(c.kind);
    if (!ok) { c.mediaStarting = false; return endCall('المكالمة اتلغت'); }
    const pc = createPC();
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      sendCall('offer', { sdp: offer.sdp, type: offer.type });
      clearTimeout(c.ringTimer);
      c.ringTimer = setTimeout(() => {
        if (c.state !== 'live') endCall('تعذر إكمال الاتصال');
      }, 45000);
    } catch (_) {
      endCall('تعذر بدء الاتصال');
    }
  }

  async function answerOffer(payload) {
    const c = state.call;
    if (!c.pc) createPC();
    try {
      await c.pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: payload.sdp }));
      await flushIce();
      const answer = await c.pc.createAnswer();
      await c.pc.setLocalDescription(answer);
      sendCall('answer', { sdp: answer.sdp, type: answer.type });
      setCallState('جاري الاتصال…');
      clearTimeout(c.ringTimer);
      c.ringTimer = setTimeout(() => {
        if (c.state !== 'live') endCall('تعذر إكمال الاتصال');
      }, 45000);
    } catch (_) {
      endCall('تعذر إكمال الاتصال');
    }
  }

  async function addRemoteIce(candidate) {
    const c = state.call;
    if (!c.pc) return;
    try {
      if (c.pc.remoteDescription && c.pc.remoteDescription.type) {
        await c.pc.addIceCandidate(new RTCIceCandidate(candidate));
      } else {
        c.pendingIce.push(candidate);
      }
    } catch (_) { /* ignore */ }
  }

  async function flushIce() {
    const c = state.call;
    if (!c.pc) return;
    const list = c.pendingIce.splice(0);
    for (const cand of list) {
      try { await c.pc.addIceCandidate(new RTCIceCandidate(cand)); } catch (_) { /* ignore */ }
    }
  }

  /* ---------- استقبال مكالمة ---------- */
  function handleIncomingCall(row) {
    if (!row || row.caller_id === state.user.id) return;
    if (row.status !== 'ringing') return;

    const c = state.call;
    const age = Date.now() - new Date(row.created_at).getTime();
    if (age > 45000) {
      safe(() => state.sb.from('calls').update({ status: 'missed', ended_at: new Date().toISOString() }).eq('id', row.id));
      return;
    }

    if (c.active || c.incoming) {
      safe(() => state.sb.from('calls').update({ status: 'declined', ended_at: new Date().toISOString() }).eq('id', row.id));
      return;
    }

    c.incoming = row;
    c.role = 'callee';
    c.kind = row.kind;
    c.peerId = row.caller_id;
    c.peerName = profileOf(row.caller_id).display_name;

    const av = $('#incomingAvatar');
    av.innerHTML = '';
    av.appendChild(avatarEl(c.peerName, 84, false, profileOf(row.caller_id).avatar_url));
    $('#incomingName').textContent = c.peerName;
    $('#incomingKind').textContent = row.kind === 'video' ? '📹 مكالمة فيديو واردة' : '📞 مكالمة صوتية واردة';
    $('#incomingCall').hidden = false;
    maybeNotify('📞 مكالمة واردة', c.peerName + ' بيكلمك', null);

    startRing();
    clearTimeout(c.ringTimer);
    c.ringTimer = setTimeout(() => {
      if (!c.active && c.incoming && c.incoming.id === row.id) {
        c.incoming = null;
        $('#incomingCall').hidden = true;
        stopRing();
        safe(() => state.sb.from('calls').update({ status: 'missed', ended_at: new Date().toISOString() }).eq('id', row.id));
      }
    }, 45000);
  }

  async function acceptCall() {
    const c = state.call;
    const row = c.incoming;
    if (!row || c.active) return;
    stopRing();
    clearTimeout(c.ringTimer);
    $('#incomingCall').hidden = true;
    c.active = true;
    c.incoming = null;
    c.id = row.id;
    c.demo = state.demo;
    c.state = 'connecting';
    c.startedAt = 0;
    c.muted = false;
    c.camOff = false;

    openCallUI(row.kind, c.peerName, 'جاري الاتصال…', profileOf(row.caller_id).avatar_url);

    if (state.demo) return demoCallConnect(row.kind, c.peerName);

    const ok = await startLocalMedia(row.kind);
    if (!ok) return endCall('المكالمة اتلغت');
    createPC();
    await subscribeCallChannel(row.id, 'callee');

    if (state.sb) {
      safe(() => state.sb.from('calls').update({
        status: 'accepted',
        answered_at: new Date().toISOString()
      }).eq('id', row.id));
    }
    sendCall('accepted', {});

    clearInterval(c.retry);
    let tries = 0;
    c.retry = setInterval(() => {
      if (!c.active || c.pc.remoteDescription) return clearInterval(c.retry);
      if (++tries > 8) return clearInterval(c.retry);
      sendCall('accepted', {});
    }, 2000);
  }

  function declineIncoming() {
    const c = state.call;
    const row = c.incoming;
    stopRing();
    clearTimeout(c.ringTimer);
    $('#incomingCall').hidden = true;
    c.incoming = null;
    if (row && state.sb) {
      safe(() => state.sb.from('calls').update({
        status: 'declined',
        ended_at: new Date().toISOString()
      }).eq('id', row.id));
    }
    toast('اترفضت المكالمة');
  }

  function handleCallUpdate(row) {
    if (!row) return;
    const c = state.call;
    if (c.id !== row.id) return;
    if (row.status === 'declined') closeCall('تم رفض المكالمة');
    else if (row.status === 'ended' || row.status === 'missed') closeCall('انتهت المكالمة');
    else if (row.status === 'accepted' && c.role === 'caller' && c.state === 'ringing') {
      setTimeout(() => beginCallerMedia(), 300);
    }
  }

  /* ---------- إنهاء وتنظيف ---------- */
  function endCall(reason, status = 'ended') {
    const c = state.call;
    if (c.active && c.id && !c.demo) {
      sendCall('hangup', {});
      safe(() => state.sb.from('calls').update({
        status,
        ended_at: new Date().toISOString()
      }).eq('id', c.id));
    }
    closeCall(reason);
  }

  function closeCall(reason) {
    const c = state.call;
    stopRing();
    clearTimeout(c.ringTimer);
    clearInterval(c.retry);
    clearInterval(c.timer);
    c.timer = null;

    if (c.pc) {
      try { c.pc.getSenders().forEach(s => { if (s.track) s.track.stop(); }); } catch (_) {}
      safe(() => c.pc.close());
      c.pc = null;
    }
    if (c.local) {
      c.local.getTracks().forEach(t => t.stop());
      c.local = null;
    }
    if (c.channel && state.sb) {
      const ch = c.channel;
      c.channel = null;
      safe(() => state.sb.removeChannel(ch));
    }

    $('#callOverlay').hidden = true;
    $('#incomingCall').hidden = true;
    $('#callScreen').classList.remove('live');
    const rv = $('#remoteVideo'); if (rv) rv.srcObject = null;
    const ra = $('#remoteAudio'); if (ra) ra.srcObject = null;
    const lv = $('#localVideo'); if (lv) { lv.srcObject = null; lv.hidden = true; }

    const hadCall = c.active || c.id;
    c.active = false;
    c.incoming = null;
    c.id = null;
    c.role = null;
    c.peerId = null;
    c.peerName = '';
    c.state = 'idle';
    c.demo = false;
    c.remote = null;
    c.pendingIce = [];
    c.startedAt = 0;
    c.muted = false;
    c.camOff = false;
    c.mediaStarting = false;

    if (reason && hadCall) toast(reason);
  }

  function toggleMute() {
    const c = state.call;
    c.muted = !c.muted;
    if (c.local) c.local.getAudioTracks().forEach(t => { t.enabled = !c.muted; });
    const btn = $('#callMute');
    btn.classList.toggle('off', c.muted);
    btn.title = c.muted ? 'تشغيل الصوت' : 'كتم الصوت';
    btn.setAttribute('aria-label', btn.title);
  }

  function toggleCam() {
    const c = state.call;
    c.camOff = !c.camOff;
    if (c.local) c.local.getVideoTracks().forEach(t => { t.enabled = !c.camOff; });
    const btn = $('#callCam');
    btn.classList.toggle('off', c.camOff);
    btn.title = c.camOff ? 'تشغيل الكاميرا' : 'إيقاف الكاميرا';
    btn.setAttribute('aria-label', btn.title);
  }

  /* ---------- نغمة الرنين ---------- */
  function startRing() {
    stopRing();
    const c = state.call;
    try { navigator.vibrate && navigator.vibrate([280, 180, 280]); } catch (_) {}
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      c.ctx = ctx;
      safe(() => ctx.resume());
      const beep = () => {
        if (!c.ctx) return;
        const t = ctx.currentTime;
        [[0, 880], [0.42, 660]].forEach(([off, freq]) => {
          const o = ctx.createOscillator();
          const g = ctx.createGain();
          o.type = 'sine';
          o.frequency.value = freq;
          g.gain.setValueAtTime(0.0001, t + off);
          g.gain.exponentialRampToValueAtTime(0.14, t + off + 0.03);
          g.gain.exponentialRampToValueAtTime(0.0001, t + off + 0.34);
          o.connect(g).connect(ctx.destination);
          o.start(t + off);
          o.stop(t + off + 0.36);
        });
      };
      beep();
      c.ringing = true;
      c.ringTimerBeep = setInterval(beep, 1700);
    } catch (_) { /* المتصفح منع الصوت */ }
  }

  function stopRing() {
    const c = state.call;
    if (c.ringTimerBeep) {
      clearInterval(c.ringTimerBeep);
      c.ringTimerBeep = null;
    }
    if (c.ctx) {
      safe(() => c.ctx.close());
      c.ctx = null;
    }
    c.ringing = false;
  }

  /* ---------- وضع المعاينة ---------- */
  function demoCallConnect(kind, name) {
    const c = state.call;
    setCallState('بيرن…');
    setTimeout(() => {
      if (!c.active || c.state === 'live') return;
      c.state = 'live';
      setCallState('متصل');
      startCallTimer();
      if (kind === 'video') {
        const lv = $('#localVideo');
        lv.hidden = true;
      }
      toast('وضع معاينة — المكالمة الحقيقية بعد ربط Supabase', 'ok');
    }, 2000);
  }

  /* ============================================================
     مواقيت الصلاة الخمس + التذكير بالصلاة على النبي ﷺ
     ============================================================ */
  const PRAYERS = [
    { k: 'Fajr', name: 'الفجر', ico: '🌄' },
    { k: 'Dhuhr', name: 'الظهر', ico: '☀️' },
    { k: 'Asr', name: 'العصر', ico: '🌤️' },
    { k: 'Maghrib', name: 'المغرب', ico: '🌇' },
    { k: 'Isha', name: 'العشاء', ico: '🌙' }
  ];

  const ADHAN_VOICES = [
    { id: 'chime', name: 'نغمة هادئة (بدون أذان)', url: '' },
    { id: 'abdulbasit', name: 'الشيخ عبد الباسط عبد الصمد', url: 'https://praytimes.org/audio/sunni/Abdul-Basit.mp3' },
    { id: 'minshawi', name: 'الشيخ محمد صديق المنشاوي', url: 'https://praytimes.org/audio/sunni/Minshawi.mp3' },
    { id: 'makkah', name: 'أذان المسجد الحرام (مكة)', url: 'https://praytimes.org/audio/sunni/Adhan-Makkah.mp3' },
    { id: 'madinah', name: 'أذان المسجد النبوي (المدينة)', url: 'https://praytimes.org/audio/sunni/Adhan-Madinah.mp3' },
    { id: 'egypt', name: 'أذان مصري', url: 'https://praytimes.org/audio/sunni/Adhan-Egypt.mp3' },
    { id: 'hussaini', name: 'الشيخ الحسيني', url: 'https://praytimes.org/audio/sunni/Al-Hussaini.mp3' },
    { id: 'hafez', name: 'الشيخ حافظ', url: 'https://praytimes.org/audio/sunni/Hafez.mp3' }
  ];

  const CITIES = [
    { id: 'cairo', name: 'القاهرة', lat: 30.0444, lng: 31.2357 },
    { id: 'giza', name: 'الجيزة', lat: 30.0131, lng: 31.2089 },
    { id: 'alex', name: 'الإسكندرية', lat: 31.2001, lng: 29.9187 },
    { id: 'mansoura', name: 'المنصورة', lat: 31.0409, lng: 31.3785 },
    { id: 'tanta', name: 'طنطا', lat: 30.7865, lng: 31.0004 },
    { id: 'portsaid', name: 'بورسعيد', lat: 31.2653, lng: 32.3019 },
    { id: 'suez', name: 'السويس', lat: 29.9668, lng: 32.5498 },
    { id: 'ismailia', name: 'الإسماعيلية', lat: 30.5965, lng: 32.2715 },
    { id: 'damietta', name: 'دمياط', lat: 31.4165, lng: 31.8133 },
    { id: 'minya', name: 'المنيا', lat: 28.1099, lng: 30.7503 },
    { id: 'asyut', name: 'أسيوط', lat: 27.1809, lng: 31.1837 },
    { id: 'luxor', name: 'الأقصر', lat: 25.6872, lng: 32.6396 },
    { id: 'aswan', name: 'أسوان', lat: 24.0889, lng: 32.8998 },
    { id: 'sharm', name: 'شرم الشيخ', lat: 27.9158, lng: 34.3299 }
  ];

  const PRAYER_LS = {
    on: 'bassem:prayer:on',
    salawat: 'bassem:prayer:salawat',
    sound: 'bassem:prayer:sound',
    voice: 'bassem:prayer:voice',
    city: 'bassem:prayer:city',
    method: 'bassem:prayer:method',
    geo: 'bassem:prayer:geo',
    cache: 'bassem:prayer:cache'
  };

  let prayerSeq = 0;

  function lsGet(k, def) {
    const v = safe(() => localStorage.getItem(k), null);
    return (v === null || v === undefined) ? def : v;
  }

  function lsSet(k, v) {
    safe(() => localStorage.setItem(k, v));
  }

  function dayStr(d) {
    return d.getFullYear() + '-' +
      String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }

  function atTime(day, hhmm) {
    const [y, m, d] = day.split('-').map(Number);
    const [hh, mm] = String(hhmm || '00:00').split(':').map(Number);
    return new Date(y, m - 1, d, hh || 0, mm || 0, 0, 0).getTime();
  }

  function humanLeft(ms) {
    const mins = Math.max(0, Math.round(ms / 60000));
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    const n = x => x.toLocaleString('ar-EG');
    if (h && m) return `باقي ${n(h)} ساعة و${n(m)} دقيقة`;
    if (h) return `باقي ${n(h)} ساعة`;
    if (mins > 1) return `باقي ${n(mins)} دقيقة`;
    return 'باقي أقل من دقيقة';
  }

  /* ---------- جلب المواقيت ---------- */
  function readPrayerCache() {
    return safe(() => JSON.parse(lsGet(PRAYER_LS.cache, '{}')), {}) || {};
  }

  function writePrayerCache(obj) {
    const keys = Object.keys(obj);
    if (keys.length > 6) keys.slice(0, keys.length - 6).forEach(k => delete obj[k]);
    lsSet(PRAYER_LS.cache, JSON.stringify(obj));
  }

  async function requestTimings(day, city) {
    const [y, m, d] = day.split('-');
    const method = state.prayer.method;
    const q = `latitude=${city.lat}&longitude=${city.lng}&method=${method}&school=0`;
    const url = `https://api.aladhan.com/v1/timings/${d}-${m}-${y}?${q}`;
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const json = await res.json();
    const t = json && json.data && json.data.timings;
    if (!t) throw new Error('bad payload');
    const out = {};
    PRAYERS.forEach(p => { out[p.k] = String(t[p.k] || '').slice(0, 5); });
    return out;
  }

  async function getTimings(day, city) {
    const cache = readPrayerCache();
    const key = `${day}|${city.lat.toFixed(2)},${city.lng.toFixed(2)}|${state.prayer.method}`;
    if (cache[key] && cache[key].times) return cache[key].times;
    const times = await requestTimings(day, city);
    cache[key] = { times, at: Date.now() };
    writePrayerCache(cache);
    return times;
  }

  function resolveCity(id) {
    const p = state.prayer;
    if (id !== 'geo') return Promise.resolve(CITIES.find(c => c.id === id) || CITIES[0]);
    if (p.geo && typeof p.geo.lat === 'number') {
      return Promise.resolve({ id: 'geo', name: 'موقعي الحالي', lat: p.geo.lat, lng: p.geo.lng });
    }
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error('no-geo'));
      navigator.geolocation.getCurrentPosition(
        pos => {
          const g = { lat: pos.coords.latitude, lng: pos.coords.longitude };
          state.prayer.geo = g;
          lsSet(PRAYER_LS.geo, JSON.stringify(g));
          resolve({ id: 'geo', name: 'موقعي الحالي', lat: g.lat, lng: g.lng });
        },
        reject,
        { enableHighAccuracy: false, timeout: 9000, maximumAge: 3600000 }
      );
    });
  }

  async function refreshPrayer() {
    const p = state.prayer;
    const my = ++prayerSeq;
    p.error = '';
    if (!p.enabled) {
      p.next = null;
      renderPrayerModal();
      updatePrayerBtn();
      return;
    }
    p.loading = true;
    renderPrayerModal();

    let city;
    try {
      city = await resolveCity(p.cityId);
    } catch (_) {
      if (my !== prayerSeq) return;
      p.cityId = 'cairo';
      lsSet(PRAYER_LS.city, 'cairo');
      safe(() => { $('#prayerCity').value = 'cairo'; });
      city = CITIES[0];
      toast('تعذر تحديد موقعك — حسبنا بتوقيت القاهرة', 'error');
    }

    try {
      const day = dayStr(new Date());
      const times = await getTimings(day, city);
      if (my !== prayerSeq) return;
      p.cityName = city.name;
      p.times = times;
      p.day = day;
      computeNext();
      p.loading = false;
      renderPrayerModal();
      updatePrayerBtn();

      if (p.next && p.next.tomorrow) {
        const td = dayStr(new Date(Date.now() + 86400000));
        getTimings(td, city).then(t => {
          if (my !== prayerSeq) return;
          p.tomorrow = t;
          p.tomorrowDay = td;
          computeNext();
          renderPrayerModal();
          updatePrayerBtn();
        }).catch(() => {});
      }
    } catch (_) {
      if (my !== prayerSeq) return;
      p.loading = false;
      p.error = 'تعذر جلب المواقيت — اتأكد من الإنترنت وجرّب تاني';
      renderPrayerModal();
    }
  }

  function computeNext() {
    const p = state.prayer;
    p.next = null;
    if (!p.times || !p.day) return;
    const now = Date.now();
    for (const pr of PRAYERS) {
      const ts = atTime(p.day, p.times[pr.k]);
      if (ts > now) {
        p.next = { key: pr.k, name: pr.name, ico: pr.ico, ts, tomorrow: false };
        return;
      }
    }
    const td = dayStr(new Date(now + 86400000));
    const tTimes = (p.tomorrowDay === td && p.tomorrow) ? p.tomorrow : p.times;
    p.next = { key: 'Fajr', name: 'الفجر', ico: '🌄', ts: atTime(td, tTimes.Fajr), tomorrow: true };
  }

  /* ---------- المؤقت ---------- */
  function startPrayerClock() {
    const p = state.prayer;
    clearInterval(p.timer);
    p.timer = setInterval(prayerTick, 15000);
  }

  function prayerTick() {
    const p = state.prayer;
    updatePrayerBtn();
    if (!p.enabled || !p.next) return;
    const now = Date.now();
    if (p.day && dayStr(new Date()) !== p.day) { refreshPrayer(); return; }

    if (now >= p.next.ts) {
      const stale = now - p.next.ts > 10 * 60000;
      const fireKey = p.next.key + '@' + p.next.ts;
      if (!stale && p.fired !== fireKey) {
        p.fired = fireKey;
        firePrayerReminder(p.next.name, p.next.ts);
      }
      computeNext();
      if (p.next && p.next.tomorrow) refreshPrayer();
    }
    if (p.countTimer) updatePrayerCountdown();
  }

  function updatePrayerBtn() {
    const btn = $('#prayerBtn');
    if (!btn) return;
    const p = state.prayer;
    btn.classList.toggle('off', !p.enabled);
    let near = false;
    if (p.enabled && p.next) {
      const left = p.next.ts - Date.now();
      near = left > -60000 && left < 15 * 60000;
    }
    btn.classList.toggle('near', near);
    btn.title = !p.enabled
      ? 'التذكير بالصلوات مقفول'
      : (p.next
        ? `الصلاة الجاية: ${p.next.name} ${timeFmt.format(new Date(p.next.ts))}`
        : 'مواقيت الصلاة والتذكير');
    btn.setAttribute('aria-label', btn.title);
  }

  /* ---------- المودال ---------- */
  function buildCityOptions() {
    const sel = $('#prayerCity');
    if (!sel) return;
    if (!sel.options.length) {
      const geo = el('option', '', '📍 موقعي الحالي (GPS)');
      geo.value = 'geo';
      sel.appendChild(geo);
      CITIES.forEach(c => {
        const o = el('option', '', c.name);
        o.value = c.id;
        sel.appendChild(o);
      });
    }
    sel.value = state.prayer.cityId;
  }

  function buildVoiceOptions() {
    const sel = $('#adhanVoice');
    if (!sel) return;
    if (!sel.options.length) {
      ADHAN_VOICES.forEach(v => {
        const o = el('option', '', v.name);
        o.value = v.id;
        sel.appendChild(o);
      });
    }
    sel.value = state.prayer.voice;
  }

  function renderPrayerModal() {
    const modal = $('#prayerModal');
    if (!modal || modal.hidden) return;
    const p = state.prayer;

    buildCityOptions();
    buildVoiceOptions();
    $('#adhanVoice').value = p.voice;
    $('#adhanVoice').disabled = !p.sound;
    $('#prayerEnabled').checked = p.enabled;
    $('#salawatEnabled').checked = p.salawat;
    $('#prayerSound').checked = p.sound;
    $('#prayerMethod').value = p.method;
    $('#prayerLoading').hidden = !p.loading;
    $('#prayerError').hidden = !p.error;
    $('#prayerError').textContent = p.error || '';

    const list = $('#prayerList');
    list.innerHTML = '';
    if (p.times && p.day) {
      const now = Date.now();
      PRAYERS.forEach(pr => {
        const ts = atTime(p.day, p.times[pr.k]);
        const isNext = p.next && p.next.key === pr.k && !p.next.tomorrow && ts > now;
        const row = el('div', 'prayer-row' + (ts < now ? ' past' : '') + (isNext ? ' next' : ''));
        row.appendChild(el('span', 'pr-ico', pr.ico));
        row.appendChild(el('span', 'pr-name', pr.name));
        row.appendChild(el('span', 'pr-time', timeFmt.format(new Date(ts))));
        list.appendChild(row);
      });
    }

    const nx = $('#prayerNext');
    if (p.next) {
      nx.hidden = false;
      $('#prayerNextName').textContent = p.next.name + (p.next.tomorrow ? ' بكرة' : '');
      $('#prayerNextTime').textContent = timeFmt.format(new Date(p.next.ts));
      updatePrayerCountdown();
    } else {
      nx.hidden = true;
    }
  }

  function updatePrayerCountdown() {
    const p = state.prayer;
    const box = $('#prayerNextCount');
    if (!box) return;
    if (!p.next) { box.textContent = ''; return; }
    box.textContent = humanLeft(p.next.ts - Date.now()) +
      (p.next.tomorrow ? ' (فجر بكرة)' : '');
  }

  function openPrayerModal() {
    const p = state.prayer;
    const modal = $('#prayerModal');
    modal.hidden = false;
    renderPrayerModal();
    if (!p.times) refreshPrayer();
    clearInterval(p.countTimer);
    p.countTimer = setInterval(() => {
      if (modal.hidden) return;
      if (p.day && dayStr(new Date()) !== p.day) { refreshPrayer(); return; }
      updatePrayerCountdown();
      updatePrayerBtn();
    }, 1000);
  }

  function closePrayerModal() {
    $('#prayerModal').hidden = true;
    clearInterval(state.prayer.countTimer);
    state.prayer.countTimer = null;
  }

  /* ---------- التذكير ---------- */
  let chimeCtx = null;

  function ensureAudio() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      chimeCtx = chimeCtx || new AC();
      if (chimeCtx.state === 'suspended') chimeCtx.resume().catch(() => {});
      return chimeCtx;
    } catch (_) {
      return null;
    }
  }

  function unlockAudio() {
    ensureAudio();
    document.removeEventListener('pointerdown', unlockAudio, true);
    document.removeEventListener('keydown', unlockAudio, true);
  }

  /* رنة هادية جميلة: نغمات ناعمة مع صدى طويل وهجوم بطيء */
  function chime() {
    const ctx = ensureAudio();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime + 0.08;

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -28;
      comp.knee.value = 30;
      comp.ratio.value = 2;
      comp.attack.value = 0.03;
      comp.release.value = 0.6;

      const master = ctx.createGain();
      master.gain.value = 0.42;
      master.connect(comp).connect(ctx.destination);

      /* صدى واسع وناعم */
      const delay = ctx.createDelay(2.0);
      delay.delayTime.value = 0.52;
      const fb = ctx.createGain();
      fb.gain.value = 0.22;
      const damp = ctx.createBiquadFilter();
      damp.type = 'lowpass';
      damp.frequency.value = 1400;
      damp.Q.value = 0.4;
      const wet = ctx.createGain();
      wet.gain.value = 0.28;
      delay.connect(damp).connect(fb).connect(delay);
      delay.connect(wet).connect(master);

      const tone = (freq, at, dur, level) => {
        const o1 = ctx.createOscillator();
        const o2 = ctx.createOscillator();
        o1.type = 'sine';
        o1.frequency.value = freq;
        o2.type = 'sine';
        o2.frequency.value = freq * 2.001; // هارمونيك خفيف جدًا

        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, at);
        g.gain.linearRampToValueAtTime(level, at + 0.18);       // هجوم بطيء
        g.gain.exponentialRampToValueAtTime(level * 0.55, at + dur * 0.45);
        g.gain.exponentialRampToValueAtTime(0.0001, at + dur);

        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 2600;
        lp.Q.value = 0.2;

        const g2 = ctx.createGain();
        g2.gain.value = 0.08;

        o1.connect(lp);
        o2.connect(g2).connect(lp);
        lp.connect(g);
        g.connect(master);
        g.connect(delay);

        o1.start(at);
        o2.start(at);
        o1.stop(at + dur + 0.15);
        o2.stop(at + dur + 0.15);
      };

      /* لحن هادي وبسيط: D4 · A4 · F4 · D4 (إحساس سكينة) */
      const notes = [
        { f: 293.66, at: 0.00, dur: 4.8, lvl: 0.055 },
        { f: 440.00, at: 0.95, dur: 4.4, lvl: 0.042 },
        { f: 349.23, at: 1.95, dur: 4.2, lvl: 0.038 },
        { f: 293.66, at: 3.10, dur: 5.2, lvl: 0.032 }
      ];
      notes.forEach(n => tone(n.f, t0 + n.at, n.dur, n.lvl));

      /* وسادة هواء دافئة تحت النغمات */
      [146.83, 220.0].forEach((f, i) => {
        const o = ctx.createOscillator();
        o.type = 'sine';
        o.frequency.value = f;
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 520;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.linearRampToValueAtTime(0.018 - i * 0.005, t0 + 1.4);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + 6.4);
        o.connect(lp).connect(g).connect(master);
        o.start(t0);
        o.stop(t0 + 6.6);
      });
    } catch (_) { /* المتصفح منع الصوت */ }
  }

  function stopAdhan() {
    const p = state.prayer;
    if (p.audio) {
      const a = p.audio;
      p.audio = null;
      try { a.pause(); a.currentTime = 0; } catch (_) {}
    }
  }

  function playReminderSound() {
    const p = state.prayer;
    stopAdhan();
    if (!p.sound) return;
    const v = ADHAN_VOICES.find(x => x.id === p.voice);
    if (!v || !v.url) { chime(); return; }
    try {
      const a = new Audio(v.url);
      p.audio = a;
      a.addEventListener('ended', () => { if (p.audio === a) p.audio = null; }, { once: true });
      const pr = a.play();
      if (pr && pr.catch) {
        pr.catch(() => {
          if (p.audio === a) p.audio = null;
          if (p.sound) chime();
        });
      }
    } catch (_) {
      chime();
    }
  }

  function hidePrayerReminder() {
    const modal = $('#prayerReminder');
    if (modal) modal.hidden = true;
    stopAdhan();
  }

  function firePrayerReminder(name, ts) {
    if ($('#appView').hidden) return;
    const timeLabel = timeFmt.format(new Date(ts));

    if (state.call.active) {
      toast(`🕌 حان الآن وقت صلاة ${name}`);
      return;
    }

    const away = document.hidden;
    if (away) {
      if (notifyAllowed()) {
        pushSystemNotification(`🕌 حان وقت صلاة ${name}`, {
          body: 'الله أكبر — ' + timeLabel,
          icon: 'icon-192.png',
          badge: 'icon-192.png',
          tag: 'prayer-' + name,
          renotify: true,
          data: { url: './' }
        });
      }
      return;
    }

    $('#prName').textContent = name;
    $('#prTime').textContent = timeLabel;
    $('#prayerReminder').hidden = false;
    playReminderSound();
  }

  function showSalawatCard() {
    const card = $('#salawatCard');
    if (!card) return;
    card.hidden = false;
    card.style.animation = 'none';
    void card.offsetWidth;
    card.style.animation = '';
    clearTimeout(state.prayer.salawatHide);
    state.prayer.salawatHide = setTimeout(() => { card.hidden = true; }, 22000);
  }

  function hideSalawatCard() {
    clearTimeout(state.prayer.salawatHide);
    state.prayer.salawatHide = null;
    const card = $('#salawatCard');
    if (card) card.hidden = true;
  }

  function showSalawat() {
    const p = state.prayer;
    if (!p.salawat) return;
    const away = document.hidden;
    if (away) {
      if (notifyAllowed()) {
        pushSystemNotification('ﷺ صلّي على النبي', {
          body: 'اللهم صلِّ وسلِّم على نبينا محمد',
          icon: 'icon-192.png',
          badge: 'icon-192.png',
          tag: 'salawat',
          renotify: true,
          data: { url: './' }
        });
      }
      return;
    }
    if ($('#appView').hidden) return;
    showSalawatCard();
  }

  function startSalawatClock() {
    const p = state.prayer;
    clearInterval(p.salawatTimer);
    p.salawatTimer = null;
    if (!p.salawat) return;
    p.salawatTimer = setInterval(showSalawat, 10 * 60 * 1000);
  }

  /* ---------- التهيئة ---------- */
  function initPrayer() {
    const p = state.prayer;
    p.enabled = lsGet(PRAYER_LS.on, '1') !== '0';
    p.salawat = lsGet(PRAYER_LS.salawat, '1') !== '0';
    p.sound = lsGet(PRAYER_LS.sound, '1') !== '0';
    p.voice = lsGet(PRAYER_LS.voice, 'chime');
    if (!ADHAN_VOICES.some(v => v.id === p.voice)) p.voice = 'chime';
    p.cityId = lsGet(PRAYER_LS.city, 'cairo');
    p.method = lsGet(PRAYER_LS.method, '5');
    p.geo = safe(() => JSON.parse(lsGet(PRAYER_LS.geo, 'null')), null);

    buildCityOptions();
    buildVoiceOptions();
    $('#prayerMethod').value = p.method;
    $('#prayerEnabled').checked = p.enabled;
    $('#salawatEnabled').checked = p.salawat;
    $('#prayerSound').checked = p.sound;

    refreshPrayer();
    startPrayerClock();
    startSalawatClock();
    updatePrayerBtn();

    document.addEventListener('pointerdown', unlockAudio, true);
    document.addEventListener('keydown', unlockAudio, true);

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      if (p.day && dayStr(new Date()) !== p.day) refreshPrayer();
      else prayerTick();
    });
  }

  /* ============================================================
     وضع المعاينة (index.html?demo)
     ============================================================ */
  const DEMO = { messages: {}, stories: [] };

  function demoStoryArt(a, b, emoji) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="1280">
      <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/>
      </linearGradient></defs>
      <rect width="720" height="1280" fill="url(#g)"/>
      <text x="360" y="620" font-size="220" text-anchor="middle">${emoji}</text>
      <text x="360" y="800" font-size="46" fill="rgba(255,255,255,.9)" text-anchor="middle" font-family="Arial">BASSEM</text>
    </svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  function startDemo() {
    state.demo = true;
    const now = Date.now();
    const users = [
      { id: 'demo-me', display_name: 'باسم أحمد', username: 'bassem', avatar_url: null, location: 'القاهرة، مصر', show_last_seen: true, last_seen_at: new Date(now).toISOString() },
      { id: 'demo-1', display_name: 'سارة محمود', username: 'sara_m', avatar_url: null, location: 'الإسكندرية، مصر', show_last_seen: true, last_seen_at: new Date(now - 5 * 60000).toISOString() },
      { id: 'demo-2', display_name: 'كريم يوسف', username: 'karim', avatar_url: null, location: 'الجيزة، مصر', show_last_seen: true, last_seen_at: new Date(now - 2 * 3600000).toISOString() },
      { id: 'demo-3', display_name: 'نور الدين', username: 'nour', avatar_url: null, location: 'المنصورة، مصر', show_last_seen: true, last_seen_at: new Date(now - 26 * 3600000).toISOString() },
      { id: 'demo-4', display_name: 'منى حسن', username: 'mona', avatar_url: null, location: 'طنطا، مصر', show_last_seen: true, last_seen_at: new Date(now - 40 * 60000).toISOString() }
    ];
    users.forEach(u => state.profiles.set(u.id, u));
    state.user = { id: 'demo-me' };
    state.profile = users[0];
    state.presence = new Map([['demo-1', { name: 'سارة محمود', user_id: 'demo-1' }]]);
    state.requests = [
      { id: 'demo-req1', from_user: 'demo-3', to_user: 'demo-me', status: 'pending', created_at: new Date(now - 8 * 60000).toISOString() }
    ];

    state.convs = [
      {
        id: 'demo-c1', is_group: false, title: null, created_at: new Date(now - 86400000 * 2).toISOString(),
        members: ['demo-me', 'demo-1'], lastReadAt: new Date(now).toISOString(),
        preview: 'هبعتهولك حالاً 😄', lastAt: new Date(now - 60000 * 3).toISOString(), unread: 2
      },
      {
        id: 'demo-c2', is_group: false, title: null, created_at: new Date(now - 86400000 * 6).toISOString(),
        members: ['demo-me', 'demo-2'], lastReadAt: new Date(now).toISOString(),
        preview: 'تمام، نتقابل بكرة', lastAt: new Date(now - 3600000 * 5).toISOString(), unread: 0
      },
      {
        id: 'demo-c3', is_group: true, title: 'أصحاب الشغل', created_at: new Date(now - 86400000 * 12).toISOString(),
        members: ['demo-me', 'demo-1', 'demo-2', 'demo-3'], lastReadAt: new Date(now).toISOString(),
        preview: 'نور: الاجتماع الساعة ٧', lastAt: new Date(now - 86400000).toISOString(), unread: 0
      }
    ];

    DEMO.messages['demo-c1'] = [
      { id: 'd1', conversation_id: 'demo-c1', sender_id: 'demo-1', body: 'إزيك يا باسم! عملت الموقع؟', created_at: new Date(now - 3600000 * 2).toISOString() },
      { id: 'd2', conversation_id: 'demo-c1', sender_id: 'demo-me', body: 'أهلاً سارة 👋 أيوه خلصته وطالع شكله حلو جدًا', created_at: new Date(now - 3600000 * 1.6).toISOString() },
      { id: 'd3', conversation_id: 'demo-c1', sender_id: 'demo-1', body: 'ما شاء الله! ابعتلي اللينك لما يخلص', created_at: new Date(now - 3600000).toISOString() },
      { id: 'd4', conversation_id: 'demo-c1', sender_id: 'demo-me', body: 'أكيد، هبعتهولك حالاً 😄', created_at: new Date(now - 60000 * 3).toISOString() }
    ];
    DEMO.messages['demo-c2'] = [
      { id: 'd5', conversation_id: 'demo-c2', sender_id: 'demo-2', body: 'فاكر ميعادنا بكرة؟', created_at: new Date(now - 3600000 * 6).toISOString() },
      { id: 'd6', conversation_id: 'demo-c2', sender_id: 'demo-me', body: 'تمام، نتقابل بكرة', created_at: new Date(now - 3600000 * 5).toISOString() }
    ];
    DEMO.messages['demo-c3'] = [
      { id: 'd7', conversation_id: 'demo-c3', sender_id: 'demo-3', body: 'الاجتماع الساعة ٧', created_at: new Date(now - 86400000 - 60000).toISOString() },
      { id: 'd8', conversation_id: 'demo-c3', sender_id: 'demo-me', body: 'وصلني 👍', created_at: new Date(now - 86400000).toISOString() }
    ];

    DEMO.stories = [
      {
        id: 'ds1', user_id: 'demo-1', media_type: 'image',
        media_url: demoStoryArt('#7c5cff', '#22d3ee', '🌅'),
        caption: 'صباح الخير من الإسكندرية ☀️',
        created_at: new Date(now - 3600000 * 2).toISOString()
      },
      {
        id: 'ds2', user_id: 'demo-1', media_type: 'image',
        media_url: demoStoryArt('#f472b6', '#7c3aed', '✨'),
        caption: '',
        created_at: new Date(now - 3600000).toISOString()
      },
      {
        id: 'ds3', user_id: 'demo-2', media_type: 'image',
        media_url: demoStoryArt('#34d399', '#0369a1', '⚽'),
        caption: 'الماتش النهاردة 🔥',
        created_at: new Date(now - 6000000).toISOString()
      }
    ];
    state.stories = DEMO.stories.slice();
    state.storyViews = new Set(['ds3']);

    const t = new Date();
    const tStr = t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
    const y = new Date(Date.now() - 86400000);
    const yStr = y.getFullYear() + '-' + String(y.getMonth() + 1).padStart(2, '0') + '-' + String(y.getDate()).padStart(2, '0');
    state.streaks = new Map([
      ['demo-c1', { days: 9, lastDay: tStr }],
      ['demo-c2', { days: 3, lastDay: yStr }]
    ]);

    show('app');
    renderMe();
    renderConvs();
    updateTitleCount();
    buildStoryGroups();
    openConv('demo-c1');
  }

  function demoReply() {
    const c = state.convs.find(x => x.id === state.activeId);
    if (!c) return;
    const other = otherMember(c);
    if (!other) return;
    const p = profileOf(other);
    const replies = ['تمام يا باسم 👌', 'شكل التطبيق حلو جدًا!', 'ماشي، هرد عليك حالاً', '😂😂', 'تسلم يا صاحبي ❤️'];
    setTimeout(() => showTyping(p.display_name), 500);
    setTimeout(() => {
      $('#typingBar').hidden = true;
      const arr = DEMO.messages[state.activeId] = DEMO.messages[state.activeId] || [];
      const msg = {
        id: 'r' + Date.now(),
        conversation_id: state.activeId,
        sender_id: other,
        body: replies[Math.floor(Math.random() * replies.length)],
        created_at: new Date().toISOString()
      };
      arr.push(msg);
      state.messages = arr;
      renderMessages(); scrollBottom(true);
      updateConvFromMessage(msg);
    }, 1900);
  }

  /* نهاية الملف */
})();
