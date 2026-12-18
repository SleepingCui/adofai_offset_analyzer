// charts-scatter.js -- the main offset-vs-hit scatter plot, plus the judgment
// windows drawn behind it.

// Judgment window bands for the scatter plot. The log header carries the game
// difficulty and every hit carries its floor's margin scale (v11), so the
// bands follow the windows that actually applied: the difficulty caps the pass
// ("too early" / "too late") window and the BPM at which the windows stop
// shrinking, and the margin scale multiplies what is left. This mirrors
// TimingShow's own HitWindowScale, which the game itself does not expose.
const JUDGE_BAND_MIN_WINDOW_MS = 25;
const JUDGE_BAND_XP_MIN_MS = 16.666666;

// Threshold BPM per difficulty tier, as the log stores them (0 lenient, 1
// normal, 2 strict). A tier's threshold is the BPM at which a 60-degree window
// reaches 20000 / threshold ms and stops shrinking, so the frozen pass window
// is 91 / 65 / 40 ms. The game names the first two as 220 and 310, but the
// windows themselves come from the exact values -- 20000 / 310 is 64.5 ms,
// half a millisecond tighter than the 65 the game actually uses.
const DIFFICULTY_THRESHOLD_BPM = [219.78, 307.69, 500];
const DIFFICULTY_DEFAULT = 1;

// While a live stream runs the plot follows the newest hit with a fixed window,
// the way TimingShow's in-game scatter scrolls: the window width stays put and
// the bullets slide past instead of the whole run being refitted every frame.
// A time axis measures the window in seconds, a hit axis in hits.
const LIVE_FOLLOW_WINDOW_HITS = 200;
const LIVE_FOLLOW_DEFAULT_SECONDS = 10;
const LIVE_FOLLOW_MIN_SECONDS = 2;
const LIVE_FOLLOW_MAX_SECONDS = 120;

// One run keeps one vertical scale: widening only, so the points do not jump
// vertically on every rebuild. A new session, player or unit starts it over.
let scatterFollowView = { key: null, yMin: null, yMax: null };

function readScatterWindowSeconds() {
    const input = document.getElementById('scatterWindowInput');
    const parsed = input ? Number(input.value) : NaN;
    if (!Number.isFinite(parsed)) return LIVE_FOLLOW_DEFAULT_SECONDS;
    return Math.min(LIVE_FOLLOW_MAX_SECONDS, Math.max(LIVE_FOLLOW_MIN_SECONDS, Math.round(parsed)));
}

// Anchors the follow window at the newest hit and walks back to the first one
// that still falls inside it. Chart.js gets min/max, so the window stays exactly
// as wide as asked while the newest hit always sits at the right edge.
function computeFollowWindow(useHitAxis, useTimeline, records) {
    const source = records || globalOffsets;
    const lastIndex = source.length - 1;
    if (lastIndex < 0) return null;
    const max = getChartX(source[lastIndex], lastIndex, useHitAxis);
    const min = Math.max(0, useTimeline
        ? max - readScatterWindowSeconds() * 1000
        : max - LIVE_FOLLOW_WINDOW_HITS);
    let start = 0;
    for (let index = lastIndex; index >= 0; index--) {
        if (getChartX(source[index], index, useHitAxis) < min) {
            start = index + 1;
            break;
        }
    }
    return { min, max, start };
}

function syncScatterWindowVisibility() {
    const follow = document.getElementById('scatterFollowLiveCheckbox');
    const row = document.getElementById('scatterWindowRow');
    if (!row) return;
    row.style.display = follow && follow.checked ? 'flex' : 'none';
}

// Zooming or panning during a live follow pins the view at whatever the user
// framed. Without this the rebuild that every new hit triggers would snap the
// scales back to the moving window and the gesture would appear to do nothing.
let scatterPinnedView = null;
let scatterPinnedKey = null;

function scatterLiveFollowing() {
    const follow = document.getElementById('scatterFollowLiveCheckbox');
    return !!(follow && follow.checked
        && typeof liveState !== 'undefined'
        && liveState.active === true
        && liveState.status === 'live');
}

function scatterViewKey() {
    const session = typeof liveState !== 'undefined' ? liveState.session : null;
    return session + '|' + activePlayer + '|' + displayUnit;
}

