// app.js -- file loading, page lifecycle (clear / re-render everything) and
// all DOM event wiring. Loaded last, after every chart and parser above it.

document.getElementById('resetZoom').addEventListener('click', () => {
    clearScatterPinnedView();
    resetAllChartZoom();
});

function clearData() {
    globalOffsets = [];
    globalPlayers = [];
    globalRawPlayers = [];
    logIsAngle = false;
    displayUnit = 'ms';
    unitAvailability = { ms: true, deg: false };
    activePlayer = 0;
    globalAvg = 0;
    globalStdDev = 0;
    globalCounts = {};
    currentMetaData = null;
    currentLogFileName = '';
    metaExpanded = false;
    if (typeof setActiveHistoryId === 'function') setActiveHistoryId(null);
    minOffsetFilter = null;
    maxOffsetFilter = null;
    ignoreOutliers = false;

    // Axis expansion is a view option, not part of the run: clear it with the
    // data so the next import starts from the same cropped default.
    CHART_SECTIONS.forEach(entry => {
        if (entry.axisCrop) entry.showOutOfRange = false;
    });
    document.querySelectorAll('input[data-show-out-of-range]').forEach(input => {
        input.checked = false;
    });

    // The selection is derived from the run and dies with it. Dropped here
    // rather than left to the next import to invalidate, so that anything
    // reading the range on an empty page sees "whole run" instead of a stale
    // span of hit numbers.
    activeRange = null;
    invalidateSelection();

    // Give the modules their own cleanup before the hardcoded block below runs.
    // The original charts still clear themselves further down, and each one
    // gives up its block as it moves onto the hook.
    CHART_SECTIONS.forEach(entry => {
        if (typeof entry.onClear === 'function') entry.onClear();
    });

    const filterContainer = document.getElementById('scatterFilterContainer');
    if (filterContainer) filterContainer.style.display = 'none';
    const xaccFilterContainer = document.getElementById('xaccFilterContainer');
    if (xaccFilterContainer) xaccFilterContainer.style.display = 'none';
    const comboFilterContainer = document.getElementById('comboFilterContainer');
    if (comboFilterContainer) comboFilterContainer.style.display = 'none';
    const rollingFilterContainer = document.getElementById('rollingFilterContainer');
    if (rollingFilterContainer) rollingFilterContainer.style.display = 'none';
    const bpmFilterContainer = document.getElementById('bpmFilterContainer');
    if (bpmFilterContainer) bpmFilterContainer.style.display = 'none';
    const bpmSegmentsEl = document.getElementById('bpmSegments');
    if (bpmSegmentsEl) bpmSegmentsEl.innerHTML = '';
    const floorNoteEl = document.getElementById('floorNote');
    if (floorNoteEl) {
        floorNoteEl.innerText = '';
        floorNoteEl.style.display = 'none';
    }

    const minInput = document.getElementById('minOffsetInput');
    const maxInput = document.getElementById('maxOffsetInput');
    if (minInput) minInput.value = '';
    if (maxInput) maxInput.value = '';

    const checkbox = document.getElementById('ignoreOutliersCheckbox');
    if (checkbox) checkbox.checked = false;

    const scatterUseHitCheckbox = document.getElementById('scatterUseHitCheckbox');
    if (scatterUseHitCheckbox) scatterUseHitCheckbox.checked = false;
    const scatterShowBandsCheckbox = document.getElementById('scatterShowBandsCheckbox');
    if (scatterShowBandsCheckbox) scatterShowBandsCheckbox.checked = true;
    const scatterDynamicBandsCheckbox = document.getElementById('scatterDynamicBandsCheckbox');
    if (scatterDynamicBandsCheckbox) scatterDynamicBandsCheckbox.checked = false;
    const scatterShowHitDetailsCheckbox = document.getElementById('scatterShowHitDetailsCheckbox');
    if (scatterShowHitDetailsCheckbox) scatterShowHitDetailsCheckbox.checked = false;
    syncDynamicBandsVisibility();
    const xaccUseHitCheckbox = document.getElementById('xaccUseHitCheckbox');
    if (xaccUseHitCheckbox) xaccUseHitCheckbox.checked = true;
    const comboUseHitCheckbox = document.getElementById('comboUseHitCheckbox');
    if (comboUseHitCheckbox) comboUseHitCheckbox.checked = false;
    const missUseHitCheckbox = document.getElementById('missUseHitCheckbox');
    if (missUseHitCheckbox) missUseHitCheckbox.checked = false;
    const rollingUseHitCheckbox = document.getElementById('rollingUseHitCheckbox');
    if (rollingUseHitCheckbox) rollingUseHitCheckbox.checked = false;
    const bpmUseHitCheckbox = document.getElementById('bpmUseHitCheckbox');
    if (bpmUseHitCheckbox) bpmUseHitCheckbox.checked = false;
    const bpmSpeedCheckbox = document.getElementById('bpmSpeedCheckbox');
    if (bpmSpeedCheckbox) bpmSpeedCheckbox.checked = false;
    const bpmCbpmCheckbox = document.getElementById('bpmCbpmCheckbox');
    if (bpmCbpmCheckbox) bpmCbpmCheckbox.checked = false;
    const bpmKpsCheckbox = document.getElementById('bpmKpsCheckbox');
    if (bpmKpsCheckbox) bpmKpsCheckbox.checked = false;
    const scatterBpmMarksCheckbox = document.getElementById('scatterBpmMarksCheckbox');
    if (scatterBpmMarksCheckbox) scatterBpmMarksCheckbox.checked = false;
    const rollingBpmMarksCheckbox = document.getElementById('rollingBpmMarksCheckbox');
    if (rollingBpmMarksCheckbox) rollingBpmMarksCheckbox.checked = false;

    const badgeEl = document.getElementById('ignoredCountBadge');
    if (badgeEl) badgeEl.style.display = 'none';

    const distAxisCropBadge = document.getElementById('distAxisCropBadge');
    if (distAxisCropBadge) distAxisCropBadge.style.display = 'none';

    for (let i = 0; i <= 15; i++) globalCounts[i] = 0;

    document.getElementById('statTotal').innerText = '-';
    document.getElementById('statPerfectCombo').innerText = '-';
    document.getElementById('statXPerfectCombo').innerText = '-';
    document.getElementById('xaccValue').innerText = 'XACC: -';
    document.getElementById('pureNumbersContainer').innerHTML = '';
    document.getElementById('distributionStats').innerHTML = '';
    const distributionShapeStats = document.getElementById('distributionShapeStats');
    if (distributionShapeStats) distributionShapeStats.innerHTML = '';
    const showDistributionNormalFit = document.getElementById('showDistributionNormalFit');
    if (showDistributionNormalFit) showDistributionNormalFit.checked = false;
    const comboStatsEl = document.getElementById('comboStats');
    if (comboStatsEl) comboStatsEl.innerHTML = '';
    const comboLegendEl = document.getElementById('comboLegend');
    if (comboLegendEl) comboLegendEl.innerHTML = '';
    const judgementStripEl = document.getElementById('judgementStrip');
    if (judgementStripEl) judgementStripEl.innerHTML = '';
    const judgementLegendEl = document.getElementById('judgementLegend');
    if (judgementLegendEl) judgementLegendEl.innerHTML = '';
    const rollingStatsEl = document.getElementById('rollingStats');
    if (rollingStatsEl) rollingStatsEl.innerHTML = '';
    const bpmStatsEl = document.getElementById('bpmStats');
    if (bpmStatsEl) bpmStatsEl.innerHTML = '';
    const returnStatsEl = document.getElementById('returnStats');
    if (returnStatsEl) returnStatsEl.innerHTML = '';
    const returnAxisCropBadge = document.getElementById('returnAxisCropBadge');
    if (returnAxisCropBadge) returnAxisCropBadge.style.display = 'none';
    document.getElementById('jsonFile').value = '';
    document.getElementById('statUR').innerText = '-';
    document.getElementById('statRatio').innerText = '-';
    document.getElementById('statXPRatio').innerText = '-';

    updateMetaInfo();

    hideScatterTooltip();
    hideMissTooltip();
    if (myChart) { myChart.destroy(); myChart = null; }
    if (xaccChart) { xaccChart.destroy(); xaccChart = null; }
    if (distributionChart) { distributionChart.destroy(); distributionChart = null; }
    if (comboChart) { comboChart.destroy(); comboChart = null; }
    if (rollingChart) { rollingChart.destroy(); rollingChart = null; }
    if (bpmChart) { bpmChart.destroy(); bpmChart = null; }
    if (returnChart) { returnChart.destroy(); returnChart = null; }

    // Back to the empty state: no data, no chart frames.
    updatePageState();
    if (typeof saveChartState === 'function') saveChartState();
}

