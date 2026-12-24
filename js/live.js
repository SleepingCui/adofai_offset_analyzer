// live.js -- realtime hit streaming from the TimingShow mod's local server.
//
// The mod runs a loopback HTTP server that answers GET /live with one JSON
// object per line over a chunked response (NDJSON). Everything below turns
// those events back into the same raw player streams an imported log produces,
// so every chart, stat card and the meta panel keep working unchanged while the
// run is still being played.
//
// Protocol (v1):
//   {"t":"hello","v":1,"seq":N,"head":H,"session":S,"reset":bool}
//   {"t":"header","seq":N,"session":S,"data":{...v10 header...}}
//   {"t":"hit","seq":N,"session":S,"p":playerId,"d":[tuple...]}
//   {"t":"end","seq":N,"session":S,"reason":"...","hits":H}
//   {"t":"ping","ts":ms}
//
// `seq` is a server-wide counter over the events held in the replay ring. A
// reconnecting client sends the last one it applied (?since=N) and gets the
// events it missed, so a torn connection costs no hits. `reset` in the hello
// says the ring cannot bridge the gap; the page then starts over rather than
// showing a run with a hole in it. A seq that skips forward mid-stream means the
// same thing, and is handled the same way.

const LIVE_DEFAULT_HOST = '127.0.0.1';
const LIVE_DEFAULT_PORT = 17832;
const LIVE_PROBE_TIMEOUT_MS = 1500;
const LIVE_PROBE_SPAN = 9;
const LIVE_STORAGE_KEY = 'adofai-live-v1';
const LIVE_CONNECT_TIMEOUT_MS = 12000;
const LIVE_MAX_RESYNCS = 3;
const LIVE_DEFAULT_INTERVAL_MS = 100;
const LIVE_MIN_INTERVAL_MS = 10;
const LIVE_MAX_INTERVAL_MS = 2000;

// The scatter's follow window is shared by the panel, the scatter settings and
// the stream URL; its bounds are declared in charts-scatter.js, loaded first.
const LIVE_FOLLOW_DEFAULT = LIVE_FOLLOW_DEFAULT_SECONDS;
const LIVE_FOLLOW_MIN = LIVE_FOLLOW_MIN_SECONDS;
const LIVE_FOLLOW_MAX = LIVE_FOLLOW_MAX_SECONDS;

// What a browser source shows when the user has never opened the panel. The
// panel edits these and buildStreamUrl() (stream.js) reads them back.
const LIVE_STREAM_DEFAULT_CHARTS = 'overview';
const LIVE_STREAM_DEFAULT_SCALE = 100;
const LIVE_STREAM_MIN_SCALE = 50;
const LIVE_STREAM_MAX_SCALE = 200;
const LIVE_STREAM_DEFAULTS = {
    charts: LIVE_STREAM_DEFAULT_CHARTS,
    transparent: true,
    title: false,
    theme: 'auto',
    scale: LIVE_STREAM_DEFAULT_SCALE,
    css: ''
};

// The old preset names stay valid in hand-written URLs, so a source pasted
// before the per-chart picker existed keeps rendering what it did.
const LIVE_STREAM_ALIASES = {
    overview: ['stats', 'judge'],
    margins: ['judge'],
    judgement: ['pie']
};

const LIVE_STATUS_KEYS = {
    idle: 'liveStatusIdle',
    connecting: 'liveStatusConnecting',
    live: 'liveStatusLive',
    ended: 'liveStatusEnded',
    error: 'liveStatusError'
};

const liveState = {
    host: LIVE_DEFAULT_HOST,
    port: LIVE_DEFAULT_PORT,
    probeFoundPort: 0,
    probeMissed: false,
    intervalMs: LIVE_DEFAULT_INTERVAL_MS,
    autoReconnect: true,
    autoConnect: false,
    followLatest: true,
    followWindow: LIVE_FOLLOW_DEFAULT,
    stream: Object.assign({}, LIVE_STREAM_DEFAULTS),
    streamItemsLang: '',
    panelOpen: false,
    active: false,
    status: 'idle',
    error: '',
    session: 0,
    lastSeq: 0,
    header: null,
    slots: [],
    hits: 0,
    paused: false,
    dirty: false,
    forceNativeUnit: false,
    resyncs: 0,
    controller: null,
    commitTimer: null,
    uiTimer: null,
    loop: 0
};

// A resync means "throw this stream away and ask for the ring from the start".
// It travels as an error because the parser sits deep inside the read loop.
function liveResyncError() {
    const error = new Error('live stream needs a full resync');
    error.name = 'LiveResync';
    return error;
}

function liveEl(id) {
    return document.getElementById(id);
}

// The host box takes a hostname or an IP literal, never a URL.
function liveHostOk(host) {
    if (typeof host !== 'string') return false;
    const value = host.trim();
    return value.length > 0 && !/[\s/\\]/.test(value);
}

// An IPv6 literal has to be bracketed before it goes into a URL.
function liveHostPart(host) {
    const value = String(host == null ? '' : host).trim();
    if (value.indexOf(':') >= 0 && !/^\[.*\]$/.test(value)) return '[' + value + ']';
    return value;
}