function captureScatterPinnedView(chart) {
    if (!chart || !chart.scales || !chart.scales.x || !chart.scales.y) return;
    if (!scatterLiveFollowing()) return;
    scatterPinnedView = {
        xMin: chart.scales.x.min,
        xMax: chart.scales.x.max,
        yMin: chart.scales.y.min,
        yMax: chart.scales.y.max
    };
    scatterPinnedKey = scatterViewKey();
    syncScatterFollowResume();
}

function clearScatterPinnedView() {
    if (!scatterPinnedView) return;
    scatterPinnedView = null;
    scatterPinnedKey = null;
    syncScatterFollowResume();
}

function syncScatterFollowResume() {
    const button = document.getElementById('scatterFollowResume');
    if (!button) return;
    button.hidden = !(scatterPinnedView && scatterLiveFollowing());
}

function scatterPinnedBounds() {
    if (!scatterPinnedView) return null;
    if (scatterPinnedKey !== scatterViewKey()) {
        clearScatterPinnedView();
        return null;
    }
    return scatterPinnedView;
}

// Rebuilding the chart under the pointer interrupts a pan or a wheel zoom, so
// the live refresh holds off while the canvas is being dragged and briefly after
// a wheel tick. Only a live follow needs the deferral: once the run has ended
// nothing schedules a rebuild, and re-rendering after the gesture would replace
// the zoom or pan the user just made with the default whole-run scales.
let scatterRenderHoldUntil = 0;
let scatterRenderHoldTimer = null;
let scatterRenderGuardBound = false;

function holdScatterRender(ms) {
    if (!scatterLiveFollowing()) return;
    scatterRenderHoldUntil = performance.now() + ms;
    if (scatterRenderHoldTimer) clearTimeout(scatterRenderHoldTimer);
    scatterRenderHoldTimer = setTimeout(() => {
        scatterRenderHoldTimer = null;
        renderScatterChart();
    }, ms + 30);
}

function bindScatterRenderGuard() {
    if (scatterRenderGuardBound) return;
    const canvas = document.getElementById('scatterChart');
    if (!canvas) return;
    scatterRenderGuardBound = true;
    canvas.addEventListener('pointerdown', () => holdScatterRender(60000), { passive: true });
    canvas.addEventListener('wheel', () => holdScatterRender(250), { passive: true });
    canvas.addEventListener('touchmove', () => holdScatterRender(250), { passive: true });
    const release = () => {
        if (scatterRenderHoldUntil > performance.now()) holdScatterRender(0);
    };
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
}

// A log that does not say which tier it ran on (older logs, CRPL2) is read as
// Normal, the same fallback TimingShow's log replay uses.
function bandDifficulty() {
    const difficulty = Number(currentMetaData && currentMetaData.difficulty);
    return Number.isInteger(difficulty) && difficulty >= 0 && difficulty <= DIFFICULTY_STRICT
        ? difficulty
        : DIFFICULTY_DEFAULT;
}

function bandThresholdBpm() {
    return DIFFICULTY_THRESHOLD_BPM[bandDifficulty()];
}

function bandPassBaseMs() {
    return 20000 / bandThresholdBpm();
}

// max(angle term, frozen base) x margin scale, never below 25 ms. The angle is
// the window's own: 30 degrees for Perfect, 45 for E/L Perfect, 60 for the pass
// edge. The base term is what freezes once the effective BPM passes the
// difficulty's threshold, and it is why harder tiers keep a tighter window at
// the same BPM.
function calcJudgeWindowMs(bpm, angle, baseMs, marginScale) {
    const scale = Number.isFinite(marginScale) && marginScale > 0 ? marginScale : 1;
    const angleTerm = 60000 / bpm * angle / 180;
    return Math.max(Math.max(angleTerm, baseMs) * scale, JUDGE_BAND_MIN_WINDOW_MS);
}

// The effective BPM the bands would have used before per-hit context existed:
// the header's BPM scaled by speed and pitch, or the difficulty threshold when
// the log does not say (old angle logs, CRPL2).
function headerEffectiveBpm() {
    const rawBpm = Number(currentMetaData && currentMetaData.bpm);
    const pitch = Number(currentMetaData && currentMetaData.pitch) > 0 ? Number(currentMetaData.pitch) : 1;
    const speed = Number(currentMetaData && currentMetaData.speed) > 0 ? Number(currentMetaData.speed) : 1;
    return rawBpm > 0 ? rawBpm * pitch * speed : bandThresholdBpm();
}