document.getElementById('clearData').addEventListener('click', clearData);

function updateAllCharts() {
    // Sections are shown before anything renders: Chart.js sizes itself off its
    // container, so rendering into a hidden one would leave a 0x0 canvas behind.
    updatePageState();
    if (globalOffsets.length === 0) return;

    const rangeMode = typeof isRangeAnalysisWindowOpen === 'function' && isRangeAnalysisWindowOpen();
    CHART_SECTIONS.forEach(entry => {
        if (rangeMode || entry.visible) entry.render();
    });
}

// One parse path for the main import and the second log used by the replay
// comparison. Returns the same shape LoadFile has always consumed; throws with a
// user-facing message when the bytes are not a log the page understands.
async function readLogFile(file) {
    const fileName = file.name.toLowerCase();

    if (fileName.endsWith('.json')) {
        const data = readJsonLog(await file.text());
        if (!data) throw new Error(t('unknownFormat'));
        return data;
    }

    if (fileName.endsWith('.crpl2')) {
        if (typeof Crpl2 === 'undefined') {
            throw new Error('crpl2/concrpl2.js library is not loaded!');
        }
        const arrayBuffer = await file.arrayBuffer();
        const { json } = await Crpl2.toTimingshow(arrayBuffer, file.name);
        const parsed = JSON.parse(json);

        return {
            header: {
                songName: parsed.songName,
                levelPath: parsed.levelPath,
                // CRPL2 stamps milliseconds where TimingShow stamps seconds.
                timestamp: parsed.timestamp / 1000,
                bpm: null,
                speed: null,
                pitch: null,
                isAngle: true,
                versionText: 'CRPL2',
                hitMarginVersion: null,
                judgeCodeVersion: null
            },
            players: [{ tuples: parsed.offsets, timeFirst: false }],
            playerCount: 1,
            truncated: false
        };
    }

    const arrayBuffer = await file.arrayBuffer();
    let fileData = new Uint8Array(arrayBuffer);
    const isGzip = fileName.endsWith('.gz') || (fileData.length > 2 && fileData[0] === 0x1F && fileData[1] === 0x8B);
    let gzipTruncated = false;
    if (isGzip) {
        if (typeof pako === 'undefined') {
            throw new Error('pako library is not loaded!');
        }
        const unwrapped = gunzipLog(fileData);
        fileData = unwrapped.bytes;
        gzipTruncated = unwrapped.truncated;
    }

    const data = parseTlogData(fileData);
    if (gzipTruncated) data.truncated = true;
    return data;
}