function liveAddress(host, port) {
    return liveHostPart(host == null ? liveState.host : host) + ':' + (port == null ? liveState.port : port);
}

// The mod answers CORS for file:// pages, the built-in analyzer host and any
// loopback origin; a page served from a LAN IP loads but its fetches fail.
const LIVE_BUILTIN_ORIGIN = 'https://sleepingcui.github.io';

function liveOriginAllowed() {
    if (window.location.protocol === 'file:') return true;
    const origin = String(window.location.origin || '');
    if (!origin || origin === 'null') return true;
    if (origin === LIVE_BUILTIN_ORIGIN) return true;
    try {
        return liveLoopbackHost(new URL(origin).hostname);
    } catch (err) {
        return false;
    }
}

function liveLoopbackHost(host) {
    const value = String(host == null ? '' : host).trim().toLowerCase();
    if (!value) return true;
    const bare = value.replace(/^\[/, '').replace(/\]$/, '');
    return bare === 'localhost' || bare === '127.0.0.1' || bare === '::1';
}

// An https page reaches loopback without complaint, because browsers treat
// those hosts as trustworthy; a LAN address is the case that gets blocked.
function liveMixedContentBlocked() {
    return window.location.protocol === 'https:' && !liveLoopbackHost(liveState.host);
}

// Accepts a bare port, host:port, or a bracketed IPv6 literal in ?live=.
function liveParseTarget(raw) {
    const text = String(raw == null ? '' : raw).trim();
    const target = { host: null, port: null };
    if (!text) return target;
    let host = null;
    let portText = text;
    if (text.charAt(0) === '[') {
        const end = text.indexOf(']');
        if (end > 0) {
            host = text.slice(1, end);
            portText = text.slice(end + 1).replace(/^:/, '');
        }
    } else {
        const colon = text.lastIndexOf(':');
        if (colon > 0) {
            host = text.slice(0, colon);
            portText = text.slice(colon + 1);
        }
    }
    const port = Number(portText);
    if (host && liveHostOk(host)) target.host = host;
    if (Number.isInteger(port) && port > 0 && port <= 65535) target.port = port;
    return target;
}

function liveLoadPrefs() {
    let stored = null;
    try {
        stored = JSON.parse(localStorage.getItem(LIVE_STORAGE_KEY) || 'null');
    } catch (err) {
        stored = null;
    }
    if (!stored || typeof stored !== 'object') return;
    const port = Number(stored.port);
    if (Number.isInteger(port) && port > 0 && port <= 65535) liveState.port = port;
    if (typeof stored.host === 'string' && liveHostOk(stored.host)) liveState.host = stored.host.trim();
    if (typeof stored.autoReconnect === 'boolean') liveState.autoReconnect = stored.autoReconnect;
    if (typeof stored.autoConnect === 'boolean') liveState.autoConnect = stored.autoConnect;
    if (typeof stored.followLatest === 'boolean') liveState.followLatest = stored.followLatest;
    if (stored.followWindow != null) liveState.followWindow = liveClampFollowWindow(stored.followWindow);
    if (stored.intervalMs != null) liveState.intervalMs = liveClampInterval(stored.intervalMs);
    liveState.stream = liveNormalizeStreamPrefs(stored.stream);
}

function liveClampInterval(value) {
    const ms = Math.round(Number(value));
    if (!Number.isFinite(ms)) return LIVE_DEFAULT_INTERVAL_MS;
    return Math.min(LIVE_MAX_INTERVAL_MS, Math.max(LIVE_MIN_INTERVAL_MS, ms));
}

// Seconds of hits kept behind the scatter's right edge while it follows.
function liveClampFollowWindow(value) {
    const seconds = Math.round(Number(value));
    if (!Number.isFinite(seconds)) return LIVE_FOLLOW_DEFAULT;
    return Math.min(LIVE_FOLLOW_MAX, Math.max(LIVE_FOLLOW_MIN, seconds));
}

// Percent zoom of the capture page; 100 leaves the scene untouched.
function liveClampStreamScale(value) {
    const scale = Math.round(Number(value));
    if (!Number.isFinite(scale)) return LIVE_STREAM_DEFAULT_SCALE;
    return Math.min(LIVE_STREAM_MAX_SCALE, Math.max(LIVE_STREAM_MIN_SCALE, scale));
}

// Anything read back from localStorage or a query string goes through here, so
// one corrupt field cannot take the rest of the view down with it.
function liveNormalizeStreamPrefs(raw) {
    const prefs = Object.assign({}, LIVE_STREAM_DEFAULTS);
    if (raw && typeof raw === 'object') {
        if (typeof raw.charts === 'string' && raw.charts.trim()) prefs.charts = raw.charts.trim();
        ['transparent', 'title'].forEach(key => {
            if (typeof raw[key] === 'boolean') prefs[key] = raw[key];
        });
        if (raw.theme === 'dark' || raw.theme === 'light' || raw.theme === 'auto') prefs.theme = raw.theme;
        if (raw.scale != null) prefs.scale = liveClampStreamScale(raw.scale);
        if (typeof raw.css === 'string') prefs.css = raw.css;
    }
    return prefs;
}