function judgeWindowsForBpm(bpm, marginScale) {
    return {
        perfect: calcJudgeWindowMs(bpm, 30, 20, marginScale),
        elPerfect: calcJudgeWindowMs(bpm, 45, 30, marginScale),
        pass: calcJudgeWindowMs(bpm, 60, bandPassBaseMs(), marginScale),
        xp: Math.max(60000 / bpm * 12.5 / 180 * (marginScale > 0 ? marginScale : 1), JUDGE_BAND_XP_MIN_MS)
    };
}

// A window edge in whatever unit the y axis uses. The window is defined in
// milliseconds, so in degree mode it has to be converted with the same segment
// BPM -- which is why the bands are segmented by BPM instead of using one
// header value.
function bandValue(valueMs, bpm) {
    return displayUnit === 'deg' ? msToAngle(valueMs, bpm) : valueMs;
}

// -> [{ bpm, marginScale, fromX, toX }], one entry per run of consecutive hits
// that share an effective BPM *and* a margin scale -- both change the window,
// so a stretch that changes either needs its own bands. A constant-BPM log is
// one segment, which keeps the old look. Old records without context borrow the
// header BPM and the run's dominant scale, like the bands always did.
const JUDGE_BAND_MAX_SEGMENTS = 60;

function buildJudgeBandSegments(records, useHitAxis) {
    const fallbackBpm = headerEffectiveBpm();
    const segments = [];

    for (let index = 0; index < records.length; index++) {
        const x = getChartX(records[index], index, useHitAxis);
        if (!Number.isFinite(x)) continue;

        const bpm = recordEffectiveBpm(records[index]) || fallbackBpm;
        if (!(bpm > 0)) continue;

        const marginScale = recordMarginScale(records[index]);
        const last = segments[segments.length - 1];
        const sameBpm = last && Math.abs(bpm - last.bpm) <= Math.max(1e-6, last.bpm * 1e-6);
        const sameScale = last && Math.abs(marginScale - last.marginScale) <= 1e-6;
        if (sameBpm && sameScale) {
            last.toX = x;
        } else {
            segments.push({ bpm, marginScale, fromX: x, toX: x });
        }
    }

    // Extend each stretch to where the next one starts, so the bands tile
    // without gaps that would read as unjudged hits.
    for (let i = 0; i < segments.length - 1; i++) {
        segments[i].toX = segments[i + 1].fromX;
    }

    if (segments.length > JUDGE_BAND_MAX_SEGMENTS) {
        // A chart with more changes than bands can carry: fall back to the
        // median BPM and the dominant margin scale over the whole run rather
        // than painting hundreds of boxes.
        const sorted = segments.map(segment => segment.bpm).sort((a, b) => a - b);
        const median = sorted[Math.floor(sorted.length / 2)];
        return [{
            bpm: median,
            marginScale: dominantMarginScale(records),
            fromX: segments[0].fromX,
            toX: segments[segments.length - 1].toX
        }];
    }
    return segments;
}