async function LoadFile(file, options) {
    if (!file) return;
    const loadOptions = options || {};
    // A fresh import starts with no active history card; a reopen keeps its
    // card highlighted while the file is parsed.
    if (!loadOptions.historyId && typeof setActiveHistoryId === 'function') {
        setActiveHistoryId(null);
    }

    try {
        const data = await readLogFile(file);
        currentLogFileName = file.name;

        // The raw streams are kept so the records can be rebuilt in the other
        // unit. processOffsetRecords numbers the hits of the stream it is given,
        // so the pass has to run per player: a shared pass would carry the hit
        // axis across players and make the second player's first hit look like a
        // continuation of the first's. At least one slot even when the file
        // names none: a log cut off before the first player array is still worth
        // showing -- its header, and the note that it was truncated -- and the
        // panel is driven by there being a log at all rather than by records
        // existing.
        const slotCount = Math.max(data.playerCount, 1);
        globalRawPlayers = [];
        for (let id = 0; id < slotCount; id++) {
            globalRawPlayers.push(data.players[id] || null);
        }
        logIsAngle = data.header.isAngle === true;

        // Logs start in their native unit. The other one is offered only when
        // every hit can be converted; see computeUnitAvailability().
        displayUnit = logIsAngle ? 'deg' : 'ms';
        globalPlayers = buildPlayerRecords(displayUnit);
        unitAvailability = computeUnitAvailability(globalPlayers);
        if (!unitAvailability[displayUnit]) {
            displayUnit = displayUnit === 'ms' ? 'deg' : 'ms';
            globalPlayers = buildPlayerRecords(displayUnit);
        }
        activePlayer = 0;
        globalOffsets = globalPlayers[0];

        // Hit numbers from the previous file mean nothing against this one, and
        // a stale range is invisible when it goes wrong: every range-aware chart
        // would simply come up empty and the import would look like it failed.
        activeRange = null;
        invalidateSelection();

        currentMetaData = {
            versionText: data.header.versionText,
            songName: data.header.songName,
            levelPath: data.header.levelPath,
            timestamp: data.header.timestamp,
            bpm: data.header.bpm ?? null,
            speed: data.header.speed ?? null,
            pitch: data.header.pitch ?? null,
            isAngle: data.header.isAngle,
            hitMarginVersion: data.header.hitMarginVersion || null,
            judgeCodeVersion: data.header.judgeCodeVersion || null,
            difficulty: data.header.difficulty ?? -1,
            playerCount: data.playerCount,
            truncated: data.truncated === true
        };

        if (typeof appSettings !== 'undefined' && appSettings.autoExpandMeta) {
            metaExpanded = true;
        }
        updateMetaInfo();
        calculateStaticStats();

        // One history entry per import. The same call updates the existing
        // entry when a file is reopened from the rail, instead of duplicating
        // it. The log bytes are copied into IndexedDB asynchronously, so the
        // charts do not wait for storage.
        if (typeof recordHistoryEntry === 'function') {
            try {
                recordHistoryEntry(file, {
                    source: loadOptions.source || 'import',
                    historyId: loadOptions.historyId || null
                });
            } catch (historyError) {
                // History is a convenience; a storage failure must not abort
                // the charts for a log that parsed fine.
                console.warn('History entry was not recorded:', historyError);
            }
        }

        updateAllCharts();
        return true;

    } catch (err) {
        showAppAlert(t('parseFailed') + '\n' + err.message);
        console.error(err);
        return false;
    }
}