function liveSavePrefs() {
    try {
        localStorage.setItem(LIVE_STORAGE_KEY, JSON.stringify({
            host: liveState.host,
            port: liveState.port,
            intervalMs: liveState.intervalMs,
            autoReconnect: liveState.autoReconnect,
            autoConnect: liveState.autoConnect,
            followLatest: liveState.followLatest,
            followWindow: liveState.followWindow,
            stream: liveState.stream
        }));
    } catch (err) {
        // Private mode or a full quota: the choice still holds for this page.
    }
}

// The chart entries a stream URL can name: the two panels that are not charts
// (stats, judge) plus every registered chart section, in page order.
function liveStreamItems() {
    const items = [
        { key: 'stats', label: t('streamItemStats') },
        { key: 'judge', label: t('streamItemJudge') }
    ];
    CHART_SECTIONS.forEach(entry => items.push({ key: entry.key, label: t(entry.titleKey) }));
    return items;
}

// A stored charts value is a comma list. 'none' is the empty selection, 'all'
// means every item, and the old preset names expand to what they used to show;
// unknown names are kept so a URL naming a chart this build lacks still round-trips.
function liveParseStreamCharts(raw) {
    const wanted = new Set();
    const names = String(raw == null ? '' : raw).split(',')
        .map(name => name.trim().toLowerCase())
        .filter(Boolean);
    names.forEach(name => {
        if (name === 'none') return;
        if (name === 'all') {
            liveStreamItems().forEach(item => wanted.add(item.key));
            return;
        }
        (LIVE_STREAM_ALIASES[name] || [name]).forEach(key => wanted.add(key));
    });
    return wanted;
}

function liveSyncStreamContent() {
    const list = liveEl('streamContentList');
    if (!list) return;
    const wanted = liveParseStreamCharts(liveState.stream.charts);
    list.querySelectorAll('input[data-stream-key]').forEach(input => {
        input.checked = wanted.has(input.dataset.streamKey);
    });
}

// The labels are localized, so the list is rebuilt when the language changes;
// otherwise only the ticks move.
function liveRenderStreamContent() {
    const list = liveEl('streamContentList');
    if (!list) return;
    const focusedKey = document.activeElement && document.activeElement.dataset
        ? document.activeElement.dataset.streamKey
        : null;
    list.innerHTML = '';
    liveStreamItems().forEach(item => {
        const label = document.createElement('label');
        label.className = 'live-check stream-content-item';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.dataset.streamKey = item.key;
        const text = document.createElement('span');
        text.innerText = item.label;
        label.appendChild(input);
        label.appendChild(text);
        list.appendChild(label);
    });
    liveState.streamItemsLang = typeof currentLang === 'string' ? currentLang : '';
    liveSyncStreamContent();
    if (focusedKey) {
        const again = list.querySelector('input[data-stream-key="' + focusedKey + '"]');
        if (again) again.focus();
    }
}

function liveRefreshUi() {
    const toggle = liveEl('liveToggle');
    const panel = liveEl('livePanel');
    const status = liveEl('liveStatus');
    const dot = toggle && toggle.querySelector('.live-dot');
    const statusKey = LIVE_STATUS_KEYS[liveState.status] || LIVE_STATUS_KEYS.idle;

    if (dot) dot.dataset.state = liveState.status;
    if (toggle) {
        const label = `${t('liveTitle')} — ${t(statusKey)}`;
        toggle.classList.toggle('is-live', liveState.status === 'live');
        toggle.setAttribute('aria-expanded', String(liveState.panelOpen));
        toggle.title = label;
        toggle.setAttribute('aria-label', label);
    }
    if (panel) panel.hidden = !liveState.panelOpen;
    if (status) {
        let text = t(statusKey);
        if (liveState.active || liveState.status === 'ended') text += ' · ' + liveAddress();
        status.innerText = text;
        status.dataset.state = liveState.status;
    }

    const connectBtn = liveEl('liveConnect');
    const disconnectBtn = liveEl('liveDisconnect');
    if (connectBtn) connectBtn.hidden = liveState.active;
    if (disconnectBtn) disconnectBtn.hidden = !liveState.active;

    const hostInput = liveEl('liveHostInput');
    if (hostInput) {
        hostInput.disabled = liveState.active;
        if (document.activeElement !== hostInput) hostInput.value = liveState.host;
    }
    const portInput = liveEl('livePortInput');
    if (portInput) {
        portInput.disabled = liveState.active;
        if (document.activeElement !== portInput) portInput.value = String(liveState.port);
    }
    const autoReconnect = liveEl('liveAutoReconnect');
    if (autoReconnect) autoReconnect.checked = liveState.autoReconnect;
    const autoConnect = liveEl('liveAutoConnect');
    if (autoConnect) autoConnect.checked = liveState.autoConnect;

    const intervalInput = liveEl('liveIntervalInput');
    if (intervalInput && document.activeElement !== intervalInput) intervalInput.value = String(liveState.intervalMs);

    const followLatest = liveEl('liveFollowLatest');
    if (followLatest) followLatest.checked = liveState.followLatest;
    const followWindow = liveEl('liveFollowWindowInput');
    if (followWindow) {
        followWindow.disabled = !liveState.followLatest;
        if (document.activeElement !== followWindow) followWindow.value = String(liveState.followWindow);
    }

    const prefs = liveState.stream;
    const contentList = liveEl('streamContentList');
    if (contentList) {
        if (liveState.streamItemsLang !== (typeof currentLang === 'string' ? currentLang : '')) {
            liveRenderStreamContent();
        } else {
            liveSyncStreamContent();
        }
    }
    const transparent = liveEl('streamTransparent');
    if (transparent) transparent.checked = prefs.transparent;
    const showTitle = liveEl('streamShowTitle');
    if (showTitle) showTitle.checked = prefs.title;
    const themeSelect = liveEl('streamTheme');
    if (themeSelect && themeSelect.value !== prefs.theme) themeSelect.value = prefs.theme;
    const scaleInput = liveEl('streamScaleInput');
    if (scaleInput && document.activeElement !== scaleInput) scaleInput.value = String(prefs.scale);
    const customCss = liveEl('streamCustomCss');
    if (customCss && document.activeElement !== customCss) customCss.value = prefs.css;

    const stats = liveEl('liveStats');
    if (stats) {
        const showStats = liveState.active || liveState.hits > 0;
        stats.hidden = !showStats;
        if (showStats) {
            stats.innerText = t('liveHits')
                .replace('{hits}', liveState.hits.toLocaleString())
                .replace('{session}', String(liveState.session));
        }
    }

    const pauseBtn = liveEl('livePause');
    if (pauseBtn) {
        pauseBtn.hidden = !liveState.active;
        pauseBtn.innerText = liveState.paused ? t('liveResume') : t('livePause');
    }

    const hint = liveEl('liveHint');
    if (hint) {
        const failed = Boolean(liveState.error);
        const probeNotice = !failed && liveState.probeFoundPort
            ? t('liveProbeFoundPort').replace('{port}', String(liveState.probeFoundPort))
            : '';
        hint.hidden = liveState.active && !failed && !probeNotice;
        hint.innerText = failed
            ? `${t('liveStatusError')}: ${liveState.error}`
            : (probeNotice || t('liveHint'));
        hint.classList.toggle('is-error', failed);
    }
}