function buildJudgeBandAnnotations(records, useHitAxis, dynamicBands) {
    const annotations = {};
    // The bands only describe milliseconds when the page can produce them; an
    // angle-only log has no judging window to draw.
    if (!unitAvailability.ms) return annotations;

    // Static bands use the header BPM for the whole run, which is how they have
    // always looked. The opt-in mode splits them by each hit's own BPM, so a
    // chart that changes speed shows the window that actually applied.
    const segments = dynamicBands
        ? buildJudgeBandSegments(records, useHitAxis)
        : [{
            bpm: headerEffectiveBpm(),
            marginScale: dominantMarginScale(records),
            fromX: undefined,
            toX: undefined
        }];

    const addBand = (id, fromX, toX, bpm, fromMs, toMs, color) => {
        const box = {
            type: 'box',
            yMin: bandValue(fromMs, bpm),
            yMax: bandValue(toMs, bpm),
            backgroundColor: color,
            borderWidth: 0,
            // Keep the data points readable on top of the tinted bands.
            drawTime: 'beforeDatasetsDraw'
        };
        // Without bounds the box spans the whole axis, which is what the static
        // bands want.
        if (fromX !== undefined) box.xMin = fromX;
        if (toX !== undefined) box.xMax = toX;
        annotations[id] = box;
    };

    segments.forEach((segment, segmentIndex) => {
        const { bpm, marginScale, fromX, toX } = segment;
        const bands = judgeWindowsForBpm(bpm, marginScale);
        const suffix = `_s${segmentIndex}`;

        // Early/Late outermost, then E/L Perfect, Perfect and finally XPerfect:
        // later annotations paint on top of earlier ones.
        addBand('bandEarlyLateEarly' + suffix, fromX, toX, bpm, -bands.pass, -bands.elPerfect, CHART_COLORS.bandRed);
        addBand('bandEarlyLateLate' + suffix, fromX, toX, bpm, bands.elPerfect, bands.pass, CHART_COLORS.bandRed);
        addBand('bandElPerfectEarly' + suffix, fromX, toX, bpm, -bands.elPerfect, -bands.perfect, CHART_COLORS.bandYellow);
        addBand('bandElPerfectLate' + suffix, fromX, toX, bpm, bands.perfect, bands.elPerfect, CHART_COLORS.bandYellow);
        addBand('bandPerfect' + suffix, fromX, toX, bpm, -bands.perfect, bands.perfect, CHART_COLORS.bandGreen);
        addBand('bandXPerfect' + suffix, fromX, toX, bpm, -bands.xp, bands.xp, CHART_COLORS.bandBlue);
    });

    return annotations;
}