// Which player the page is analysing. Switching is a re-point of globalOffsets
// at another array built during import: every chart, the stat cards and the
// selection read that one variable, so nothing else has to know a player can
// change.
function setActivePlayer(playerId) {
    const id = Math.round(Number(playerId));
    if (!Number.isFinite(id) || id < 0 || id >= globalPlayers.length || id === activePlayer) return;

    activePlayer = id;
    globalOffsets = globalPlayers[id];

    // A hit number identifies a hit inside one player's stream; kept across the
    // switch it would silently select a different set of hits.
    activeRange = null;
    invalidateSelection();

    updateMetaInfo();
    calculateStaticStats();
    updateAllCharts();
}

function handleRangeInput() {
    let minVal = parseFloat(document.getElementById('minOffsetInput').value);
    let maxVal = parseFloat(document.getElementById('maxOffsetInput').value);

    if (!isNaN(minVal) && !isNaN(maxVal) && minVal > maxVal) {
        [minVal, maxVal] = [maxVal, minVal];
    }

    minOffsetFilter = isNaN(minVal) ? null : minVal;
    maxOffsetFilter = isNaN(maxVal) ? null : maxVal;

    renderScatterChart();
}

document.getElementById('minOffsetInput')?.addEventListener('input', handleRangeInput);
document.getElementById('maxOffsetInput')?.addEventListener('input', handleRangeInput);

document.getElementById('ignoreOutliersCheckbox')?.addEventListener('change', (e) => {
    ignoreOutliers = e.target.checked;
    renderScatterChart();
});

document.getElementById('scatterUseHitCheckbox')?.addEventListener('change', () => {
    renderScatterChart();
});

// The dynamic-band switch only means something while the bands themselves are
// drawn, so it is hidden with them.
function syncDynamicBandsVisibility() {
    const showBands = document.getElementById('scatterShowBandsCheckbox');
    const label = document.getElementById('dynamicBandsLabel');
    if (!label) return;
    label.style.display = showBands && showBands.checked ? 'flex' : 'none';
}

document.getElementById('scatterShowBandsCheckbox')?.addEventListener('change', () => {
    syncDynamicBandsVisibility();
    renderScatterChart();
});

document.getElementById('scatterDynamicBandsCheckbox')?.addEventListener('change', () => {
    renderScatterChart();
});

syncDynamicBandsVisibility();

document.getElementById('scatterFollowLiveCheckbox')?.addEventListener('change', (event) => {
    if (!event.target.checked) clearScatterPinnedView();
    syncScatterWindowVisibility();
    renderScatterChart();
});

document.getElementById('scatterWindowInput')?.addEventListener('change', () => {
    clearScatterPinnedView();
    renderScatterChart();
});

document.getElementById('scatterFollowResume')?.addEventListener('click', () => {
    clearScatterPinnedView();
    renderScatterChart();
});