// Status changes and hit counts both land here; keeps the panel in step without
// re-rendering it on every single hit.
function liveTouchUi() {
    if (liveState.uiTimer) return;
    liveState.uiTimer = setTimeout(() => {
        liveState.uiTimer = null;
        liveRefreshUi();
    }, 400);
}

// The panel and the scatter settings are two views of one follow state: the
// panel edits it, the chart's own controls keep working as before.
function liveSyncScatterFollowControls() {
    const followBox = liveEl('scatterFollowLiveCheckbox');
    if (followBox) followBox.checked = liveState.followLatest;
    const windowInput = liveEl('scatterWindowInput');
    if (windowInput && document.activeElement !== windowInput) {
        windowInput.value = String(liveState.followWindow);
    }
    if (typeof syncScatterWindowVisibility === 'function') syncScatterWindowVisibility();
}

function liveRedrawScatter() {
    if (typeof clearScatterPinnedView === 'function') clearScatterPinnedView();
    if (typeof renderScatterChart === 'function') renderScatterChart();
}

function liveSetFollowLatest(enabled) {
    liveState.followLatest = Boolean(enabled);
    liveSavePrefs();
    liveRefreshUi();
    liveSyncScatterFollowControls();
    liveRedrawScatter();
}

function liveSetFollowWindow(value) {
    liveState.followWindow = liveClampFollowWindow(value);
    liveSavePrefs();
    liveRefreshUi();
    liveSyncScatterFollowControls();
    liveRedrawScatter();
    liveRefreshStreamUrl();
}

// stream.js owns the URL builder; the panel only asks it to re-render.
function liveRefreshStreamUrl() {
    if (typeof window.refreshStreamUrl === 'function') window.refreshStreamUrl();
}

function liveSetStreamPrefs(patch) {
    liveState.stream = liveNormalizeStreamPrefs(Object.assign({}, liveState.stream, patch));
    liveSavePrefs();
    liveRefreshUi();
    liveRefreshStreamUrl();
}

function liveSetStatus(status) {
    liveState.status = status;
    liveRefreshUi();
}

// ---------------------------------------------------------------------------
// View state
// ---------------------------------------------------------------------------

// A new session (or an unbridgeable gap) means every hit number and every unit
// choice from the previous run is meaningless: the page goes back to the empty
// state and waits for the header the server replays next.
function liveResetData() {
    liveState.header = null;
    liveState.slots = [];
    liveState.hits = 0;
    liveState.paused = false;
    liveState.dirty = false;
    liveState.forceNativeUnit = false;
    liveState.resyncs = 0;
    if (liveState.commitTimer) {
        clearTimeout(liveState.commitTimer);
        liveState.commitTimer = null;
    }
    if (typeof clearData === 'function') clearData();
}

