// A stripped-down render of the analyzer for OBS browser sources. It reuses the
// whole page -- and with it the live pipeline -- and only trims what a capture
// should not show. Everything is driven by the query string, so every browser
// source can show its own panels:
//
//   ?stream=1&charts=stats,judge,scatter
//       stats      the four stat cards
//       judge      the judgment counts strip
//       overview   stats + judge
//       all        every chart
//       judgement  the judgment pie chart
//       none       nothing (an empty scene)
//       any other name is a chart key (scatter, miss, rolling, heatmap, ...)
//   &bg=transparent    drop the page and panel backgrounds (OBS overlays)
//   &title=1           keep the page title
//   &theme=dark|light  &lang=zh|en|kr
//   &interval=100      render interval in ms, &window=10 rolling seconds
//   &scale=125         zoom the page (percent; for a 1080p capture canvas)
//   &css=...           custom CSS injected after the built-in stylesheet
//                      (URL-encoded; the live panel builds this for you)
//
// The connection badge in the corner shows up on its own only when something
// is wrong (a failed attempt or a dropped stream); it stays out of the scene
// while the stream is healthy so OBS never captures it.
//
// Without ?live=PORT the view connects to the default port on its own, so a
// source URL can be as short as stream.html?charts=scatter.
(function () {
    'use strict';

    var params = new URLSearchParams(window.location.search);

    // Custom rules go into a real <style> element after style.css, so ordinary
    // CSS rules win at equal specificity. textContent keeps the CSS as text:
    // a literal "</style>" inside it cannot break out into markup.
    function injectCustomCss(raw) {
        var css = (raw || '').trim();
        if (!css) return;
        var style = document.createElement('style');
        style.id = 'streamCustomCssStyle';
        style.textContent = css;
        document.head.appendChild(style);
    }
    injectCustomCss(params.get('css'));

    if (params.get('stream') !== '1' && params.get('stream') !== 'true') {
        // The regular page carries the panel that explains how to build a
        // stream URL: the feature would otherwise only be found by reading code.
        initStreamPanel();
        return;
    }

    var DEFAULT_CHARTS = ['stats', 'judge', 'scatter'];
    var ALIASES = {
        overview: ['stats', 'judge'],
        margins: ['judge'],
        judgement: ['pie']
    };

    function parseCharts(raw) {
        var names = (raw || '').split(',').map(function (name) {
            return name.trim().toLowerCase();
        }).filter(Boolean);
        if (names.length === 0) {
            names = DEFAULT_CHARTS.slice();
        }
        var wanted = new Set();
        names.forEach(function (name) {
            if (name === 'none') return;
            if (name === 'all') {
                CHART_SECTIONS.forEach(function (entry) { wanted.add(entry.key); });
                wanted.add('stats');
                wanted.add('judge');
                return;
            }
            (ALIASES[name] || [name]).forEach(function (key) { wanted.add(key); });
        });
        return wanted;
    }

    var wanted = parseCharts(params.get('charts'));
    var hasCharts = CHART_SECTIONS.some(function (entry) { return wanted.has(entry.key); });
    var theme = (params.get('theme') || '').toLowerCase();
    var body = document.body;

    if (theme === 'dark' || theme === 'light') {
        // Applied before the first paint; app.js resolves the stored theme later,
        // so keep the same value for its setTheme call on DOMContentLoaded.
        document.documentElement.setAttribute('data-theme', theme);
    }

    body.classList.add('stream-mode');
    body.classList.toggle('stream-title', params.get('title') === '1');
    body.classList.toggle('stream-transparent', (params.get('bg') || '').toLowerCase() === 'transparent');
    body.classList.toggle('stream-no-charts', !hasCharts);
    body.classList.toggle('stream-hide-stats', !wanted.has('stats'));
    body.classList.toggle('stream-hide-judge', !wanted.has('judge'));

    // ?scale= zooms the whole capture page, which is the quickest way to make a
    // 1080p scene read from the back of the room. Chromium (and therefore OBS)
    // applies a root zoom as a page zoom, so a 100vh scene still covers the
    // source; --stream-scale lets the stylesheet divide viewport units by it,
    // since CSS zoom scales lengths but leaves vw/vh at their unscaled size.
    var scaleParam = Number(params.get('scale'));
    var pageScale = Number.isFinite(scaleParam) && scaleParam > 0
        ? (scaleParam > 10 ? scaleParam / 100 : scaleParam)
        : 1;
    pageScale = Math.min(3, Math.max(0.5, pageScale));
    document.documentElement.style.zoom = pageScale === 1 ? '' : String(pageScale);
    document.documentElement.style.setProperty('--stream-scale', String(pageScale));

    // A few charts stretch to fill the scene; dozens would each collapse to a
    // sliver, so past this many they keep their natural height and scroll.
    var chartSectionCount = CHART_SECTIONS.filter(function (entry) {
        return wanted.has(entry.key);
    }).length;
    body.classList.toggle('stream-many-charts', chartSectionCount > 3);

    var statusBadge = null;

    // Loading the page starts in "connecting" on purpose; only a repeated
    // attempt after a failure or after a live session has begun means the
    // connection actually went wrong.
    function statusIsUnexpected() {
        if (liveState.status === 'error') return true;
        if (liveState.status !== 'connecting') return false;
        return Boolean(liveState.error) || liveState.session > 0 || liveState.hits > 0;
    }

    function refreshStatus() {
        if (!statusBadge) {
            return;
        }
        var visible = statusIsUnexpected();
        statusBadge.hidden = !visible;
        if (!visible) {
            statusBadge.removeAttribute('data-state');
            statusBadge.textContent = '';
            return;
        }
        var key = LIVE_STATUS_KEYS[liveState.status] || LIVE_STATUS_KEYS.idle;
        var text = t(key);
        if (liveState.active && liveState.hits > 0) {
            text += ' \u00b7 ' + t('liveHits')
                .replace('{hits}', liveState.hits.toLocaleString())
                .replace('{session}', String(liveState.session));
        }
        statusBadge.dataset.state = liveState.status;
        statusBadge.innerText = text;
    }

    function attachStatusBadge() {
        statusBadge = document.createElement('div');
        statusBadge.className = 'stream-status';
        statusBadge.id = 'streamStatus';
        document.body.appendChild(statusBadge);
        var baseRefreshUi = liveRefreshUi;
        liveRefreshUi = function () {
            baseRefreshUi();
            refreshStatus();
        };
        refreshStatus();
    }

    function applyCharts() {
        // entry.visible is the render switch updatePageState reads; using it
        // instead of setChartVisible keeps this out of the saved chart config.
        CHART_SECTIONS.forEach(function (entry) {
            entry.visible = wanted.has(entry.key);
        });
    }

    function applyTuning() {
        var interval = Number(params.get('interval'));
        if (interval > 0 && window.isFinite(interval)) {
            liveState.intervalMs = liveClampInterval(interval);
        }
        var seconds = Number(params.get('window'));
        var input = document.getElementById('scatterWindowInput');
        if (input && seconds > 0 && window.isFinite(seconds)) {
            var min = Number(input.min) || LIVE_FOLLOW_MIN_SECONDS;
            var max = Number(input.max) || LIVE_FOLLOW_MAX_SECONDS;
            var value = Math.min(max, Math.max(min, Math.round(seconds)));
            input.value = String(value);
            // Keep the panel and the next generated URL on the same window.
            liveState.followWindow = value;
        }
    }

    document.addEventListener('DOMContentLoaded', function () {
        if (theme === 'dark' || theme === 'light') {
            setTheme(theme, false);
        }
        if (Object.prototype.hasOwnProperty.call(I18N_STRINGS, (params.get('lang') || '').toLowerCase())) {
            setLanguage(params.get('lang').toLowerCase());
        }

        applyCharts();
        applyTuning();
        updatePageState();

        attachStatusBadge();

        // live.js already connects when ?live= is present; a stream view without
        // data is useless, so fall back to the default port.
        if (!liveState.active) {
            var target = (typeof liveParseTarget === 'function')
                ? liveParseTarget(params.get('live'))
                : { host: null, port: null };
            var hostParam = params.get('host');
            var host = (hostParam && typeof liveHostOk === 'function' && liveHostOk(hostParam))
                ? hostParam.trim()
                : (target.host || (typeof LIVE_DEFAULT_HOST === 'string' ? LIVE_DEFAULT_HOST : '127.0.0.1'));
            liveConnect(target.port || LIVE_DEFAULT_PORT, host);
        }
    });
    // Builds the URL the live panel hands to OBS, so a pasted source keeps the
    // chosen panels, the tuning and the address the mod actually listens on.
    // index.html, not './': on a file:// page a directory URL lists the folder.
    function buildStreamUrl() {
        var url = new URL(window.location.href);
        url.hash = '';
        url.search = '';
        var prefs = (typeof liveState !== 'undefined' && liveState.stream) || {
            charts: 'overview', transparent: true, title: false, theme: 'auto', scale: 100
        };
        var port = (typeof liveState !== 'undefined' && liveState.port) ||
            (typeof LIVE_DEFAULT_PORT === 'number' ? LIVE_DEFAULT_PORT : 17832);
        var host = (typeof liveState !== 'undefined' && liveState.host) ||
            (typeof LIVE_DEFAULT_HOST === 'string' ? LIVE_DEFAULT_HOST : '127.0.0.1');
        var query = new URLSearchParams();
        query.set('stream', '1');
        query.set('charts', prefs.charts || 'none');
        if (prefs.transparent !== false) query.set('bg', 'transparent');
        if (prefs.title) query.set('title', '1');
        if (prefs.theme && prefs.theme !== 'auto') query.set('theme', prefs.theme);
        if (prefs.scale && prefs.scale !== 100) query.set('scale', String(prefs.scale));
        var customCss = (prefs.css || '').trim();
        if (customCss) query.set('css', customCss);
        query.set('live', String(port));
        // Keep the OBS URL default short; only a non-loopback host has to travel.
        if (host !== '127.0.0.1') query.set('host', host);
        // OBS has its own localStorage, so the panel's tuning has to travel in
        // the URL or the source would render at this browser's defaults.
        if (typeof liveState !== 'undefined') {
            if (liveState.followWindow) query.set('window', String(liveState.followWindow));
            if (liveState.intervalMs) query.set('interval', String(liveState.intervalMs));
        }
        if (typeof currentLang === 'string') query.set('lang', currentLang);
        url.search = query.toString();
        return url.toString();
    }

    function copyStreamUrl(input, button) {
        var url = input.value;
        var done = function () { flashCopyLabel(button); };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(url).then(done, function () { fallbackCopyStreamUrl(input, done); });
            return;
        }
        fallbackCopyStreamUrl(input, done);
    }

    // file:// pages and older browsers have no clipboard API.
    function fallbackCopyStreamUrl(input, done) {
        var readonly = input.hasAttribute('readonly');
        input.removeAttribute('readonly');
        input.select();
        try {
            document.execCommand('copy');
        } finally {
            if (readonly) input.setAttribute('readonly', 'readonly');
        }
        done();
    }

    function flashCopyLabel(button) {
        if (!button) return;
        button.innerText = t('streamCopied');
        clearTimeout(button.streamFlashTimer);
        button.streamFlashTimer = setTimeout(function () {
            button.innerText = t('streamCopy');
        }, 1400);
    }

    function initStreamPanel() {
        var details = document.getElementById('liveStreamDetails');
        var input = document.getElementById('streamUrlInput');
        var copyButton = document.getElementById('streamCopy');
        var openLink = document.getElementById('streamOpen');
        if (!details || !input) return;

        function refresh() {
            var url = buildStreamUrl();
            input.value = url;
            input.title = url;
            if (openLink) openLink.setAttribute('href', url);
        }

        // live.js owns the panel controls (it knows the preferences); the URL is
        // rebuilt whenever any of them changes.
        window.refreshStreamUrl = refresh;

        // Opened later than page load, so refresh to pick up a port the user
        // connected to in the meantime.
        details.addEventListener('toggle', function () {
            if (details.open) refresh();
        });
        if (copyButton) {
            copyButton.addEventListener('click', function () {
                copyStreamUrl(input, copyButton);
            });
        }
        var baseSetLanguage = window.setLanguage;
        if (typeof baseSetLanguage === 'function') {
            window.setLanguage = function () {
                baseSetLanguage.apply(this, arguments);
                refresh();
            };
        }
        refresh();
    }
})();