syncScatterWindowVisibility();

document.getElementById('pointSizeSlider')?.addEventListener('input', (e) => {
    pointSize = parseInt(e.target.value, 10) || 1;

    const valueEl = document.getElementById('pointSizeValue');
    if (valueEl) valueEl.innerText = `${pointSize} px`;

    // Update the live chart in place: rebuilding the datasets on every slider
    // step would be too slow for large logs.
    if (!myChart) {
        renderScatterChart();
        return;
    }
    myChart.data.datasets.forEach(ds => {
        if (ds.type === 'line') return; // Avg line has no points
        ds.pointRadius = pointSize;
        ds.pointHoverRadius = pointSize * 2;
    });
    myChart.update('none');
});

document.getElementById('xaccUseHitCheckbox')?.addEventListener('change', () => {
    renderXaccChart();
});

document.getElementById('comboUseHitCheckbox')?.addEventListener('change', () => {
    renderComboChart();
});

document.getElementById('missUseHitCheckbox')?.addEventListener('change', () => {
    renderMissChart();
});

document.getElementById('rollingUseHitCheckbox')?.addEventListener('change', () => {
    renderRollingChart();
});

document.getElementById('rollingBpmMarksCheckbox')?.addEventListener('change', () => {
    renderRollingChart();
});

document.getElementById('scatterBpmMarksCheckbox')?.addEventListener('change', () => {
    renderScatterChart();
});

document.getElementById('bpmUseHitCheckbox')?.addEventListener('change', () => {
    renderBpmChart();
});

['bpmSpeedCheckbox', 'bpmCbpmCheckbox', 'bpmKpsCheckbox'].forEach(id => {
    document.getElementById(id)?.addEventListener('change', () => {
        renderBpmChart();
    });
});

document.getElementById('rollingWindowSlider')?.addEventListener('input', (e) => {
    const valueEl = document.getElementById('rollingWindowValue');
    if (valueEl) valueEl.innerText = e.target.value;

    if (!rollingChart) {
        renderRollingChart();
        return;
    }

    // Refresh the three series in place: rebuilding 10k-point datasets on every
    // slider step would be too slow to drag.
    const records = getActiveRecords();
    const points = buildRollingPoints(
        computeRollingStats(records, getRollingWindowSize()),
        isRollingHitAxis(),
        records
    );
    rollingChart.data.datasets[0].data = points.upper;
    rollingChart.data.datasets[1].data = points.mean;
    rollingChart.data.datasets[2].data = points.lower;
    rollingChart.update('none');
});

document.getElementById('chartConfigToggle')?.addEventListener('click', (e) => {
    e.stopPropagation();
    setScatterSettingsOpen(false);
    setChartConfigOpen(document.getElementById('chartConfigPanel')?.hidden === true);
});

document.getElementById('scatterSettingsToggle')?.addEventListener('click', (e) => {
    e.stopPropagation();
    setChartConfigOpen(false);
    setScatterSettingsOpen(document.getElementById('scatterSettingsPanel')?.hidden === true);
});

document.getElementById('chartConfigShowAll')?.addEventListener('click', () => {
    CHART_SECTIONS.forEach(entry => setChartVisible(entry.key, true));
    renderChartConfigList();
});

document.getElementById('emptyImport')?.addEventListener('click', () => {
    document.getElementById('jsonFile').click();
});

document.getElementById('chartConfigReset')?.addEventListener('click', () => {
    CHART_SECTIONS.forEach(entry => {
        if (entry.axisCrop) setChartShowOutOfRange(entry.key, false);
        setChartVisible(entry.key, entry.defaultVisible);
    });
    resetChartOrder();
    renderChartConfigList();
});

document.querySelectorAll('input[data-show-out-of-range]').forEach(input => {
    input.addEventListener('change', () => {
        setChartShowOutOfRange(input.dataset.showOutOfRange, input.checked);
    });
});

document.getElementById('showDistributionNormalFit')?.addEventListener('change', () => {
    if (globalOffsets.length > 0) renderDistributionChart();
});

// The menu closes on an outside click or Escape, the way a corner popover is
// expected to behave. The check goes through composedPath, not contains(): the
// reorder buttons rebuild the list they live in, so by the time the click
// bubbles here the target is already detached and contains() would report an
// outside click, folding the panel shut on every reorder.
document.addEventListener('click', (e) => {
    const config = document.getElementById('chartConfig');
    if (config && !e.composedPath().includes(config)) setChartConfigOpen(false);
});