function liveApplyHeader(event) {
    const data = event.data || {};
    liveState.header = data;
    liveState.session = Number(event.session) || liveState.session;
    liveState.hits = 0;
    liveState.paused = false;
    liveState.resyncs = 0;
    liveState.forceNativeUnit = true;
    liveState.status = 'live';
    liveState.error = '';
    activeRange = null;

    const count = Math.max(1, Number(data.playerCount) || 1);
    liveState.slots = [];
    for (let id = 0; id < count; id++) {
        liveState.slots.push({ tuples: [], timeFirst: true });
    }
    liveCommit();
}

function liveApplyHit(event) {
    if (liveState.status === 'ended') return;
    const tuple = event.d;
    if (!Array.isArray(tuple)) return;
    const player = Number(event.p);
    const id = Number.isInteger(player) && player >= 0 ? player : 0;

    while (liveState.slots.length <= id) {
        liveState.slots.push({ tuples: [], timeFirst: true });
    }
    liveState.slots[id].tuples.push(tuple);
    liveState.hits++;
    liveState.dirty = true;
    liveTouchUi();
    liveScheduleCommit();
}

function liveApplyEnd(event) {
    const hits = Number(event.hits);
    if (Number.isFinite(hits) && hits >= 0) liveState.hits = hits;
    // A timer armed by the last hits would rebuild the charts once more after
    // the run is done; the end commit below already draws the final state.
    if (liveState.commitTimer) {
        clearTimeout(liveState.commitTimer);
        liveState.commitTimer = null;
    }
    // The status has to settle before the commit: the scatter plot only follows
    // a running stream, so the finished run gets its whole view back.
    liveSetStatus('ended');
    liveCommit();
}

// Rebuilds the derived page state from the tuple streams collected so far.
// This is the live counterpart of the body of LoadFile(): same globals, same
// order, so nothing downstream needs to know the hits arrived over HTTP.
function liveCommit() {
    liveState.dirty = false;
    const header = liveState.header;
    if (!header) return;

    globalRawPlayers = liveState.slots;
    logIsAngle = header.isAngle === true;
    if (liveState.forceNativeUnit) {
        displayUnit = logIsAngle ? 'deg' : 'ms';
        liveState.forceNativeUnit = false;
    }

    globalPlayers = buildPlayerRecords(displayUnit);
    unitAvailability = computeUnitAvailability(globalPlayers);
    if (!unitAvailability[displayUnit]) {
        displayUnit = displayUnit === 'ms' ? 'deg' : 'ms';
        globalPlayers = buildPlayerRecords(displayUnit);
    }
    if (activePlayer >= globalPlayers.length) activePlayer = 0;
    globalOffsets = globalPlayers[activePlayer] || [];
    // Records are memoised against a version counter: without this bump every
    // range-aware chart would keep reading the previous commit's snapshot.
    invalidateSelection();

    const formatVersion = Number(header.formatVersion);
    currentMetaData = {
        versionText: Number.isFinite(formatVersion) ? `TimingShow JSON v${formatVersion}` : 'TimingShow JSON',
        songName: header.songName,
        levelPath: header.levelPath,
        timestamp: header.timestamp,
        bpm: header.bpm ?? null,
        speed: header.speed ?? null,
        pitch: header.pitch ?? null,
        isAngle: header.isAngle,
        hitMarginVersion: header.hitMarginVersion || null,
        judgeCodeVersion: header.judgeCodeVersion || null,
        difficulty: difficultyValue(header.difficulty),
        playerCount: liveState.slots.length,
        truncated: false
    };

    updateMetaInfo();
    calculateStaticStats();
    updateAllCharts();
    liveRefreshUi();
}

// Charts rebuild their datasets on every commit, so hits are coalesced into one
// render per interval instead of one per hit. The interval is user-controlled:
// a short one keeps the plots moving smoothly, a long one trades that for less
// drawing work on very large runs.
function liveScheduleCommit() {
    if (liveState.paused) return;
    if (liveState.commitTimer) return;
    liveState.commitTimer = setTimeout(liveFlushCommit, liveClampInterval(liveState.intervalMs));
}