function renderScatterChart() {
    // The scatter plot follows the selection made in the range window, just
    // like every other chart there. On the main page there is no selection,
    // so getActiveRecords() hands back the whole run.
    const scatterRecords = getActiveRecords();
    if (scatterRecords.length === 0) return;

    const scatterCounts = new Array(16).fill(0);
    let scatterSum = 0;
    scatterRecords.forEach(item => {
        if (scatterCounts[item[1]] !== undefined) scatterCounts[item[1]]++;
        if (!isNaN(item[0])) scatterSum += item[0];
    });
    const scatterAvg = scatterSum / scatterRecords.length;

    bindScatterRenderGuard();
    if (performance.now() < scatterRenderHoldUntil) return;

    const filterContainer = document.getElementById('scatterFilterContainer');
    if (filterContainer) filterContainer.style.display = 'flex';

    const unit = getUnit();
    const unit1 = document.getElementById('rangeUnit1');
    const unit2 = document.getElementById('rangeUnit2');
    if (unit1) unit1.innerText = unit.trim();
    if (unit2) unit2.innerText = unit.trim();

    const { lowerBound, upperBound } = calculateOutlierBounds(scatterRecords);
    const useHitAxis = document.getElementById('scatterUseHitCheckbox')?.checked === true;
    const useTimeline = !useHitAxis && hasTimelineData();
    // Follow only makes sense while data is still arriving; a finished run keeps
    // the usual whole-run fit so nothing is hidden behind the window.
    const followLive = scatterLiveFollowing();
    const pinnedView = followLive ? scatterPinnedBounds() : null;
    const followWindow = followLive && !pinnedView ? computeFollowWindow(useHitAxis, useTimeline, scatterRecords) : null;
    const renderStart = followWindow ? followWindow.start : 0;
    const showBands = document.getElementById('scatterShowBandsCheckbox')?.checked === true;
    const dynamicBands = document.getElementById('scatterDynamicBandsCheckbox')?.checked === true;
    syncDynamicBandsVisibility();
    syncScatterWindowVisibility();
    const annotations = showBands
        ? buildJudgeBandAnnotations(scatterRecords, useHitAxis, dynamicBands)
        : {};

    // Tempo-change guides sit above the bands but share their annotation
    // container, so one rebuild covers both switches.
    if (document.getElementById('scatterBpmMarksCheckbox')?.checked === true) {
        Object.assign(annotations, buildBpmChangeMarkers(scatterRecords, useHitAxis));
    }
    const datasetsMap = {};
    getDisplayOrder().forEach(i => {
        if ((i === 12 || i === 10) && (!scatterCounts[i] || scatterCounts[i] === 0)) return;
        
        const definition = getMarginDefinition(i);
        datasetsMap[i] = {
            label: definition.label,
            data: [],
            borderColor: definition.color,
            backgroundColor: definition.color + 'CC',
            pointRadius: pointSize,
            pointHoverRadius: pointSize * 2,
            showLine: false,
            parsing: false,
            normalized: true
        };
    });

    let ignoredCount = 0;
    let inRangeCount = 0;

    // The badges describe the same selected records as the plot, even while a
    // live viewport shows only its newest window.
    for (let index = 0; index < scatterRecords.length; index++) {
        const yValue = scatterRecords[index][0];
        const isOutlier = (yValue < lowerBound || yValue > upperBound);
        if (ignoreOutliers && isOutlier) ignoredCount++;
        // Counted independently of the outlier filter: this badge reports the
        // range filter alone, mirroring how ignoredCountBadge reports outliers.
        const withinRange = !(minOffsetFilter !== null && yValue < minOffsetFilter)
            && !(maxOffsetFilter !== null && yValue > maxOffsetFilter);
        if (withinRange && !isNaN(yValue)) inRangeCount++;
    }

    for (let index = renderStart; index < scatterRecords.length; index++) {
        const item = scatterRecords[index];
        const yValue = item[0];
        const marginType = item[1];
        const isOutlier = (yValue < lowerBound || yValue > upperBound);
        if (ignoreOutliers && isOutlier) continue;
        if (minOffsetFilter !== null && yValue < minOffsetFilter) continue;
        if (maxOffsetFilter !== null && yValue > maxOffsetFilter) continue;

        if (datasetsMap[marginType]) {
            datasetsMap[marginType].data.push({
                x: getChartX(item, index, useHitAxis),
                y: yValue,
                // Carried so the tooltip can describe this particular hit
                // without a second lookup by hit number.
                hit: item
            });
        }
    }

    const badgeEl = document.getElementById('ignoredCountBadge');
    if (badgeEl) {
        if (ignoreOutliers && ignoredCount > 0) {
            badgeEl.innerText = (t('ignoredCount') || `已隐藏 ${ignoredCount} 个点`).replace('{count}', ignoredCount);
            badgeEl.style.display = 'inline-block';
        } else {
            badgeEl.style.display = 'none';
        }
    }

    const rangeBadgeEl = document.getElementById('inRangeCountBadge');
    if (rangeBadgeEl) {
        if (minOffsetFilter !== null || maxOffsetFilter !== null) {
            rangeBadgeEl.innerText = (t('inRangeCount') || `范围内 ${inRangeCount} 个点`).replace('{count}', inRangeCount);
            rangeBadgeEl.style.display = 'inline-block';
        } else {
            rangeBadgeEl.style.display = 'none';
        }
    }

        const finalDatasets = Object.values(datasetsMap);

    let displayAvg = scatterAvg;
    if (scatterRecords.length > 0) {
        const avgLineData = [];
        let runningSum = 0;
        let runningCount = 0;

        for (let index = renderStart; index < scatterRecords.length; index++) {
            const yValue = scatterRecords[index][0];
            if (!isNaN(yValue)) {
                if (ignoreOutliers && (yValue < lowerBound || yValue > upperBound)) continue;
                if (minOffsetFilter !== null && yValue < minOffsetFilter) continue;
                if (maxOffsetFilter !== null && yValue > maxOffsetFilter) continue;

                runningSum += yValue;
                runningCount++;
                avgLineData.push({ x: getChartX(scatterRecords[index], index, useHitAxis), y: runningSum / runningCount });
            }
        }

        // The dashed line and the average marker both describe what the plot is
        // showing, so a follow window averages its own points rather than the
        // whole run.
        if (followLive && !pinnedView && runningCount > 0) displayAvg = runningSum / runningCount;

        finalDatasets.push({
            label: 'Avg',
            type: 'line',
            data: avgLineData,
            borderColor: CHART_COLORS.meanLine,
            borderWidth: 2,
            pointRadius: 0,
            fill: false,
            tension: 0.1,
            showLine: true,
            hidden: showDynamicAvg 
        });
    }
    
    // Follow mode pins the scale: the y range covers what is on screen and only
    // widens within a run, so rebuilding every frame does not rescale the plot.
    let followYBounds = null;
    if (followLive && !pinnedView) {
        let yMin = Infinity;
        let yMax = -Infinity;
        finalDatasets.forEach(dataset => {
            if (dataset.label === 'Avg') return;
            dataset.data.forEach(point => {
                if (point.y < yMin) yMin = point.y;
                if (point.y > yMax) yMax = point.y;
            });
        });
        if (Number.isFinite(yMin) && Number.isFinite(yMax)) {
            const pad = Math.max(4, (yMax - yMin) * 0.12);
            const session = typeof liveState !== 'undefined' ? liveState.session : null;
            const key = session + '|' + activePlayer + '|' + displayUnit;
            if (scatterFollowView.key !== key || scatterFollowView.yMin === null) {
                scatterFollowView = { key: key, yMin: yMin - pad, yMax: yMax + pad };
            } else {
                scatterFollowView.yMin = Math.min(scatterFollowView.yMin, yMin - pad);
                scatterFollowView.yMax = Math.max(scatterFollowView.yMax, yMax + pad);
            }
            followYBounds = { min: scatterFollowView.yMin, max: scatterFollowView.yMax };
        }
    }

    // Bands are added first so the reference lines stay on top of them.
    annotations.line0ms = {
        type: 'line',
        yMin: 0,
        yMax: 0,
        borderColor: CHART_COLORS.zeroLine,
        borderWidth: 1.5,
        label: {
            display: true,
            content: `0${unit}`,
            position: 'start',
            backgroundColor: 'rgba(0,0,0,0.6)',
            color: '#fff',
            font: { size: 10 }
        }
    };
    annotations.lineAvg = {
        type: 'line',
        yMin: displayAvg,
        yMax: displayAvg,
        borderColor: CHART_COLORS.meanLine,
        borderWidth: 2,
        borderDash: [5, 5],
        label: {
            display: true,
            content: `Avg: ${displayAvg >= 0 ? '+' : ''}${displayAvg.toFixed(2)}${unit}`,
            position: 'end',
            backgroundColor: CHART_COLORS.meanLabelBg,
            color: '#fff',
            font: { size: 10, weight: 'bold' }
        }
    };

    hideScatterTooltip();
    if (myChart) {
        myChart.destroy();
    }
    syncScatterFollowResume();

    const ctx = document.getElementById('scatterChart').getContext('2d');
    
    myChart = new Chart(ctx, {
        type: 'scatter',
        data: { datasets: finalDatasets },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            spanGaps: true,
            layout: {
                padding: {
                    bottom: 40
                }
            },
            scales: {
                x: {
                    title: { display: true, text: useTimeline ? t('timeX') : t('keyX'), color: CHART_COLORS.axisTitle },
                    grid: { color: CHART_COLORS.grid },
                    ticks: { color: CHART_COLORS.axisTick },
                    ...(pinnedView
                        ? { min: pinnedView.xMin, max: pinnedView.xMax }
                        : followWindow ? { min: followWindow.min, max: followWindow.max } : {})
                },
                y: {
                    title: { display: true, text: t('offsetX') + ` (${unit.trim()})`, color: CHART_COLORS.axisTitle },
                    grid: { color: CHART_COLORS.grid },
                    ticks: { color: CHART_COLORS.axisTick },
                    ...(pinnedView
                        ? { min: pinnedView.yMin, max: pinnedView.yMax }
                        : followYBounds ? { min: followYBounds.min, max: followYBounds.max } : {})
                }
            },
            plugins: {
                legend: {
                    position: 'top',
                    labels: { color: CHART_COLORS.legend, boxWidth: 12, font: { size: 14 }, padding: 15 }
                },
                tooltip: {
                    enabled: false,
                    external: context => updateScatterTooltip(context, useTimeline, unit)
                },
                zoom: {
                    pan: {
                        enabled: true,
                        mode: 'xy',
                        threshold: 5,
                        onPanComplete: ({ chart }) => captureScatterPinnedView(chart)
                    },
                    zoom: {
                        wheel: { enabled: true, speed: 0.08 },
                        pinch: { enabled: true },
                        mode: 'xy',
                        onZoomComplete: ({ chart }) => captureScatterPinnedView(chart)
                    }
                },
                annotation: {
                    annotations: annotations
                }
            }
        }
    });
}
