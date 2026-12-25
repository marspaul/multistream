(() => {
  'use strict';
  const HOST = location.hostname || 'localhost';
  const $ = (s) => document.querySelector(s);
  const stage = $('#stage'), emptyEl = $('#empty');

  // ---------- storage helpers (never let storage errors break the page) ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem('ms.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('ms.' + k, JSON.stringify(v)); } catch {} },
  };

  // ---------- state ----------
  const state = {
    streams: [],                     // [{type:'tw'|'yt'|'ytc'|'kick', id}]
    grid: store.get('grid', 3),
    focus: null,                     // key of focused tile
    audio: new Set(),                // keys of tiles with sound on (several allowed)
    chatOpen: store.get('chatOpen', true),
    mixerOpen: store.get('mixerOpen', false),    // volume panel above the chat
    listOpen: store.get('listOpen', false),      // Twitch channel list on the left
    hideThumbs: store.get('hideThumbs', false),  // in focus mode: hide the thumbnail row
    chatKey: store.get('chatKey', null),
    master: store.get('master', 100),             // overall volume in %, scales every channel's own volume
    shared: false,                   // showing a list from a link that differs from the saved one
  };
  const tiles = new Map();           // key -> tile object
  const keyOf = (s) => s.type + ':' + s.id;
  window.__ms = { state, tiles };    // for debugging in DevTools

  // channel hotkeys and their colors (index = position in the list)
  const KEYS = '123456789abcdefghijklmnopqrstuvwxyz';
  const COLORS = ['#e5484d', '#f76b15', '#d6a10d', '#46a758', '#12a594', '#0090ff', '#6e56cf', '#d6409f',
                  '#a18072', '#3e63dd', '#8e4ec6', '#29a383', '#e54666', '#ad7f58', '#5b5bd6', '#978365'];
  const SPEAKER = '<path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor"/>';
  const ICON_ON = `<svg class="ico" viewBox="0 0 24 24">${SPEAKER}<path d="M16 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`;
  const ICON_OFF = `<svg class="ico" viewBox="0 0 24 24">${SPEAKER}<g class="slash" fill="none" stroke-width="2.4"><circle cx="12" cy="12" r="10"/><line x1="5" y1="5" x2="19" y2="19"/></g></svg>`;

  // ---------- parsing ----------
  const TW_RE = /^[a-z0-9_]{2,25}$/i;
  const YT_ID_RE = /^[\w-]{11}$/;
  const UC_RE = /^UC[\w-]{22}$/;
  const KICK_RE = /^[a-z0-9_-]{2,40}$/i;

  function parseToken(raw) {
    let t = raw.trim();
    if (!t) return null;
    let m;
    if ((m = t.match(/^(tw|twitch):(.+)$/i))) return TW_RE.test(m[2]) ? { type: 'tw', id: m[2].toLowerCase() } : { error: raw };
    if ((m = t.match(/^kick:(.+)$/i))) return KICK_RE.test(m[1]) ? { type: 'kick', id: m[1].toLowerCase() } : { error: raw };
    if ((m = t.match(/^ytc:(.+)$/i))) return UC_RE.test(m[1]) ? { type: 'ytc', id: m[1] } : { error: raw };
    if ((m = t.match(/^(yt|youtube):(.+)$/i))) {
      if (UC_RE.test(m[2])) return { type: 'ytc', id: m[2] };
      return YT_ID_RE.test(m[2]) ? { type: 'yt', id: m[2] } : { error: raw };
    }
    const looksUrl = /^https?:\/\//i.test(t) || /^(www\.|m\.)?(twitch\.tv|youtube\.com|youtu\.be|kick\.com)\//i.test(t);
    if (looksUrl) {
      let u;
      try { u = new URL(/^https?:/i.test(t) ? t : 'https://' + t); } catch { return { error: raw }; }
      const host = u.hostname.replace(/^(www|m|music)\./, '');
      const seg = u.pathname.split('/').filter(Boolean);
      if (host === 'twitch.tv') {
        let ch = seg[0] === 'popout' || seg[0] === 'embed' ? seg[1] : seg[0];
        return ch && TW_RE.test(ch) && !['videos', 'directory', 'clip'].includes(ch) ? { type: 'tw', id: ch.toLowerCase() } : { error: raw };
      }
      if (host === 'kick.com' || host === 'player.kick.com') {
        const ch = seg[0] === 'popout' ? seg[1] : seg[0];
        return ch && KICK_RE.test(ch) && !['browse', 'category', 'categories', 'following', 'video', 'clips'].includes(ch) ? { type: 'kick', id: ch.toLowerCase() } : { error: raw };
      }
      if (host === 'youtu.be') return seg[0] && YT_ID_RE.test(seg[0]) ? { type: 'yt', id: seg[0] } : { error: raw };
      if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
        const v = u.searchParams.get('v');
        if (v && YT_ID_RE.test(v)) return { type: 'yt', id: v };
        if (['live', 'shorts', 'embed', 'v'].includes(seg[0]) && seg[1] && YT_ID_RE.test(seg[1])) return { type: 'yt', id: seg[1] };
        if (seg[0] === 'embed' && seg[1] === 'live_stream') {
          const c = u.searchParams.get('channel'); if (c && UC_RE.test(c)) return { type: 'ytc', id: c };
        }
        if (seg[0] === 'channel' && seg[1] && UC_RE.test(seg[1])) return { type: 'ytc', id: seg[1] };
        if (seg[0] && seg[0].startsWith('@')) return { error: raw, why: '@帳號網址無法直接嵌入，請貼直播影片網址，或頻道 ID（UC 開頭）' };
      }
      return { error: raw };
    }
    if (UC_RE.test(t)) return { type: 'ytc', id: t };
    if (TW_RE.test(t)) return { type: 'tw', id: t.toLowerCase() };   // bare names default to Twitch
    return { error: raw };
  }

  function parseList(text) {
    const out = [], errs = [], seen = new Set();
    for (const tok of text.split(/[\s,]+/)) {
      if (!tok || tok.startsWith('#')) continue;
      const r = parseToken(tok);
      if (!r) continue;
      if (r.error) { errs.push(r.why ? `${r.error}：${r.why}` : `看不懂：${r.error}`); continue; }
      const k = keyOf(r);
      if (!seen.has(k)) { seen.add(k); out.push(r); }
    }
    return { out, errs };
  }

  const toLine = (s) => s.type === 'tw' ? `https://www.twitch.tv/${s.id}` : s.type === 'kick' ? `https://kick.com/${s.id}`
    : s.type === 'yt' ? `https://youtu.be/${s.id}` : `https://www.youtube.com/channel/${s.id}`;

  // ---------- script loaders ----------
  let twReady = null, ytReady = null;
  function loadScript(src) {
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src; s.onload = res; s.onerror = () => { s.remove(); rej(new Error(src)); };
      document.head.appendChild(s);
    });
  }
  // a failed load is forgotten, so ↻ can try again
  function loadTwitch() {
    return twReady ||= loadScript('https://player.twitch.tv/js/embed/v1.js').then(() => window.Twitch)
      .catch((e) => { twReady = null; throw e; });
  }
  function loadYouTube() {
    return ytReady ||= new Promise((res, rej) => {
      window.onYouTubeIframeAPIReady = () => res(window.YT);
      loadScript('https://www.youtube.com/iframe_api').catch(rej);
    }).catch((e) => { ytReady = null; throw e; });
  }

  // ---------- Twitch quality ----------
  const GRID_HEIGHT = 480;            // quality for non-focused Twitch tiles
  const DEFAULT_VOLUME = 20;          // default volume (%) for YouTube and Twitch when unmuted
  function twQualityList(p) {
    let qs = [];
    try { qs = p.getQualities() || []; } catch {}
    return qs.map((q) => typeof q === 'string'
      ? { value: q, name: q, h: parseInt(q, 10) || 0 }
      : { value: q.group || q.name, name: q.name || q.group, h: q.height || parseInt(q.name, 10) || 0 });
  }
  function applyTwQuality(tile) {
    const p = tile.player; if (!p) return false;
    const qs = twQualityList(p); if (!qs.length) return false;
    let pick;
    if (tile.wantHigh) {
      pick = qs.find((q) => /auto/i.test(q.value)) || qs.slice().sort((a, b) => b.h - a.h)[0];
    } else {
      const sized = qs.filter((q) => q.h > 0);
      pick = sized.find((q) => q.h === GRID_HEIGHT) || sized.sort((a, b) => Math.abs(a.h - GRID_HEIGHT) - Math.abs(b.h - GRID_HEIGHT))[0];
    }
    if (!pick) return false;
    try { if (p.getQuality() === pick.value) return true; p.setQuality(pick.value); } catch {}
    return false;                     // not confirmed yet: watch() checks again
  }
  // Set the quality once per player / size change, then leave it alone so a manual choice in the player sticks.
  function resetTwQuality(tile) { tile.qTries = 10; }
  // Never during an ad: changing the quality then freezes the ad for good. Twitch has no ad event, but an ad
  // reports no broadcaster latency and a duration of 0, unlike the live stream (measured).
  function showsAd(tile) {
    try { return !(tile.player.getPlaybackStats().hlsLatencyBroadcaster > 0) || tile.player.getDuration() === 0; } catch { return true; }
  }
  function settleTwQuality(tile) {
    tile.livePolls = showsAd(tile) ? 0 : (tile.livePolls || 0) + 1;
    if (tile.qTries > 0 && tile.livePolls >= 2) tile.qTries = applyTwQuality(tile) ? 0 : tile.qTries - 1;
  }

  // ---------- tiles ----------
  let uid = 0;
  function createTile(s) {
    const key = keyOf(s);
    const el = document.createElement('div');
    el.className = 'tile';
    el.dataset.type = s.type;
    el.dataset.key = key;
    el.innerHTML = `
      <div class="bar">
        <span class="name" title="放大 / 縮小"></span>
        <button class="b-focus" title="放大">⤢</button>
        <button class="b-mute" title="開／關這台聲音">${ICON_OFF}</button>
        <button class="b-chat" title="看這台聊天室">💬</button>
        <button class="b-reload" title="重新載入這一格（卡住時用；可能會再播一次開台廣告）">↻</button>
        <button class="b-swap" title="替換成別的頻道">⇄</button>
        <button class="b-del" title="移除">✕</button>
      </div>
      <div class="catcher" title="點一下放大"></div>
      <div class="small-hint">格子太小，Twitch 停播了</div>
      <div class="offline-cta"><span></span><button class="btn on">⇄ 替換頻道</button></div>
      <form class="swap" hidden>
        <input placeholder="貼上新的 Twitch / YouTube / Kick 網址，Enter 替換" spellcheck="false">
        <button class="btn on">替換</button>
        <button type="button" class="btn s-cancel">取消</button>
        <div class="swap-err"></div>
      </form>
      <span class="kchip" title="按鍵盤這個鍵放大"></span>
      <div class="player"></div>`;
    const kc = el.querySelector('.kchip');
    kc.onclick = () => { if (!justDragged()) toggleFocus(key); };
    kc.addEventListener('pointerdown', (e) => startChipDrag(e, key));
    const tile = { key, s, el, player: null, label: s.id, wantHigh: false, want: true, liveVideoId: s.type === 'yt' ? s.id : null };
    tiles.set(key, tile);
    setLabel(tile, tile.label);

    el.querySelector('.name').onclick = () => toggleFocus(key);
    el.querySelector('.catcher').onclick = () => setFocus(key);
    el.querySelector('.b-focus').onclick = () => toggleFocus(key);
    el.querySelector('.b-mute').onclick = () => toggleAudio(key);
    el.querySelector('.b-chat').onclick = () => { state.chatOpen = true; selectChat(key); syncChatPanel(); };
    el.querySelector('.b-del').onclick = () => removeStream(key);
    el.querySelector('.b-swap').onclick = () => openSwap(tile);
    el.querySelector('.b-reload').onclick = () => reloadTile(tile);
    el.querySelector('.offline-cta button').onclick = () => openSwap(tile);
    const form = el.querySelector('.swap'), input = form.querySelector('input');
    form.onsubmit = (e) => { e.preventDefault(); submitSwap(tile); };
    const close = () => { form.hidden = true; guardPlayback(); };
    form.querySelector('.s-cancel').onclick = close;
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });

    stage.appendChild(el);

    mount(tile);
    return tile;
  }

  function mount(tile) {
    tile.want = true;                 // should be playing (false once the user pauses it)
    tile.ytFailed = false;
    setOffline(tile, '');
    if (tile.s.type === 'tw') mountTwitch(tile);
    else if (tile.s.type === 'kick') mountKick(tile);
    else mountYouTube(tile);
  }
  // put a new player element in place of the old one, then let the old player clean up its listeners
  function replacePlayer(tile, node) {
    const old = tile.player;
    node.classList.add('player');
    node.id = 'p' + (++uid);
    tile.player = null;
    tile.volApplied = null;
    tile.el.querySelector('.player').replaceWith(node);
    try { old && old.destroy(); } catch {}
  }
  function setOffline(tile, why) {
    tile.el.classList.toggle('offline', !!why);
    if (why) tile.el.querySelector('.offline-cta span').textContent = why;
  }

  // Kick has no player API: sound is a URL parameter, so turning it on or off reloads the iframe
  function mountKick(tile) {
    const f = document.createElement('iframe');
    tile.kickSound = state.audio.has(tile.key);
    f.src = `https://player.kick.com/${tile.s.id}?autoplay=true&muted=${!tile.kickSound}`;
    f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    f.allowFullscreen = true;
    replacePlayer(tile, f);
    syncMute(tile);
  }

  // (re)build the YouTube player: we create the iframe ourselves (works for both a video id and a
  // channel's live stream), then attach the IFrame API to it
  function mountYouTube(tile) {
    const s = tile.s;
    const f = document.createElement('iframe');
    const base = s.type === 'yt' ? `https://www.youtube.com/embed/${s.id}` : `https://www.youtube.com/embed/live_stream`;
    const q = new URLSearchParams({ autoplay: '1', mute: '1', playsinline: '1', enablejsapi: '1', rel: '0', origin: location.origin });
    if (s.type === 'ytc') q.set('channel', s.id);
    if (tile.resumeAt) { q.set('start', tile.resumeAt); tile.resumeAt = 0; }
    f.src = `${base}?${q}`;
    f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    f.allowFullscreen = true;
    replacePlayer(tile, f);
    loadYouTube().then((YT) => {
      if (!tiles.has(tile.key) || !f.isConnected) return;
      tile.player = new YT.Player(f.id, { events: {
        onReady: () => { syncMute(tile); refreshYtInfo(tile); },
        onStateChange: (e) => {
          refreshYtInfo(tile);
          if (e.data === YT.PlayerState.ENDED) setOffline(tile, '已結束');
          else if (e.data === YT.PlayerState.PLAYING) setOffline(tile, '');
        },
        onError: (e) => onYtError(tile, f, e.data),
      } });
    }).catch(() => {});               // the plain iframe still plays, only our controls are missing
  }

  // Error 5 = the player itself broke down, sometimes in the middle of a video: reload it once by ourselves and
  // carry on from the same spot. If that doesn't last 3 minutes, leave it to the user. Other errors are final.
  function onYtError(tile, frame, code) {
    if (!frame.isConnected) return;
    if (code !== 5) { setOffline(tile, [101, 150, 153].includes(code) ? '這部影片不能嵌入播放' : '無法播放'); return; }
    // the next (re)load starts here; live streams just rejoin the live edge
    try { if (!tile.player.getVideoData().isLive) tile.resumeAt = Math.floor(tile.player.getCurrentTime()) || 0; } catch {}
    const now = Date.now();
    if (now - (tile.lastYtRetry || 0) < 180000) { tile.ytFailed = true; setOffline(tile, '播放出錯，按 ↻ 重試'); return; }
    tile.lastYtRetry = now;
    setOffline(tile, '播放出錯，自動重新載入中…');
    setTimeout(() => { if (frame.isConnected) mount(tile); }, 2000);
  }

  // manual "reload just this tile" (e.g. stuck on an ad screen); may show a pre-roll ad again
  function reloadTile(tile) {
    guardPlayback();
    mount(tile);
    toast(`重新載入「${tile.label}」`);
  }

  // (re)build the Twitch player inside the tile. Only the inner player is replaced; the tile itself never moves.
  function mountTwitch(tile) {
    const host = document.createElement('div');
    replacePlayer(tile, host);
    tile.started = false;             // has this player ever been seen playing?
    resetTwQuality(tile);
    loadTwitch().then((Twitch) => {
      if (!tiles.has(tile.key) || !host.isConnected) return;
      const p = new Twitch.Player(host.id, { channel: tile.s.id, parent: [HOST], width: '100%', height: '100%', autoplay: true, muted: true });
      tile.player = p;
      p.addEventListener(Twitch.Player.READY, () => { syncMute(tile); guardPlayback(); });
      p.addEventListener(Twitch.Player.OFFLINE, () => setOffline(tile, '已離線'));
      p.addEventListener(Twitch.Player.ONLINE, () => setOffline(tile, ''));
      p.addEventListener(Twitch.Player.PLAYBACK_BLOCKED, () => onPlaybackBlocked(tile));
    }).catch(() => { host.textContent = 'Twitch 播放器載入失敗，按 ↻ 重試'; });
  }

  function refreshYtInfo(tile) {
    let d; try { d = tile.player.getVideoData && tile.player.getVideoData(); } catch {}
    if (!d) return;
    if (d.video_id && tile.liveVideoId !== d.video_id) { tile.liveVideoId = d.video_id; if (state.chatKey === tile.key) loadChat(); }
    const name = d.author || d.title;
    if (name && name !== tile.label) setLabel(tile, name, d.title);
  }

  function setLabel(tile, text, title) {
    tile.label = text;
    const n = tile.el.querySelector('.name');
    n.textContent = text; n.title = (title ? title + '\n' : '') + '點名稱：放大 / 縮小';
    renderChatTabs();
  }

  function destroyTile(key) {
    const t = tiles.get(key); if (!t) return;
    try { t.player && t.player.destroy && t.player.destroy(); } catch {}
    t.el.remove();
    tiles.delete(key);
  }

  // ---------- volume (each channel remembers its own; the toolbar slider scales all of them) ----------
  const volumes = store.get('volumes', {}) || {};
  const baseVolume = (key) => (Number.isFinite(volumes[key]) ? volumes[key] : DEFAULT_VOLUME);
  function applyVolume(t) {
    const v = Math.min(100, Math.round(baseVolume(t.key) * state.master / 100));
    try { t.player.setVolume(t.s.type === 'tw' ? v / 100 : v); t.volApplied = v; t.volAt = Date.now(); } catch {}
  }
  // the user moved the volume slider inside a player: remember it for that channel
  function learnVolume(t) {
    if (!state.audio.has(t.key) || t.volApplied == null || !state.master || Date.now() - t.volAt < 4000) return;
    if (playState(t) !== 'playing') return;        // Twitch reports stale values while stopped or muted
    let v; try { v = t.s.type === 'tw' ? (t.player.getMuted() ? 0 : t.player.getVolume() * 100) : (t.player.isMuted() ? 0 : t.player.getVolume()); } catch { return; }
    if (!(v >= 3) || Math.abs(v - t.volApplied) < 2) return;
    t.volApplied = v;
    volumes[t.key] = Math.min(100, Math.round(v * 100 / state.master));
    store.set('volumes', volumes);
    updateMix(t);
  }

  // ---------- audio ----------
  function syncMute(tile) {
    const on = state.audio.has(tile.key), p = tile.player;
    tile.el.classList.toggle('audio', on);
    tile.el.querySelector('.b-mute').innerHTML = on ? ICON_ON : ICON_OFF;
    updateMix(tile);
    if (tile.s.type === 'kick') { if (tile.kickSound !== on) mountKick(tile); return; }
    if (!p) return;
    try {
      if (tile.s.type === 'tw') { p.setMuted(!on); if (on) { applyVolume(tile); p.play(); } }
      else if (p.mute) { if (on) { p.unMute(); applyVolume(tile); p.playVideo(); } else p.mute(); }
    } catch {}
  }
  function soloAudio(key) { tiles.forEach(learnVolume); guardPlayback(); state.audio = new Set(key ? [key] : []); tiles.forEach(syncMute); }
  function toggleAudio(key) {
    tiles.forEach(learnVolume);
    guardPlayback();
    state.audio.has(key) ? state.audio.delete(key) : state.audio.add(key);
    const t = tiles.get(key); if (t) syncMute(t);
  }

  // ---------- volume panel: one row per loaded channel ----------
  function renderMixer() {
    const box = $('#mixList'); box.innerHTML = '';
    if (!state.mixerOpen) return;
    visibleStreams().forEach((s, i) => {
      const t = tiles.get(keyOf(s)); if (!t) return;
      const row = document.createElement('div'), name = document.createElement('span'), mute = document.createElement('button');
      row.className = 'mix'; row.dataset.key = t.key;
      name.className = 'name'; name.textContent = name.title = t.label;
      mute.title = '開／關這台聲音'; mute.onclick = () => toggleAudio(t.key);
      row.append(chip(i), name, mute);
      if (s.type === 'kick') {
        const only = document.createElement('span');
        only.className = 'only'; only.textContent = '音量在播放器裡調';
        row.append(only);
      } else {
        const range = document.createElement('input');
        range.type = 'range'; range.min = 1; range.max = 100;
        range.setAttribute('aria-label', `${t.label} 音量`);
        range.oninput = () => setChannelVolume(t, +range.value);
        range.onchange = () => range.blur();       // give the number keys back to the channels
        row.append(range, document.createElement('output'));
      }
      box.appendChild(row);
      updateMix(t);
    });
  }
  function updateMix(t) {
    const row = $(`#mixList .mix[data-key="${CSS.escape(t.key)}"]`); if (!row) return;
    const on = state.audio.has(t.key), range = row.querySelector('input');
    row.classList.toggle('on', on);
    row.querySelector('button').innerHTML = on ? ICON_ON : ICON_OFF;
    if (range) { range.value = baseVolume(t.key); row.querySelector('output').textContent = baseVolume(t.key) + '%'; }
  }
  // moving a channel's slider also turns its sound on
  function setChannelVolume(t, v) {
    volumes[t.key] = v; store.set('volumes', volumes);
    if (state.audio.has(t.key)) applyVolume(t); else toggleAudio(t.key);
    updateMix(t);
  }

  // ---------- keep streams playing ----------
  // Twitch stops a player that gets smaller than about 300×150 (measured; its docs ask for 400×300) or, in Chromium,
  // that is covered by anything on the page. play() does nothing until that is over. So: avoid both, resume afterwards.
  const MIN_W = 300, MIN_H = 150;
  function fits(t) {
    if (t.s.type !== 'tw') return true;
    const v = t.el.querySelector('.player');
    return v.offsetWidth >= MIN_W && v.offsetHeight >= MIN_H;
  }
  const covered = (t) => !t.el.querySelector('.swap').hidden || panelOpen();
  const panelOpen = () => !$('#editor').hidden || !$('#presets').hidden;
  // Twitch's isPaused() says false for a player that never started, so look at the playback state instead
  function playState(t) {
    try {
      const st = t.player.getPlayerState();
      if (t.s.type !== 'tw') return st === 1 ? 'playing' : st === 3 ? 'busy' : 'stopped';
      return !st.playback ? 'unknown' : st.playback === 'Playing' ? 'playing' : st.playback === 'Buffering' ? 'busy' : 'stopped';
    } catch { return 'unknown'; }
  }

  // For a short while after each layout / audio change, resume tiles that should be playing but got stopped.
  // Outside that window a stop is the user's own pause, which later changes must not undo.
  let guardUntil = 0, hadPanel = false;
  function guardPlayback() { guardUntil = Date.now() + 12000; }
  function watch() {
    if (document.hidden) return;
    if (hadPanel && !panelOpen()) guardPlayback();   // players under the closed panel may have been stopped
    hadPanel = panelOpen();
    const guarding = Date.now() < guardUntil;
    tiles.forEach((t) => {
      learnVolume(t);
      const st = playState(t), ok = fits(t);
      t.el.classList.toggle('toosmall', !ok && st === 'stopped' && !t.el.classList.contains('offline'));
      if (st === 'playing') {
        t.want = t.started = true;
        if (t.s.type === 'tw') settleTwQuality(t);
      } else if (st === 'stopped' && ok && !covered(t)) {
        if (guarding) { if (t.want) playTile(t); }
        else if (t.last === 'playing') t.want = false;
      }
      t.last = st;
    });
  }
  setInterval(watch, 1500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) guardPlayback(); });

  // force = the user asked for it ("全部播放")
  function playTile(t, force = false) {
    const p = t.player;
    if (t.s.type === 'kick') return;
    if (force) { t.want = true; if (!p || t.ytFailed) { mount(t); return; } }
    if (t.resuming || !fits(t) || t.el.classList.contains('offline') || playState(t) !== 'stopped') return;
    if (t.s.type !== 'tw') { try { if (!state.audio.has(t.key)) p.mute(); p.playVideo(); } catch {} return; }
    // Browsers always allow muted playback but may block sound. A logged-in Twitch player can come back
    // unmuted on its own, so mute it again (unless this tile should have sound) before asking it to play.
    t.resuming = true;
    const attempt = (left) => {
      const current = tiles.get(t.key) === t && t.player === p;
      if (!current || !fits(t) || playState(t) !== 'stopped' || (!force && !t.want)) { t.resuming = false; return; }
      if (left) {
        try { p.setMuted(!state.audio.has(t.key)); p.play(); } catch {}
        resetTwQuality(t);            // a resumed player can fall back to auto
        setTimeout(attempt, 2500, left - 1);
        return;
      }
      t.resuming = false;
      // Last resort: rebuild the player. That counts as a new viewer joining and can trigger another pre-roll ad,
      // so automatic resumes do it at most once per 3 minutes, and never for a player that hasn't played yet.
      const now = Date.now();
      if (!force && (!t.started || now - (t.lastAutoRebuild || 0) < 180000)) return;
      if (!force) t.lastAutoRebuild = now;
      mountTwitch(t);
      guardPlayback();
    };
    attempt(force ? 3 : 6);
  }
  function playAll() {
    guardPlayback();
    tiles.forEach((t) => playTile(t, true));
    const small = [...tiles.values()].filter((t) => !fits(t)).length;
    if (small) toast(`有 ${small} 台格子太小，Twitch 不給播：可以關聊天室、放大視窗或減少台數`, 5000);
  }
  function onPlaybackBlocked(tile) {
    // the browser refused to play this one with sound: fall back to muted playback
    const hadSound = state.audio.delete(tile.key);
    syncMute(tile);
    const p = tile.player;
    try { p.setMuted(true); p.play(); } catch {}
    // still stuck after a few seconds: rebuild it (at most a few times, so a broken channel can't loop forever)
    setTimeout(() => {
      const now = Date.now();
      tile.rebuilds = (tile.rebuilds || []).filter((x) => now - x < 60000);
      if (tiles.get(tile.key) === tile && tile.player === p && fits(tile) && playState(tile) === 'stopped' && tile.rebuilds.length < 3) { tile.rebuilds.push(now); mountTwitch(tile); }
    }, 3000);
    if (hadSound) toast(`瀏覽器擋住「${tile.label}」的有聲播放，已改成靜音；點一下該影片再開聲音`, 5000);
  }

  // ---------- layout (never move tiles in the DOM: moving an iframe reloads it) ----------
  function capacity() { return state.grid * state.grid; }
  function visibleStreams() {
    let n = Math.min(state.streams.length, capacity());
    // spare cells of the focus layout are filled with channels beyond the grid
    if (state.focus && state.streams.length > n) n = Math.min(state.streams.length, 1 + focusMost(n));
    return state.streams.slice(0, n);
  }

  function render() {
    const vis = visibleStreams();
    const want = new Set(vis.map(keyOf));
    [...tiles.keys()].forEach((k) => { if (!want.has(k)) destroyTile(k); });
    vis.forEach((s, i) => {
      const t = tiles.get(keyOf(s)) || createTile(s);
      t.el.style.order = i;
      t.el.style.setProperty('--kc', COLORS[i % COLORS.length]);
      const c = t.el.querySelector('.kchip');
      c.textContent = KEYS[i]; c.style.background = COLORS[i % COLORS.length];
      c.title = `點一下或按 ${KEYS[i].toUpperCase()} 放大；拖到別格可互換位置`;
    });
    if (state.focus && !tiles.has(state.focus)) state.focus = null;
    state.audio.forEach((k) => { if (!tiles.has(k)) state.audio.delete(k); });
    layout();
    renderChatTabs();
    markOnWall();
    if (!state.chatKey || !tiles.has(state.chatKey)) selectChat(vis.length ? keyOf(vis[0]) : null);
    else loadChat();
    const hidden = state.streams.length - vis.length;
    $('#note').textContent = hidden > 0 ? `另有 ${hidden} 台超出 ${state.grid}×${state.grid}，未載入` : '';
    emptyEl.style.display = vis.length ? 'none' : '';
  }

  // Focus layout: the big tile spans k×k cells in the top-left corner; the others fill the cells on its right and
  // below it. Up to 7 small: a 1-cell band (k=2 → 5 small, k=3 → 7 small). 8: a 2×2 big tile in 4×3 cells; 9–12: in 4×4.
  // More: a 3×3 big tile in 5×5 cells (16 small), or in the 5×5 grid a 2×2 one (21 small; a 6th column for 22–24).
  function focusLayout(others) {
    if (others <= 7) { const k = Math.max(2, Math.ceil((others - 1) / 2)); return { k, cols: k + 1, rows: k + 1 }; }
    if (others <= 12) return { k: 2, cols: 4, rows: others === 8 ? 3 : 4 };
    if (state.grid < 5) return { k: 3, cols: 5, rows: 5 };
    return { k: 2, cols: others <= 21 ? 5 : 6, rows: 5 };
  }
  function focusRoom(others) { const { k, cols, rows } = focusLayout(others); return cols * rows - k * k; }
  // filling the spare cells can lead to a layout with more of them (4 small → 5, 9 → 12), so go on until it is full
  function focusMost(others) { const room = focusRoom(others); return room > others ? focusMost(room) : others; }

  const GAP = 3;
  const isFull = () => document.body.classList.contains('full');
  const focusHead = () => isFull() ? 0 : 20;   // header strip of each tile in focus mode (--head in the CSS)
  // Largest cells that fit the stage. The big tile's video is exactly 16:9, and so are those in the rows below it;
  // the ones beside it share its height, which leaves them a little flatter.
  // When a low window makes that too small for Twitch, rows share the height evenly and cells get wider than 16:9.
  function cellSize({ k, cols, rows }) {
    const w = stage.clientWidth - 2 * GAP, h = stage.clientHeight - 2 * GAP, below = rows - k, r = 9 / 16, head = focusHead();
    const wide = Math.floor((w - GAP * (cols - 1)) / cols);
    const cw = Math.max(1, Math.min(wide, Math.floor((h - head - GAP * (k - 1) * r - below * (head + GAP)) / rows / r)));
    const big = k * cw + (k - 1) * GAP;
    const size = { cw, big, beside: (big * r + head - (k - 1) * GAP) / k, under: cw * r + head };
    if (bigEnough(size)) return size;
    const row = Math.floor((h - GAP * (rows - 1)) / rows), bigW = (k * row + (k - 1) * GAP - head) / r;
    const even = { cw: Math.min(wide, Math.max(MIN_W, Math.ceil((bigW - (k - 1) * GAP) / k))), big: bigW, beside: row, under: row };
    return bigEnough(even) ? even : size;
  }
  const bigEnough = (c) => c.cw >= MIN_W && Math.min(c.beside, c.under) - focusHead() >= MIN_H;
  // The usual layout, unless its small cells would be so small that Twitch stops them: then the layout with
  // the biggest big tile among those whose cells are large enough. If none is, keep the usual one.
  function focusPlan(others) {
    if (!others || state.hideThumbs) return { k: 1, cols: 1, rows: 1, room: 0 };
    const usual = { ...focusLayout(others), room: focusRoom(others) };
    const smallTwitch = [...tiles.values()].some((t) => t.s.type === 'tw' && t.key !== state.focus);
    if (!smallTwitch || bigEnough(cellSize(usual))) return usual;
    let best = null;
    for (let cols = 2; cols <= 8; cols++) for (let rows = 2; rows <= 8; rows++) for (let k = 2; k <= Math.min(cols, rows); k++) {
      const plan = { k, cols, rows, room: cols * rows - k * k };
      if (plan.room < others) continue;
      const c = cellSize(plan);
      if (!bigEnough(c)) continue;
      if (!best || c.big > best.big + 1 || (c.big > best.big - 1 && plan.room < best.room)) best = { ...plan, big: c.big };
    }
    return best || usual;
  }
  function placeFocus() {
    const others = tiles.size - 1, plan = focusPlan(others), c = cellSize(plan), st = stage.style;
    const el = tiles.get(state.focus).el;
    el.style.gridColumn = el.style.gridRow = `1 / span ${plan.k}`;
    // no more "＋" cells than channels that would actually be shown
    const most = focusMost(capacity());
    syncSlots(Math.max(0, Math.min(plan.room, most) - others));
    st.gridTemplateColumns = `repeat(${plan.cols}, ${c.cw}px)`;
    st.gridTemplateRows = `repeat(${plan.k}, ${c.beside}px)` + (plan.rows > plan.k ? ` repeat(${plan.rows - plan.k}, ${c.under}px)` : '');
    st.justifyContent = st.alignContent = 'center';   // leftover space goes around the group, not into the tiles
  }

  function layout() {
    guardPlayback();
    const n = tiles.size, st = stage.style;
    stage.classList.toggle('focus', !!state.focus);
    stage.classList.toggle('g5', state.grid === 5);
    stage.classList.toggle('nothumbs', !!state.focus && state.hideThumbs);
    $('#backBtn').hidden = $('#thumbBtn').hidden = !state.focus;
    $('#thumbBtn').textContent = state.hideThumbs ? '▦ 顯示小格' : '▭ 隱藏小格';
    document.querySelectorAll('#gridSeg .btn').forEach((b) => b.classList.toggle('on', +b.dataset.grid === state.grid && !state.focus));
    tiles.forEach((t) => {
      const f = t.key === state.focus;
      t.el.classList.toggle('focused', f);
      t.el.style.gridColumn = t.el.style.gridRow = '';
      if (t.wantHigh !== f) { t.wantHigh = f; resetTwQuality(t); }
    });
    if (state.focus) { placeFocus(); return; }
    const cols = n ? state.grid : 1, rows = Math.max(1, Math.ceil(n / cols));
    syncSlots(n ? cols * rows - n : 0);
    st.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
    st.gridTemplateRows = `repeat(${rows}, minmax(0, 1fr))`;
    st.justifyContent = st.alignContent = '';
  }
  // window resized, chat opened or closed
  new ResizeObserver(() => { guardPlayback(); if (state.focus && tiles.has(state.focus)) placeFocus(); }).observe(stage);

  // ---------- empty cells → add a channel ----------
  // Grid mode: only the gaps in the last row, so the tile size never changes. Focus mode: unused cells.
  const slots = [];
  function syncSlots(count) {
    while (slots.length > count) slots.pop().remove();
    while (slots.length < count) {
      const el = document.createElement('div');
      el.className = 'slot';
      el.innerHTML = `
        <span class="kchip"></span>
        <div class="plus"><b>＋</b><span>新增頻道</span></div>
        <form class="swap" hidden>
          <input placeholder="貼上 Twitch / YouTube / Kick 網址，Enter 新增（可一次貼多個）" spellcheck="false">
          <button class="btn on">新增</button>
          <button type="button" class="btn s-cancel">取消</button>
          <div class="swap-err"></div>
        </form>`;
      const form = el.querySelector('form'), input = form.querySelector('input');
      const close = () => { form.hidden = true; el.classList.remove('open'); };
      el.onclick = (e) => { if (!form.hidden || e.target.closest('form')) return;
        form.hidden = false; el.classList.add('open'); form.querySelector('.swap-err').textContent = ''; input.value = ''; input.focus(); };
      form.querySelector('.s-cancel').onclick = (e) => { e.stopPropagation(); close(); };
      input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
      form.onsubmit = (e) => { e.preventDefault(); addFromSlot(form); };
      stage.appendChild(el);
      slots.push(el);
    }
    slots.forEach((el, i) => {
      const idx = tiles.size + i, c = el.querySelector('.kchip');
      el.style.order = 1000 + i;
      c.textContent = KEYS[idx] || ''; c.style.background = COLORS[idx % COLORS.length];
    });
  }
  function addFromSlot(form) {
    const err = form.querySelector('.swap-err');
    const { out, errs } = parseList(form.querySelector('input').value);
    if (!out.length) { err.textContent = errs[0] || '請貼上網址或頻道名'; return; }
    const have = new Set(state.streams.map(keyOf));
    const add = out.filter((x) => !have.has(keyOf(x)));
    if (!add.length) { err.textContent = '這個頻道已經在清單裡了'; return; }
    // new channels go right after the ones on screen, so they land in the empty cells
    const at = Math.min(tiles.size, state.streams.length);
    form.hidden = true; form.closest('.slot').classList.remove('open');
    setStreams([...state.streams.slice(0, at), ...add, ...state.streams.slice(at)]);
    const dup = out.length - add.length;
    if (errs.length || dup) toast([errs[0], dup ? `略過 ${dup} 個已在清單裡的頻道` : ''].filter(Boolean).join('；'));
  }

  function setFocus(key) {
    state.focus = key;
    if (key) { soloAudio(key); selectChat(key); }
    render();   // entering / leaving focus can load or unload the channels beyond the grid
  }
  function toggleFocus(key) { setFocus(state.focus === key ? null : key); }

  function setGrid(g) {
    state.grid = g; store.set('grid', g);
    state.focus = null;
    render();
  }

  // ---------- chat ----------
  const chip = (i) => {
    const c = document.createElement('span');
    c.className = 'kchip'; c.textContent = KEYS[i]; c.style.background = COLORS[i % COLORS.length];
    return c;
  };
  function renderChatTabs() {
    const box = $('#chatTabs'); box.innerHTML = '';
    const keys = $('#keys'); keys.innerHTML = '';
    visibleStreams().forEach((s, i) => {
      const k = keyOf(s), t = tiles.get(k), label = t ? t.label : s.id;
      const b = document.createElement('button');
      b.className = s.type + (k === state.chatKey ? ' on' : '');
      b.append(chip(i), document.createTextNode(label));
      b.title = toLine(s);
      b.onclick = () => selectChat(k);
      box.appendChild(b);
      // quick-switch buttons in the toolbar
      const q = document.createElement('button');
      q.className = 'kchip' + (k === state.focus ? ' on' : '');
      q.textContent = KEYS[i]; q.style.background = COLORS[i % COLORS.length];
      q.title = `${label}（按 ${KEYS[i].toUpperCase()}；拖到別的編號或格子可互換位置）`;
      q.dataset.key = k;
      q.onclick = () => { if (!justDragged()) toggleFocus(k); };
      q.addEventListener('pointerdown', (e) => startChipDrag(e, k));
      keys.appendChild(q);
    });
    renderMixer();
  }
  function selectChat(key) {
    if (state.chatKey === key && $('#chatBody iframe')) return;
    state.chatKey = key; store.set('chatKey', key);
    renderChatTabs();
    loadChat();
  }
  function loadChat() {
    const body = $('#chatBody');
    if (!state.chatOpen) { body.innerHTML = ''; return; }   // don't keep a hidden chat iframe running
    const t = state.chatKey && tiles.get(state.chatKey);
    let src = null, msg = '沒有可顯示的聊天室';
    if (t && t.s.type === 'tw') {
      src = `https://www.twitch.tv/embed/${t.s.id}/chat?parent=${encodeURIComponent(HOST)}&darkpopout`;
    } else if (t && t.s.type === 'kick') {
      src = `https://kick.com/popout/${t.s.id}/chat`;
    } else if (t) {
      if (t.liveVideoId) src = `https://www.youtube.com/live_chat?v=${t.liveVideoId}&embed_domain=${encodeURIComponent(HOST)}&dark_theme=1`;
      else msg = '還不知道這個頻道目前直播的影片 ID（等播放器載入完成，或改貼直播影片網址）';
    }
    const cur = body.querySelector('iframe');
    if (src && cur && cur.dataset.src === src) return;
    body.innerHTML = '';
    if (src) {
      const f = document.createElement('iframe');
      f.src = src; f.dataset.src = src;
      body.appendChild(f);
    } else {
      body.innerHTML = `<div id="chatMsg"></div>`; body.firstChild.textContent = msg;
    }
  }
  function syncMixer() {
    $('#mixer').hidden = !state.mixerOpen;
    $('#side').hidden = !state.mixerOpen && !state.chatOpen;
    $('#mixBtn').classList.toggle('on', state.mixerOpen);
    store.set('mixerOpen', state.mixerOpen);
    renderMixer();
  }
  function syncChatPanel() {
    $('#chat').hidden = !state.chatOpen;
    $('#side').hidden = !state.mixerOpen && !state.chatOpen;
    $('#chatBtn').classList.toggle('on', state.chatOpen);
    store.set('chatOpen', state.chatOpen);
    loadChat();
  }

  // ---------- list editing / persistence ----------
  const listKey = (list) => list.map(keyOf).join(',');
  // stored lists get the same check as typed ones: whatever parseToken doesn't accept is dropped
  const cleanList = (list) => (Array.isArray(list) ? list : []).flatMap((s) => {
    const r = s && typeof s.id === 'string' && parseToken(`${s.type}:${s.id}`);
    return r && !r.error && r.type === s.type ? [r] : [];
  });
  const savedList = () => cleanList(store.get('list', []));
  function saveList() {
    if (state.shared) { backupList(savedList()); state.shared = false; }   // editing a shared list: keep the old one
    store.set('list', state.streams);
    const h = listKey(state.streams);
    history.replaceState(null, '', h ? '#' + h : location.pathname + location.search);
    renderPresets();
  }
  // A list from the address bar is only shown; it replaces the saved list once the user edits it.
  function readHash() {
    let h = location.hash.slice(1);
    try { h = decodeURIComponent(h); } catch {}      // a damaged link must not stop the page
    return parseList(h).out;
  }
  function showLinkedList(list) {
    const mine = savedList();
    state.streams = list;
    state.shared = mine.length > 0 && listKey(mine) !== listKey(list);
    if (state.shared) { renderPresets(); toast('這是網址帶來的清單，你自己的清單還在「☰ 我的清單」裡', 5000); }
    else saveList();
  }

  // ---------- saved lists ----------
  const presets = () => {
    const a = store.get('presets', []);
    return (Array.isArray(a) ? a : []).filter((p) => p && p.name)
      .map((p) => ({ ...p, streams: cleanList(p.streams) })).filter((p) => p.streams.length);
  };
  function setPresets(list) { store.set('presets', list); renderPresets(); }
  // keep a list that is about to be replaced, unless it is already saved; only the last 5 backups stay
  function backupList(list) {
    const all = presets();
    if (!list.length || all.some((p) => listKey(p.streams) === listKey(list))) return;
    const d = new Date(), two = (n) => String(n).padStart(2, '0');
    const name = `自動備份 ${two(d.getMonth() + 1)}/${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
    const old = all.filter((p) => p.auto).slice(4);
    setPresets([...all.filter((p) => !p.auto), { name, streams: list, grid: state.grid, auto: true }, ...all.filter((p) => p.auto && !old.includes(p))]);
  }
  function savePreset(name) {
    const p = { name, streams: state.streams, grid: state.grid }, all = presets(), i = all.findIndex((x) => x.name === name);
    if (i >= 0) all[i] = p; else all.unshift(p);
    setPresets(all);
    toast(i >= 0 ? `已更新「${name}」` : `已儲存「${name}」`);
  }
  function loadPreset(p) {
    if (!state.shared) backupList(state.streams);
    if ([2, 3, 4, 5].includes(p.grid)) { state.grid = p.grid; store.set('grid', p.grid); }
    state.focus = null;
    $('#presets').hidden = true;
    setStreams(cleanList(p.streams));
  }
  function renderPresets() {
    $('#sharedRow').hidden = !state.shared;
    const box = $('#presetList'), now = listKey(state.streams); box.innerHTML = '';
    presets().forEach((p) => {
      const row = document.createElement('div'); row.className = 'preset';
      const load = document.createElement('button'), del = document.createElement('button');
      const name = document.createElement('span'), info = document.createElement('span');
      load.className = 'btn load' + (listKey(p.streams) === now ? ' on' : ''); del.className = 'btn';
      name.textContent = p.name; info.textContent = `${p.streams.length} 台・${p.grid}×${p.grid}`;
      load.append(name, info); load.title = p.streams.map((s) => s.id).join('、');
      load.onclick = () => loadPreset(p);
      del.textContent = '✕'; del.title = '刪除這組';
      del.onclick = () => { if (confirm(`刪除「${p.name}」？`)) setPresets(presets().filter((x) => x.name !== p.name || listKey(x.streams) !== listKey(p.streams))); };
      row.append(load, del); box.appendChild(row);
    });
  }
  function togglePresets() {
    const box = $('#presets');
    box.hidden = !box.hidden;
    if (box.hidden) return;
    $('#editor').hidden = true;
    box.style.left = Math.max(10, Math.min($('#presetBtn').getBoundingClientRect().left, innerWidth - 350)) + 'px';
    renderPresets();
  }

  function setStreams(list) {
    state.streams = list;
    saveList();
    render();
  }
  // ---------- swap two positions ----------
  // Only the list order changes; render() just updates each tile's CSS `order`, number and color,
  // so no player is moved or reloaded.
  const keyName = (i) => (KEYS[i] || `第 ${i + 1} 台`).toUpperCase();
  function swapPositions(a, b) {
    const i = state.streams.findIndex((s) => keyOf(s) === a), j = state.streams.findIndex((s) => keyOf(s) === b);
    if (i < 0 || j < 0 || i === j) return;
    const list = state.streams.slice();
    [list[i], list[j]] = [list[j], list[i]];
    setStreams(list);
    toast(`${keyName(i)} ⇄ ${keyName(j)}`);
  }

  let drag = null, lastDragEnd = 0;
  const justDragged = () => Date.now() - lastDragEnd < 400;   // swallow the click that follows a drag
  // `stream` is given when the drag starts in the channel list: it can also be dropped on an empty cell
  function startChipDrag(e, key, stream = null, label = '') {
    if (e.button !== 0) return;
    drag = { key, stream, label, x: e.clientX, y: e.clientY, src: e.currentTarget, active: false, ghost: null, over: null };
    document.body.classList.add('drag-armed');
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
  }
  // element under the pointer that accepts the drop: a tile, its number in the toolbar, or (channel list only) free space
  function dropAt(x, y) {
    const el = document.elementFromPoint(x, y);
    return el && el.closest('.tile[data-key], #keys .kchip[data-key]' + (drag.stream ? ', .slot, #stage' : ''));
  }
  function markDrop(el) {
    document.querySelectorAll('.drop-target').forEach((x) => x.classList.remove('drop-target'));
    if (!el || el.dataset.key === drag.key) return;
    const key = el.dataset.key;
    if (!key) { el.classList.add('drop-target'); return; }
    document.querySelectorAll(`.tile[data-key="${CSS.escape(key)}"], #keys .kchip[data-key="${CSS.escape(key)}"]`)
      .forEach((x) => x.classList.add('drop-target'));
  }
  document.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (!drag.active) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;   // still a click
      drag.active = true;
      guardPlayback();                // the dragged chip passes over players
      document.body.classList.add('dragging');
      const g = document.createElement('span');
      g.className = 'kchip drag-ghost';
      g.textContent = drag.label || drag.src.textContent;
      g.style.background = drag.stream ? 'var(--accent)' : drag.src.style.background;
      if (drag.stream) g.style.textTransform = 'none';
      document.body.appendChild(g);
      drag.ghost = g;
    }
    drag.ghost.style.left = e.clientX + 'px';
    drag.ghost.style.top = e.clientY + 'px';
    const over = dropAt(e.clientX, e.clientY);
    if (over !== drag.over) { drag.over = over; markDrop(over); }
  });
  function endChipDrag(commit) {
    if (!drag) return;
    const d = drag; drag = null;
    document.body.classList.remove('drag-armed');
    if (!d.active) return;          // plain click: the click handler takes over
    guardPlayback();
    lastDragEnd = Date.now();
    document.body.classList.remove('dragging');
    d.ghost.remove();
    document.querySelectorAll('.drop-target').forEach((x) => x.classList.remove('drop-target'));
    const to = d.over && d.over.dataset.key;
    if (commit && d.over && to !== d.key) d.stream ? placeChannel(d.stream, to) : swapPositions(d.key, to);
    if (d.stream) renderChannels();   // it may have been refreshed during the drag
  }
  document.addEventListener('pointerup', () => endChipDrag(true));
  document.addEventListener('pointercancel', () => endChipDrag(false));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && drag) { e.stopPropagation(); endChipDrag(false); } }, true);

  function removeStream(key) {
    setStreams(state.streams.filter((s) => keyOf(s) !== key));
  }

  // ---------- replace one channel in place (keeps its number, color and position) ----------
  function openSwap(tile) {
    const form = tile.el.querySelector('.swap');
    form.hidden = false;
    form.querySelector('.swap-err').textContent = '';
    const input = form.querySelector('input');
    input.value = '';
    input.focus();
  }
  function submitSwap(tile) {
    const form = tile.el.querySelector('.swap'), err = form.querySelector('.swap-err');
    const { out, errs } = parseList(form.querySelector('input').value);
    if (!out.length) { err.textContent = errs[0] || '請貼上網址或頻道名'; return; }
    const s = out[0], oldKey = tile.key, newKey = keyOf(s);
    if (newKey === oldKey) { form.hidden = true; guardPlayback(); return; }
    if (state.streams.some((x) => keyOf(x) === newKey)) { err.textContent = '這個頻道已經在清單裡了'; return; }
    replaceStream(oldKey, s);
  }
  function replaceStream(oldKey, s) {
    const newKey = keyOf(s), wasChat = state.chatKey === oldKey;
    takeOver(oldKey, newKey);
    state.streams = state.streams.map((x) => (keyOf(x) === oldKey ? s : x));
    saveList();
    render();
    if (wasChat) selectChat(newKey);
  }
  // the new channel gets the big spot and the sound of the one it replaces
  function takeOver(oldKey, newKey) {
    if (state.focus === oldKey) state.focus = newKey;
    if (state.audio.delete(oldKey)) state.audio.add(newKey);
  }

  // ---------- Twitch login (PKCE, no server and no secret; only allowed to read the followed channels) ----------
  const CLIENT_ID = 'n8fi17b2fm18db672giphv4esk5f4y';
  const REDIRECT = location.origin + location.pathname.replace(/index\.html$/, '');   // must be registered at dev.twitch.tv
  const OAUTH = 'https://id.twitch.tv/oauth2/';
  const getAuth = () => { const a = store.get('twitch', null); return a && a.access ? a : null; };   // { access, refresh, id, login }
  const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const randomText = () => base64url(crypto.getRandomValues(new Uint8Array(48)));

  async function login() {
    const verifier = randomText(), nonce = randomText();
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    sessionStorage.setItem('ms.login', JSON.stringify({ verifier, nonce, hash: location.hash }));
    location.assign(OAUTH + 'authorize?' + new URLSearchParams({ response_type: 'code', client_id: CLIENT_ID, redirect_uri: REDIRECT,
      scope: 'user:read:follows', state: nonce, code_challenge: base64url(new Uint8Array(hash)), code_challenge_method: 'S256' }));
  }
  // back from Twitch with ?code=…&state=… (or ?error=…)
  function finishLogin() {
    const q = new URLSearchParams(location.search);
    if (!q.has('state')) return;
    let asked = null;
    try { asked = JSON.parse(sessionStorage.getItem('ms.login')); sessionStorage.removeItem('ms.login'); } catch {}
    const ours = asked && asked.nonce === q.get('state');
    history.replaceState(null, '', location.pathname + (ours ? asked.hash : location.hash));
    if (!ours) return;
    state.listOpen = true;
    if (!q.has('code')) { chan.error = '沒有完成連結'; return; }
    chan.busy = true;
    postToken({ grant_type: 'authorization_code', code: q.get('code'), code_verifier: asked.verifier, redirect_uri: REDIRECT })
      .then(validate).catch(() => { chan.error = '連結失敗，請再試一次'; })
      .finally(() => { chan.busy = false; loadChannels(); });
  }
  async function postToken(params) {
    const r = await fetch(OAUTH + 'token', { method: 'POST', body: new URLSearchParams({ client_id: CLIENT_ID, ...params }) });
    if (!r.ok) throw Object.assign(new Error('token ' + r.status), { status: r.status });
    const t = await r.json();
    store.set('twitch', { ...getAuth(), access: t.access_token, refresh: t.refresh_token });
  }
  // The access token `old` was refused. One tab at a time, because a refresh token may only work once.
  function renewToken(old) {
    const run = async () => {
      const auth = getAuth();
      if (!auth) throw new Error('logged out');
      if (auth.access !== old) return;               // another tab was faster
      try { await postToken({ grant_type: 'refresh_token', refresh_token: auth.refresh }); }
      catch (e) {
        if (e.status === 400 || e.status === 401) { store.set('twitch', null); chan.rows = []; chan.loaded = false; chan.expired = true; }
        throw e;
      }
    };
    return navigator.locks ? navigator.locks.request('ms.twitch', run) : run();
  }
  async function twitchGet(url, scheme = 'Bearer') {
    for (let retry = true; ; retry = false) {
      const auth = getAuth();
      if (!auth) throw new Error('logged out');
      const r = await fetch(url, { headers: { Authorization: `${scheme} ${auth.access}`, ...(scheme === 'Bearer' && { 'Client-Id': CLIENT_ID }) } });
      if (r.ok) return r.json();
      if (r.status !== 401 || !retry) throw new Error('HTTP ' + r.status);
      await renewToken(auth.access);
    }
  }
  // Twitch requires this at start and every hour
  async function validate() {
    const v = await twitchGet(OAUTH + 'validate', 'OAuth');
    store.set('twitch', { ...getAuth(), id: v.user_id, login: v.login });
  }
  function logout() {
    const auth = getAuth();
    store.set('twitch', null);
    chan.rows = []; chan.loaded = false; chan.error = ''; chan.expired = false;
    renderChannels();
    if (auth) fetch(OAUTH + 'revoke', { method: 'POST', body: new URLSearchParams({ client_id: CLIENT_ID, token: auth.access }) }).catch(() => {});
  }

  // ---------- Twitch channel list ----------
  const chan = { tab: store.get('listTab', 'follow') === 'top' ? 'top' : 'follow', lang: store.get('listLang', ''), rows: [], loaded: false, at: 0, run: 0, busy: false, error: '', expired: false };
  const faces = new Map();           // user id -> picture address
  const helix = (path, params) => twitchGet('https://api.twitch.tv/helix/' + path + '?' + new URLSearchParams(params));

  async function fetchStreams() {
    if (chan.tab === 'top') return (await helix('streams', { first: 100, ...(chan.lang && { language: chan.lang }) })).data;
    if (!getAuth().id) await validate();
    const all = [];
    for (let after = '', page = 0; page < 10; page++) {
      const r = await helix('streams/followed', { user_id: getAuth().id, first: 100, ...(after && { after }) });
      all.push(...r.data);
      after = r.pagination && r.pagination.cursor;
      if (!after || !r.data.length) break;
    }
    return all;
  }
  async function loadFaces(rows) {
    const need = rows.map((r) => r.uid).filter((id) => !faces.has(id));
    for (let i = 0; i < need.length; i += 100) {
      const r = await helix('users', need.slice(i, i + 100).map((id) => ['id', id]));
      r.data.forEach((u) => faces.set(u.id, u.profile_image_url));
    }
    return need.length;
  }
  async function loadChannels() {
    if (!getAuth() || chan.busy) { renderChannels(); return; }
    const run = ++chan.run, current = () => run === chan.run && getAuth();
    chan.at = Date.now();
    renderChannels();
    try {
      const seen = new Set(), rows = [];
      for (const d of await fetchStreams()) {
        const s = parseToken('tw:' + d.user_login);
        if (!s || s.error || seen.has(s.id)) continue;
        seen.add(s.id);
        rows.push({ s, uid: d.user_id, name: d.user_name || s.id, game: d.game_name || '', title: d.title || '', viewers: d.viewer_count || 0 });
      }
      if (!current()) return;
      chan.rows = rows.sort((a, b) => b.viewers - a.viewers); chan.error = ''; chan.expired = false; chan.loaded = true;
      renderChannels();
      if (await loadFaces(rows).catch(() => 0) && current()) renderChannels();
    } catch {
      if (run !== chan.run) return;
      if (getAuth()) chan.error = '讀不到 Twitch 的資料，稍後會再試';
      renderChannels();
    }
  }
  function renderChannels() {
    if (!state.listOpen || (drag && drag.stream)) return;
    const auth = getAuth(), msg = $('#chMsg'), box = $('#chRows'), q = $('#chFilter').value.trim().toLowerCase();
    document.querySelectorAll('#chTabs .btn').forEach((b) => b.classList.toggle('on', b.dataset.tab === chan.tab));
    $('#chLang').hidden = chan.tab !== 'top';
    $('.ch-foot').hidden = $('.ch-tools').hidden = $('#chReload').hidden = !auth;
    $('#chUser').textContent = auth && auth.login ? '@' + auth.login : '';
    const rows = auth ? chan.rows.filter((r) => !q || `${r.name} ${r.s.id} ${r.game} ${r.title}`.toLowerCase().includes(q)) : [];
    const wait = chan.busy || (auth && !chan.loaded && !chan.error);
    msg.textContent = chan.busy ? '連結中…' : !auth ? [chan.error || (chan.expired ? '連結過期了，請重新連結。' : ''), '連結 Twitch 後，這裡會列出你追隨、正在開台的頻道，還有目前人氣最高的台，可以直接拖到格子裡。只會讀取追隨清單。'].filter(Boolean).join(' ')
      : chan.error || (wait ? '載入中…' : rows.length ? '' : q ? '找不到符合的台' : chan.tab === 'follow' ? '你追隨的頻道現在都沒有開台' : '沒有資料');
    if (!auth && !chan.busy) {
      const b = document.createElement('button');
      b.className = 'btn on'; b.id = 'chLogin'; b.textContent = '連結 Twitch';
      b.onclick = () => login().catch(() => toast('這個瀏覽器不能連結 Twitch', 4000));
      msg.append(b);
    }
    msg.hidden = !msg.childNodes.length;
    const top = box.scrollTop;
    box.replaceChildren(...rows.map(channelRow));
    box.scrollTop = top;
    markOnWall();
  }
  function channelRow(r) {
    const el = document.createElement('button');
    const add = (parent, tag, cls, text) => { const x = document.createElement(tag); x.className = cls; x.textContent = text; parent.append(x); return x; };
    el.className = 'ch'; el.dataset.ch = keyOf(r.s);
    el.title = `${r.name}（${r.s.id}）\n${r.title}\n拖到格子裡：替換或新增；點一下：加到清單`;
    const face = add(el, 'span', 'face', faces.get(r.uid) ? '' : r.name[0]);
    if (faces.get(r.uid)) { const img = add(face, 'img', '', ''); img.alt = ''; img.draggable = false; img.loading = 'lazy'; img.src = faces.get(r.uid); }
    add(face, 'span', 'kchip', '').hidden = true;
    const who = add(el, 'span', 'who', '');
    add(who, 'span', '', r.name); add(who, 'span', '', r.game || '\u00a0');
    add(el, 'span', 'num', r.viewers.toLocaleString('zh-TW'));
    el.addEventListener('pointerdown', (e) => startChipDrag(e, keyOf(r.s), r.s, r.name));
    el.onclick = () => { if (!justDragged()) placeChannel(r.s); el.blur(); };
    return el;
  }
  // number of the tile that already shows the channel
  function markOnWall() {
    const at = new Map([...visibleStreams()].map((s, i) => [keyOf(s), i]));
    document.querySelectorAll('#chRows .ch').forEach((el) => {
      const i = at.get(el.dataset.ch), c = el.querySelector('.kchip');
      el.classList.toggle('onwall', i !== undefined);
      c.hidden = i === undefined;
      if (i !== undefined) { c.textContent = KEYS[i] || '·'; c.style.background = COLORS[i % COLORS.length]; }
    });
  }
  // on a tile: take its place, or swap if the channel is in the list already. Otherwise add it in the next free cell.
  function placeChannel(s, target) {
    const key = keyOf(s), i = state.streams.findIndex((x) => keyOf(x) === key);
    if (target) {
      if (i < 0) { replaceStream(target, s); return; }
      if (!tiles.has(key)) takeOver(target, key);     // it comes from beyond the grid
      swapPositions(key, target);
      return;
    }
    if (tiles.has(key)) { toast(`已經在畫面上了：${keyName(i)}`); return; }
    if (i >= 0) { toast(`已經在清單裡（${keyName(i)}），拖到格子上可以換上來`, 3000); return; }
    setStreams([...state.streams, s]);
    if (!tiles.has(key)) toast(`已加到清單，但 ${state.grid}×${state.grid} 滿了；拖到格子上可以替換`, 3000);
  }
  const REFRESH = 60000;
  const listVisible = () => state.listOpen && !document.hidden && !isFull();
  function syncChannels() {
    $('#channels').hidden = !state.listOpen;
    $('#listBtn').classList.toggle('on', state.listOpen);
    store.set('listOpen', state.listOpen);
    if (state.listOpen) loadChannels();
  }

  function openEditor() {
    $('#listInput').value = state.streams.map(toLine).join('\n');
    $('#parseErr').textContent = '';
    $('#presets').hidden = true;
    $('#editor').hidden = false;
    renderGutter();
    $('#listInput').focus();
  }
  // colored key for every line of the editor, numbered exactly the way parseList will number them
  function renderGutter() {
    const ta = $('#listInput'), g = $('#gutter');
    const seen = new Set(); let idx = 0;
    g.innerHTML = '';
    for (const line of ta.value.split('\n')) {
      const row = document.createElement('div'); row.className = 'gline';   // not .row: #editor .row adds a margin
      for (const tok of line.split(/[\s,]+/)) {
        if (!tok || tok.startsWith('#')) continue;
        const r = parseToken(tok); if (!r) continue;
        const c = document.createElement('span'); c.className = 'kchip';
        if (r.error) { c.classList.add('bad'); c.textContent = '?'; c.title = '看不懂這一行'; }
        else if (seen.has(keyOf(r))) { c.classList.add('bad'); c.textContent = '重'; c.title = '重複，會被略過'; }
        else {
          seen.add(keyOf(r));
          const i = idx++;
          c.textContent = KEYS[i] || '·';
          c.style.background = COLORS[i % COLORS.length];
          if (i >= capacity()) { c.classList.add('dim'); c.title = `超出 ${state.grid}×${state.grid}，不會載入`; }
        }
        row.appendChild(c);
      }
      g.appendChild(row);
    }
    g.scrollTop = ta.scrollTop;
  }
  function applyEditor() {
    const { out, errs } = parseList($('#listInput').value);
    $('#parseErr').textContent = errs.join('\n');
    setStreams(out);
    if (!errs.length) $('#editor').hidden = true;
  }

  function toast(msg, ms = 1600) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), ms);
  }

  // ---------- wire up ----------
  $('#editBtn').onclick = () => ($('#editor').hidden ? openEditor() : ($('#editor').hidden = true));
  $('#cancelBtn').onclick = () => ($('#editor').hidden = true);
  $('#applyBtn').onclick = applyEditor;
  $('#listInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) applyEditor(); });
  $('#listInput').addEventListener('input', renderGutter);
  $('#listInput').addEventListener('scroll', () => { $('#gutter').scrollTop = $('#listInput').scrollTop; });
  document.querySelectorAll('#gridSeg .btn').forEach((b) => (b.onclick = () => setGrid(+b.dataset.grid)));
  $('#backBtn').onclick = () => setFocus(null);
  $('#thumbBtn').onclick = () => { state.hideThumbs = !state.hideThumbs; store.set('hideThumbs', state.hideThumbs); layout(); };
  $('#presetBtn').onclick = togglePresets;
  $('#listBtn').onclick = $('#chClose').onclick = () => { state.listOpen = !state.listOpen; syncChannels(); };
  $('#chReload').onclick = loadChannels;
  $('#chLogout').onclick = logout;
  $('#chFilter').oninput = renderChannels;
  $('#chFilter').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.target.value = ''; e.target.blur(); renderChannels(); } });
  const reloadList = () => { chan.rows = []; chan.loaded = false; chan.error = ''; $('#chRows').scrollTop = 0; loadChannels(); };
  document.querySelectorAll('#chTabs .btn').forEach((b) => (b.onclick = () => { chan.tab = b.dataset.tab; store.set('listTab', chan.tab); reloadList(); }));
  $('#chLang').value = chan.lang;
  if ($('#chLang').selectedIndex < 0) $('#chLang').value = chan.lang = '';
  $('#chLang').onchange = (e) => { chan.lang = e.target.value; store.set('listLang', chan.lang); e.target.blur(); reloadList(); };
  setInterval(() => { if (listVisible() && Date.now() - chan.at >= REFRESH) loadChannels(); }, 5000);
  const checkLogin = () => { if (getAuth() && !chan.busy) validate().then(renderChannels, renderChannels); };
  setInterval(checkLogin, 3600000);
  // linked or unlinked in another tab
  const linkedValue = (v) => !!v && v !== 'null';
  window.addEventListener('storage', (e) => { if (e.key === 'ms.twitch' && linkedValue(e.newValue) !== linkedValue(e.oldValue)) reloadList(); });
  $('#presetForm').onsubmit = (e) => {
    e.preventDefault();
    const name = $('#presetName').value.trim();
    if (!name || !state.streams.length) { toast(name ? '清單是空的，沒東西可存' : '請先取個名字'); return; }
    savePreset(name); $('#presetName').value = '';
  };
  $('#mineBtn').onclick = () => { state.shared = false; state.focus = null; $('#presets').hidden = true; setStreams(savedList()); };
  const master = $('#master input');
  const showMaster = () => { master.value = state.master; $('#master output').textContent = state.master + '%'; };
  master.oninput = () => {
    tiles.forEach(learnVolume);
    state.master = +master.value; store.set('master', state.master); showMaster();
    tiles.forEach((t) => { if (state.audio.has(t.key) && t.player) applyVolume(t); });
  };
  master.onchange = () => master.blur();             // give the number keys back to the channels
  if (!(state.master >= 0 && state.master <= 200)) state.master = 100;
  showMaster();
  $('#muteAllBtn').onclick = () => soloAudio(null);
  $('#playAllBtn').onclick = playAll;
  const root = document.documentElement;
  $('#fullBtn').hidden = !root.requestFullscreen;
  $('#fullBtn').onclick = () => {
    $('#editor').hidden = $('#presets').hidden = true;
    root.requestFullscreen().catch(() => toast('瀏覽器不允許全螢幕'));
  };
  document.addEventListener('fullscreenchange', () => {
    const el = document.fullscreenElement;
    // a player's own full screen opened from ours keeps ours
    document.body.classList.toggle('full', el === root || (!!el && isFull()));
    layout();
  });
  $('#mixBtn').onclick = $('#mixClose').onclick = () => { state.mixerOpen = !state.mixerOpen; syncMixer(); };
  $('#chatBtn').onclick = () => { state.chatOpen = !state.chatOpen; syncChatPanel(); };
  $('#shareBtn').onclick = async () => {
    try { await navigator.clipboard.writeText(location.href); toast('已複製網址'); }
    catch { prompt('複製這個網址：', location.href); }
  };
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (document.fullscreenElement) return;       // this Esc only leaves full screen
      if (!$('#editor').hidden) $('#editor').hidden = true;
      else if (!$('#presets').hidden) $('#presets').hidden = true;
      else if (state.focus) setFocus(null);
      return;
    }
    // channel hotkeys: 1–9, a–z focus a tile; 0 goes back to the grid
    if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    const k = e.key.toLowerCase();
    if (k === '0') { setFocus(null); return; }
    const i = KEYS.indexOf(k);
    const s = i >= 0 && visibleStreams()[i];
    if (s) setFocus(keyOf(s));
  });
  $('#muteAllBtn').innerHTML = ICON_OFF + ' 全部靜音';
  window.addEventListener('hashchange', () => {
    const list = readHash();
    if (list.length && listKey(list) !== listKey(state.streams)) { showLinkedList(list); render(); }
  });

  finishLogin();   // before reading the hash: it puts back the one from before the login page

  // initial load: URL hash wins, then saved list
  if (![2, 3, 4, 5].includes(state.grid)) state.grid = 3;
  const linked = readHash();
  if (linked.length) showLinkedList(linked);
  else { state.streams = savedList(); saveList(); }
  syncMixer();
  syncChatPanel();
  render();
  if (!state.streams.length && !state.listOpen) openEditor();
  syncChannels();
  checkLogin();
})();