function liveFlushCommit() {
    liveState.commitTimer = null;
    if (!liveState.dirty) return;
    // A background tab paints nothing; keep the hits and draw once on return.
    if (document.hidden) {
        liveState.commitTimer = setTimeout(liveFlushCommit, 1500);
        return;
    }
    liveCommit();
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

function liveHandleHello(event) {
    liveState.session = Number(event.session) || 0;
    liveState.status = 'live';
    liveState.error = '';

    if (event.reset) {
        liveState.lastSeq = 0;
        liveResetData();
    }
    liveRefreshUi();
}

function liveHandleLine(line) {
    let event;
    try {
        event = JSON.parse(line);
    } catch (err) {
        return;
    }
    if (!event || typeof event !== 'object') return;

    if (event.t === 'hello') {
        liveHandleHello(event);
        return;
    }

    if (event.seq != null) {
        const seq = Number(event.seq);
        if (!Number.isFinite(seq)) return;
        // Reconnects replay from the stored cursor, so a seq at or below it is
        // one this page has already applied.
        if (seq <= liveState.lastSeq) return;
        if (liveState.lastSeq > 0 && seq > liveState.lastSeq + 1) {
            // Something was lost in between (a server restart's fresh ring, or
            // a slow client whose queued lines were dropped). Patching a hole
            // would produce statistics that silently mix two runs, so start
            // clean. Bounded: if the ring cannot cover the session, accept the
            // gap rather than reconnect forever.
            liveState.resyncs++;
            if (liveState.resyncs <= LIVE_MAX_RESYNCS) throw liveResyncError();
        }
        liveState.lastSeq = seq;
    }

    switch (event.t) {
        case 'header':
            liveApplyHeader(event);
            break;
        case 'hit':
            liveApplyHit(event);
            break;
        case 'end':
            liveApplyEnd(event);
            break;
        default:
            // ping (and anything a newer server adds) only keeps the stream warm.
            break;
    }
}

async function liveStreamOnce() {
    const since = Math.max(0, Math.floor(liveState.lastSeq));
    const url = `http://${liveHostPart(liveState.host)}:${liveState.port}/live?since=${since}`;
    const controller = new AbortController();
    liveState.controller = controller;

    // The timer guards the handshake, not the stream: a healthy live response
    // stays open for the whole song.
    const connectTimer = setTimeout(() => controller.abort(), LIVE_CONNECT_TIMEOUT_MS);
    let response;
    try {
        response = await fetch(url, {
            cache: 'no-store',
            signal: controller.signal,
            headers: { Accept: 'application/x-ndjson' }
        });
    } finally {
        clearTimeout(connectTimer);
    }

    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (!response.body) throw new Error(t('liveUnsupported'));

    // The stream is up, so a failed probe no longer explains future errors.
    liveState.probeMissed = false;
    if (liveState.status !== 'live') liveSetStatus('live');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    try {
        for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            buffer += decoder.decode(chunk.value, { stream: true });

            let newline = buffer.indexOf('\n');
            while (newline >= 0) {
                const line = buffer.slice(0, newline).trim();
                buffer = buffer.slice(newline + 1);
                if (line) liveHandleLine(line);
                newline = buffer.indexOf('\n');
            }
        }
        buffer += decoder.decode();
        if (buffer.trim()) liveHandleLine(buffer.trim());
    } finally {
        // Also runs when liveHandleLine() throws for a resync, which is what
        // closes the abandoned response.
        try {
            await reader.cancel();
        } catch (err) {
            // Already closed by the abort that ended this stream.
        }
        if (liveState.controller === controller) liveState.controller = null;
    }
}

function liveSleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function liveErrorMessage(error) {
    if (!error) return t('liveStatusError');
    const message = String(error.message || error);
    // Chrome and Firefox word a refused fetch quite differently; the panel
    // should name the actual address and say why it is most likely failing.
    if (/failed to fetch|networkerror|load failed/i.test(message)) {
        if (liveMixedContentBlocked()) return t('liveMixedContent').replace('{address}', liveAddress());
        if (!liveOriginAllowed()) return t('liveCorsBlocked');
        if (liveState.probeMissed) return t('liveProbeMissing').replace('{address}', liveAddress());
        return t('liveConnectFailed').replace('{address}', liveAddress());
    }
    if (/\b403\b/.test(message)) return t('liveCorsBlocked');
    return message;
}