document.addEventListener('click', (e) => {
    const anchor = document.getElementById('scatterSettingsAnchor');
    const panel = document.getElementById('scatterSettingsPanel');
    if (!anchor || !panel || panel.hidden) return;
    if (!e.composedPath().includes(anchor)) setScatterSettingsOpen(false);
});

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        setChartConfigOpen(false);
        setScatterSettingsOpen(false);
    }
});

document.getElementById('btnResetRange')?.addEventListener('click', () => {
    const minInput = document.getElementById('minOffsetInput');
    const maxInput = document.getElementById('maxOffsetInput');
    if (minInput) minInput.value = '';
    if (maxInput) maxInput.value = '';
    
    minOffsetFilter = null;
    maxOffsetFilter = null;

    renderScatterChart();
});

document.getElementById('jsonFile').addEventListener('change', function(e) {
    LoadFile(e.target.files[0]);
    e.target.value = '';
});

// Language is a toolbar button with a small popover, so it needs the same
// outside-click / Escape handling as the other menus on the page.
const langMenu = document.getElementById('langMenu');
const langToggle = document.getElementById('langToggle');
const langMenuPanel = document.getElementById('langMenuPanel');

function setLanguageMenuOpen(open) {
    if (!langToggle || !langMenuPanel) return;
    langMenuPanel.hidden = !open;
    langToggle.setAttribute('aria-expanded', String(open));
}

if (langToggle && langMenuPanel) {
    langToggle.addEventListener('click', function() {
        setLanguageMenuOpen(langMenuPanel.hidden);
    });

    langMenuPanel.addEventListener('click', function(e) {
        const option = e.target.closest('.lang-option');
        if (!option) return;
        setLanguage(option.dataset.lang);
        setLanguageMenuOpen(false);
        langToggle.focus();
    });

    document.addEventListener('click', function(e) {
        if (!langMenuPanel.hidden && !langMenu.contains(e.target)) {
            setLanguageMenuOpen(false);
        }
    });

    document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape' && !langMenuPanel.hidden) {
            setLanguageMenuOpen(false);
            langToggle.focus();
        }
    });
}

document.getElementById('unitSelect')?.addEventListener('change', function(e) {
    setDisplayUnit(e.target.value);
});

// Theme is resolved by an inline <head> script before first paint; this only
// wires the toggle and re-syncs the canvas palette with style.css.
document.getElementById('themeToggle')?.addEventListener('click', function() {
    toggleTheme();
});

['dragenter', 'dragover', 'dragleave', 'drop'].forEach(eventName => {
    document.body.addEventListener(eventName, e => e.preventDefault(), false);
});

document.body.addEventListener('drop', function(e) {
    const dt = e.dataTransfer;
    if (dt && dt.files && dt.files.length > 0) {
        LoadFile(dt.files[0]);
    }
});

async function loadSourceFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const source = params.get('source');
    if (!source) return;

    try {
        const sourceUrl = new URL(source);
        const isLoopback = sourceUrl.protocol === 'http:' &&
            (sourceUrl.hostname === '127.0.0.1' || sourceUrl.hostname === 'localhost');
        if (!isLoopback) throw new Error('Only loopback sources are allowed');

        const response = await fetch(sourceUrl.toString(), { cache: 'no-store' });
        if (!response.ok) throw new Error(`Bridge returned HTTP ${response.status}`);

        const blob = await response.blob();
        const fileName = params.get('name') || 'timingshow.log';
        await LoadFile(new File([blob], fileName, { type: blob.type || 'application/octet-stream' }), { source: 'server' });

        // Keep the page URL shareable and prevent accidental re-import on refresh.
        const cleanUrl = window.location.pathname + window.location.hash;
        window.history.replaceState({}, document.title, cleanUrl);
    } catch (error) {
        console.error('Automatic log import failed:', error);
        showAppAlert(`${t('autoImportFailed')}\n${error.message}`);
    }
}

document.addEventListener('DOMContentLoaded', () => {
    const metaToggle = document.getElementById('metaToggle');
    if (metaToggle) {
        metaToggle.addEventListener('click', () => {
            metaExpanded = !metaExpanded;
            updateMetaInfo();
        });
    }
    setTheme(currentTheme, false);
    applySavedChartState();
    setLanguage(currentLang);
    updatePageState();
    loadSourceFromUrl();
});