// One short probe before connecting: the mod may have bound a different port
// (0 = random, or a taken port shifted by up to +9). Failure is not fatal; the
// normal connect path then reports what went wrong.
async function liveProbeStatus(host, port, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
    try {
        const response = await fetch(`http://${liveHostPart(host)}:${port}/status`, {
            cache: 'no-store',
            signal: controller.signal,
            headers: { Accept: 'application/json' }
        });
        if (!response.ok) return null;
        return await response.json();
    } catch (err) {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

async function liveProbe(generation) {
    const requested = liveState.port;
    const deadline = Date.now() + LIVE_PROBE_TIMEOUT_MS;
    for (let offset = 0; offset <= LIVE_PROBE_SPAN; offset++) {
        const candidate = requested + offset;
        if (candidate > 65535) break;
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        const status = await liveProbeStatus(liveState.host, candidate, remaining);
        if (!liveState.active || liveState.loop !== generation) return;
        if (status && status.running === true) {
            const actual = Number(status.port);
            const port = Number.isInteger(actual) && actual > 0 && actual <= 65535 ? actual : candidate;
            liveState.port = port;
            liveState.probeFoundPort = port !== requested ? port : 0;
            liveState.probeMissed = false;
            liveSavePrefs();
            // The user may still be focused on the port box after pressing
            // Enter; the discovered port is the truth, so write it regardless.
            const portInput = liveEl('livePortInput');
            if (portInput) portInput.value = String(port);
            // The OBS URL carries the port, so adopt the discovered one there too.
            liveRefreshStreamUrl();
            liveRefreshUi();
            return;
        }
    }
    if (!liveState.active || liveState.loop !== generation) return;
    liveState.probeMissed = true;
}

async function liveStart(generation) {
    await liveProbe(generation);
    if (!liveState.active || liveState.loop !== generation) return;
    liveRunLoop(generation);
}

async function liveRunLoop(generation) {
    let attempt = 0;

    while (liveState.active && liveState.loop === generation) {
        try {
            await liveStreamOnce();
            attempt = 0;
            if (!liveState.active || liveState.loop !== generation) return;
            // A closed stream means the mod went away (disabled, game closed,
            // mod reloaded). Wait for it to come back like any dropped link.
            liveSetStatus('connecting');
        } catch (error) {
            if (!liveState.active || liveState.loop !== generation) return;
            if (error && error.name === 'LiveResync') {
                liveState.lastSeq = 0;
                liveResetData();
                continue;
            }
            if (error && error.name === 'AbortError') return;
            liveState.error = liveErrorMessage(error);
            // Retrying keeps the badge in the connecting state; a giving-up stop
            // is the only thing that turns it red.
            liveSetStatus(liveState.autoReconnect ? 'connecting' : 'error');
        }

        if (!liveState.active || liveState.loop !== generation) return;
        if (!liveState.autoReconnect) {
            liveStopStream('error');
            return;
        }
        attempt++;
        const wait = Math.min(10000, 400 * Math.pow(2, Math.min(attempt - 1, 5)));
        await liveSleep(wait);
    }
}

function liveConnect(port, host) {
    const next = Number(port);
    if (!Number.isInteger(next) || next <= 0 || next > 65535) {
        liveState.error = t('liveBadPort');
        liveSetStatus('error');
        return;
    }
    const nextHost = host == null ? liveState.host : String(host).trim();
    if (!liveHostOk(nextHost)) {
        liveState.error = t('liveBadHost');
        liveSetStatus('error');
        return;
    }
    liveState.host = nextHost;
    liveState.port = next;
    liveSavePrefs();
    // The OBS URL carries the address, so a reconnect has to update it.
    liveRefreshStreamUrl();
    liveStopStream('idle');
    liveResetData();

    liveState.active = true;
    liveState.lastSeq = 0;
    liveState.session = 0;
    liveState.error = '';
    liveState.status = 'connecting';
    liveState.probeFoundPort = 0;
    liveState.probeMissed = false;

    const generation = liveState.loop;
    liveRefreshUi();
    liveStart(generation);
}

function liveStopStream(status) {
    // Stop following before the last commit so the plot leaves the window and
    // fits what was collected; otherwise the chart stays cropped on a stream
    // that is no longer moving.
    liveState.active = false;
    liveState.status = status || 'idle';
    liveState.error = '';
    liveState.probeFoundPort = 0;
    liveState.loop++;
    if (liveState.dirty && liveState.header) liveCommit();
    if (liveState.commitTimer) {
        clearTimeout(liveState.commitTimer);
        liveState.commitTimer = null;
    }
    const controller = liveState.controller;
    liveState.controller = null;
    if (controller) {
        try {
            controller.abort();
        } catch (err) {
            // Already finished.
        }
    }
    liveRefreshUi();
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

function liveTogglePanel(open) {
    liveState.panelOpen = open;
    liveRefreshUi();
}

function liveConnectFromPanel() {
    const hostInput = liveEl('liveHostInput');
    const portInput = liveEl('livePortInput');
    liveConnect(
        portInput ? portInput.value : liveState.port,
        hostInput ? hostInput.value : liveState.host
    );
}

function liveInit() {
    liveLoadPrefs();
    liveRefreshUi();
    // The OBS panel is initialised before preferences are restored; rebuild its
    // URL now so a reloaded CSS value (and the other saved options) is included
    // even before the collapsible section is opened.
    liveRefreshStreamUrl();
    liveSyncScatterFollowControls();

    const toggle = liveEl('liveToggle');
    if (toggle) {
        toggle.addEventListener('click', event => {
            event.stopPropagation();
            liveTogglePanel(!liveState.panelOpen);
        });
    }

    const connectBtn = liveEl('liveConnect');
    if (connectBtn) connectBtn.addEventListener('click', liveConnectFromPanel);

    const disconnectBtn = liveEl('liveDisconnect');
    if (disconnectBtn) {
        disconnectBtn.addEventListener('click', () => liveStopStream('idle'));
    }

    const portInput = liveEl('livePortInput');
    const hostInput = liveEl('liveHostInput');
    [portInput, hostInput].forEach(input => {
        if (!input) return;
        input.addEventListener('keydown', event => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            liveConnectFromPanel();
        });
    });

    const autoReconnect = liveEl('liveAutoReconnect');
    if (autoReconnect) {
        autoReconnect.addEventListener('change', event => {
            liveState.autoReconnect = event.target.checked;
            liveSavePrefs();
        });
    }

    const autoConnect = liveEl('liveAutoConnect');
    if (autoConnect) {
        autoConnect.addEventListener('change', event => {
            liveState.autoConnect = event.target.checked;
            liveSavePrefs();
        });
    }

    const followLatest = liveEl('liveFollowLatest');
    if (followLatest) {
        followLatest.addEventListener('change', event => liveSetFollowLatest(event.target.checked));
    }

    const followWindow = liveEl('liveFollowWindowInput');
    if (followWindow) {
        followWindow.addEventListener('change', () => liveSetFollowWindow(followWindow.value));
    }

    // The scatter panel edits the same state; mirror it back into the live
    // panel and the stream URL instead of keeping two copies in sync by hand.
    const scatterFollow = liveEl('scatterFollowLiveCheckbox');
    if (scatterFollow) {
        scatterFollow.addEventListener('change', event => {
            liveState.followLatest = event.target.checked;
            liveSavePrefs();
            liveRefreshUi();
        });
    }

    const scatterWindow = liveEl('scatterWindowInput');
    if (scatterWindow) {
        scatterWindow.addEventListener('change', () => {
            liveState.followWindow = liveClampFollowWindow(scatterWindow.value);
            liveSavePrefs();
            liveRefreshUi();
            liveSyncScatterFollowControls();
            liveRefreshStreamUrl();
        });
    }

    const contentList = liveEl('streamContentList');
    if (contentList) {
        contentList.addEventListener('change', event => {
            const input = event.target.closest('input[data-stream-key]');
            if (!input) return;
            const checked = Array.prototype.slice
                .call(contentList.querySelectorAll('input[data-stream-key]'))
                .filter(box => box.checked)
                .map(box => box.dataset.streamKey);
            liveSetStreamPrefs({ charts: checked.length > 0 ? checked.join(',') : 'none' });
        });
    }

    const selectAll = liveEl('streamSelectAll');
    if (selectAll) selectAll.addEventListener('click', () => liveSetStreamPrefs({ charts: 'all' }));
    const selectNone = liveEl('streamSelectNone');
    if (selectNone) selectNone.addEventListener('click', () => liveSetStreamPrefs({ charts: 'none' }));

    [
        ['streamTransparent', 'transparent'],
        ['streamShowTitle', 'title']
    ].forEach(pair => {
        const box = liveEl(pair[0]);
        if (!box) return;
        box.addEventListener('change', event => {
            liveSetStreamPrefs({ [pair[1]]: event.target.checked });
        });
    });

    const streamTheme = liveEl('streamTheme');
    if (streamTheme) {
        streamTheme.addEventListener('change', () => liveSetStreamPrefs({ theme: streamTheme.value }));
    }

    const streamScale = liveEl('streamScaleInput');
    if (streamScale) {
        streamScale.addEventListener('change', () => {
            const scale = liveClampStreamScale(streamScale.value);
            streamScale.value = String(scale);
            liveSetStreamPrefs({ scale: scale });
        });
    }

    const streamCss = liveEl('streamCustomCss');
    if (streamCss) {
        streamCss.addEventListener('input', () => {
            liveSetStreamPrefs({ css: streamCss.value });
        });
    }

    const intervalInput = liveEl('liveIntervalInput');
    if (intervalInput) {
        intervalInput.addEventListener('change', () => {
            liveState.intervalMs = liveClampInterval(intervalInput.value);
            intervalInput.value = String(liveState.intervalMs);
            liveSavePrefs();
            liveRefreshStreamUrl();
            // Apply the new pace to the render that is already pending.
            if (liveState.dirty && liveState.commitTimer) {
                clearTimeout(liveState.commitTimer);
                liveState.commitTimer = null;
                liveScheduleCommit();
            }
        });
    }

    const pauseBtn = liveEl('livePause');
    if (pauseBtn) {
        pauseBtn.addEventListener('click', () => {
            liveState.paused = !liveState.paused;
            if (!liveState.paused) {
                liveState.dirty = true;
                liveCommit();
            } else {
                liveRefreshUi();
            }
        });
    }

    document.addEventListener('click', event => {
        if (!liveState.panelOpen) return;
        const menu = document.getElementById('liveMenu');
        if (menu && !event.composedPath().includes(menu)) liveTogglePanel(false);
    });

    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && liveState.panelOpen) liveTogglePanel(false);
    });

    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && liveState.dirty) liveCommit();
    });

    // Opening or importing a file takes the page over: the next live hit would
    // otherwise replace its charts with the stream mid-run.
    const baseLoadFile = LoadFile;
    LoadFile = function () {
        if (liveState.active) liveStopStream('idle');
        return baseLoadFile.apply(this, arguments);
    };

    // An explicit ?live= wins, then the stored auto-connect choice. A stream
    // view or a ?source= import manages its own connection and must not be
    // pre-empted here.
    const params = new URLSearchParams(window.location.search);
    const portParam = params.get('live');
    const hostParam = params.get('host');
    const explicitHost = hostParam && liveHostOk(hostParam) ? hostParam.trim() : '';
    if (portParam !== null) {
        const target = liveParseTarget(portParam);
        // An explicit &host= wins over the host embedded in ?live=.
        liveConnect(target.port || LIVE_DEFAULT_PORT, explicitHost || target.host || liveState.host);
    } else if (liveState.autoConnect && params.get('stream') !== '1' && params.get('source') === null) {
        liveConnect(liveState.port, explicitHost || liveState.host);
    }
}

// Language switches re-apply every data-i18n node from core.js; the panel's
// status line and counters are written by hand, so they are refreshed here.
if (typeof setLanguage === 'function') {
    const liveBaseSetLanguage = setLanguage;
    setLanguage = function (lang) {
        liveBaseSetLanguage(lang);
        liveRefreshUi();
    };
}

document.addEventListener('DOMContentLoaded', liveInit);
