// stats-diagnostics.js -- pure calculations behind the four diagnostic panels.
//
// The functions only read record arrays and never touch the DOM or Chart.js.
// Each one is range-aware by construction: pass the records of the active
// selection and every count, segment and correlation describes that selection.

// The red outer band used by the "severe" panel in the replay report.
const DIAG_SEVERE_CODES = [0, 1, 7, 8];

// Display groups for the 100% judgement composition. Perfect and Perfect+ are
// deliberately merged: they differ only by a raw-code version, not by timing.
// Colours sit between the dark and light chart surfaces so the same legend is
// legible in either theme. Unknown / non-tap codes are kept as their own slice
// so every context always adds up to 100%.
const DIAG_JUDGE_GROUPS = [
    { key: 'tooEarly', label: 'Too Early', codes: [0], color: '#a23c52' },
    { key: 'veryEarly', label: 'Very Early', codes: [1], color: '#e06c78' },
    { key: 'earlyPerfect', label: 'Early Perfect', codes: [2], color: '#e6a55c' },
    { key: 'perfect', label: 'Perfect / Perfect+', codes: [3, 5], color: '#6d8fc9' },
    { key: 'xperfect', label: 'XPerfect', codes: [4], color: '#1fb5a3' },
    { key: 'latePerfect', label: 'Late Perfect', codes: [6], color: '#9a7ad0' },
    { key: 'veryLate', label: 'Very Late', codes: [7], color: '#b7796f' },
    { key: 'tooLate', label: 'Too Late', codes: [8], color: '#6b344f' },
    { key: 'other', label: 'Other', codes: [9, 10, 11, 12, 13, 14, 15], color: '#7d8794' }
];

const DIAG_JUDGE_NAMES = {
    0: 'Too Early', 1: 'Very Early', 2: 'Early Perfect', 3: 'Perfect',
    4: 'XPerfect', 5: 'Perfect+', 6: 'Late Perfect', 7: 'Very Late',
    8: 'Too Late', 9: 'Multipress', 10: 'FailMiss', 11: 'FailOverload',
    12: 'Auto', 13: 'OverPress', 14: 'Midspin', 15: 'FailedFloor'
};

function diagJudgeName(code) {
    return DIAG_JUDGE_NAMES[code] || 'Unknown';
}

function diagIsSevere(code) {
    return DIAG_SEVERE_CODES.includes(code);
}

function diagMean(values) {
    if (!values.length) return null;
    let sum = 0;
    for (let i = 0; i < values.length; i++) sum += values[i];
    return sum / values.length;
}

function diagPopulationSigma(values, mean) {
    if (!values.length) return null;
    const mu = mean === undefined ? diagMean(values) : mean;
    let sumSquares = 0;
    for (let i = 0; i < values.length; i++) {
        const delta = values[i] - mu;
        sumSquares += delta * delta;
    }
    return Math.sqrt(Math.max(0, sumSquares / values.length));
}

function diagHitNumber(item, fallbackIndex) {
    return Number.isFinite(item[REC.INDEX]) ? item[REC.INDEX] + 1 : fallbackIndex + 1;
}

function diagMsValues(records) {
    return records.map(item => item[REC.MS]).filter(Number.isFinite);
}

function diagUrFromMs(msValues) {
    if (!msValues.length) return null;
    const mean = diagMean(msValues);
    const sigma = diagPopulationSigma(msValues, mean);
    return Number.isFinite(sigma) ? sigma * 10 : null;
}

// ---------------------------------------------------------------------------
// Figure 3 -- equal-hit decile performance
// ---------------------------------------------------------------------------

function computePhaseDiagnostics(records, requestedSegments) {
    const n = records.length;
    const requested = Math.max(1, Math.floor(Number.isFinite(requestedSegments) ? requestedSegments : 10));
    if (n === 0) {
        return {
            n: 0, segments: [], overallUr: null, overallXPerfect: null,
            severeCount: 0, overallSevereRate: null, lateSevereShare: null
        };
    }

    const count = Math.min(requested, n);
    const overallUr = diagUrFromMs(diagMsValues(records));
    let xpTotal = 0;
    let severeTotal = 0;
    const segments = [];

    for (let i = 0; i < count; i++) {
        const start = Math.floor(i * n / count);
        const end = Math.floor((i + 1) * n / count);
        const slice = records.slice(start, end);
        const msValues = diagMsValues(slice);
        let xp = 0;
        let severe = 0;
        slice.forEach(item => {
            if (item[REC.JUDGE] === 4) xp++;
            if (diagIsSevere(item[REC.JUDGE])) severe++;
        });
        xpTotal += xp;
        severeTotal += severe;
        segments.push({
            index: i + 1,
            startIndex: start,
            endIndex: end - 1,
            fromHit: diagHitNumber(records[start], start),
            toHit: diagHitNumber(records[end - 1], end - 1),
            hits: slice.length,
            ur: diagUrFromMs(msValues),
            meanMs: msValues.length ? diagMean(msValues) : null,
            xpCount: xp,
            xpRate: xp / slice.length,
            severeCount: severe,
            severeRate: severe / slice.length
        });
    }

    // "Late 20%" is the final fifth of the equal-hit segments itself, so it is
    // not rounded differently at tiny sample sizes.
    const lateSegmentCount = Math.max(1, Math.ceil(count * 0.2));
    const lateStartIndex = Math.floor(n * (count - lateSegmentCount) / count);
    let lateSevere = 0;
    for (let i = lateStartIndex; i < n; i++) {
        if (diagIsSevere(records[i][REC.JUDGE])) lateSevere++;
    }

    return {
        n,
        segments,
        overallUr,
        overallXPerfect: xpTotal / n,
        severeCount: severeTotal,
        overallSevereRate: severeTotal / n,
        lateSevereCount: lateSevere,
        lateSevereShare: severeTotal > 0 ? lateSevere / severeTotal : null,
        lateSevereRate: (n - lateStartIndex) > 0 ? lateSevere / (n - lateStartIndex) : null
    };
}

// ---------------------------------------------------------------------------
// Figure 4 -- contiguous BPM stretches as bubbles
// ---------------------------------------------------------------------------

function diagBpmDiffers(a, b) {
    return Math.abs(a - b) > Math.max(1e-6, Math.max(Math.abs(a), Math.abs(b)) * 1e-6);
}

function computeBpmBubbles(records, options) {
    const opts = options || {};
    const minHits = Number.isFinite(opts.minHits) && opts.minHits > 0 ? Math.floor(opts.minHits) : 16;
    const fallbackBpm = Number.isFinite(opts.fallbackBpm) && opts.fallbackBpm > 0 ? opts.fallbackBpm : null;
    const n = records.length;
    if (n === 0) {
        return { n: 0, minHits, isMs: false, unit: '', segments: [], points: [],
            totalSegments: 0, eligibleCount: 0 };
    }

    const isMs = records.some(item => Number.isFinite(item[REC.MS]));
    const runs = [];
    let current = null;
    for (let index = 0; index < n; index++) {
        const item = records[index];
        let bpm = typeof recordEffectiveBpm === 'function' ? recordEffectiveBpm(item) : item[REC.TBPM];
        if (!(bpm > 0)) bpm = fallbackBpm;
        if (!(bpm > 0)) {
            current = null;
            continue;
        }
        if (current && !diagBpmDiffers(bpm, current.bpm)) {
            current.endIndex = index;
            current.items.push(item);
        } else {
            current = { run: runs.length + 1, bpm, startIndex: index, endIndex: index, items: [item] };
            runs.push(current);
        }
    }

    const segments = runs.map(run => {
        const msValues = diagMsValues(run.items);
        const values = isMs
            ? msValues
            : run.items.map(item => item[REC.VALUE]).filter(Number.isFinite);
        const mean = diagMean(values);
        const ur = diagUrFromMs(msValues);
        const xp = run.items.reduce((total, item) => total + (item[REC.JUDGE] === 4 ? 1 : 0), 0);
        return {
            run: run.run,
            bpm: run.bpm,
            hits: run.items.length,
            fromHit: diagHitNumber(run.items[0], run.startIndex),
            toHit: diagHitNumber(run.items[run.items.length - 1], run.endIndex),
            mean,
            ur,
            isMs,
            xpRate: xp / run.items.length
        };
    });

    const eligible = segments.filter(segment => segment.hits >= minHits);
    const points = eligible.filter(segment =>
        Number.isFinite(segment.mean) && Number.isFinite(segment.ur));
    return {
        n, minHits, isMs, unit: isMs ? 'ms' : 'native',
        segments, points, eligibleCount: eligible.length, totalSegments: segments.length
    };
}

// ---------------------------------------------------------------------------
// Figure 5 -- consecutive hits sharing a floor
// ---------------------------------------------------------------------------

function computeRepeatedFloorPairs(records) {
    const n = records.length;
    if (n === 0) {
        return { n: 0, isMs: false, repeatedGroups: 0, pairs: [], meanFirst: null,
            meanSecond: null, meanDelta: null, firstSevere: 0, secondSevere: 0,
            firstXPerfect: 0, secondXPerfect: 0 };
    }
    const isMs = records.some(item => Number.isFinite(item[REC.MS]));
    const valueOf = item => {
        const value = isMs ? item[REC.MS] : item[REC.VALUE];
        return Number.isFinite(value) ? value : null;
    };

    const groups = [];
    let current = null;
    for (let index = 0; index < n; index++) {
        const floor = records[index][REC.FLOOR];
        if (!(floor >= 0)) {
            current = null;
            continue;
        }
        if (current && current.floorId === floor) {
            current.entries.push({ item: records[index], index });
        } else {
            current = { floorId: floor, entries: [{ item: records[index], index }] };
            groups.push(current);
        }
    }

    const pairs = [];
    let repeatedGroups = 0;
    groups.forEach(group => {
        if (group.entries.length < 2) return;
        repeatedGroups++;
        for (let i = 0; i + 1 < group.entries.length; i++) {
            const firstEntry = group.entries[i];
            const secondEntry = group.entries[i + 1];
            const first = valueOf(firstEntry.item);
            const second = valueOf(secondEntry.item);
            if (first === null || second === null) continue;
            pairs.push({
                order: pairs.length,
                floorId: group.floorId,
                groupSize: group.entries.length,
                groupIndex: i,
                firstHit: diagHitNumber(firstEntry.item, firstEntry.index),
                secondHit: diagHitNumber(secondEntry.item, secondEntry.index),
                first,
                second,
                delta: second - first,
                firstJudge: firstEntry.item[REC.JUDGE],
                secondJudge: secondEntry.item[REC.JUDGE]
            });
        }
    });

    const meanFirst = pairs.length ? diagMean(pairs.map(pair => pair.first)) : null;
    const meanSecond = pairs.length ? diagMean(pairs.map(pair => pair.second)) : null;
    return {
        n, isMs, repeatedGroups, pairs, meanFirst, meanSecond,
        meanDelta: pairs.length ? diagMean(pairs.map(pair => pair.delta)) : null,
        firstSevere: pairs.filter(pair => diagIsSevere(pair.firstJudge)).length,
        secondSevere: pairs.filter(pair => diagIsSevere(pair.secondJudge)).length,
        firstXPerfect: pairs.filter(pair => pair.firstJudge === 4).length,
        secondXPerfect: pairs.filter(pair => pair.secondJudge === 4).length
    };
}

// ---------------------------------------------------------------------------
// Figure 6A -- judgement composition for the whole, early 80% and late 20%
// ---------------------------------------------------------------------------

function diagCompositionGroups(slice) {
    const counts = DIAG_JUDGE_GROUPS.map(() => 0);
    slice.forEach(item => {
        const code = item[REC.JUDGE];
        let groupIndex = DIAG_JUDGE_GROUPS.findIndex(group => group.codes.includes(code));
        if (groupIndex < 0) groupIndex = DIAG_JUDGE_GROUPS.length - 1;
        counts[groupIndex]++;
    });
    const total = slice.length;
    return DIAG_JUDGE_GROUPS.map((group, index) => ({
        key: group.key, label: group.label, color: group.color,
        count: counts[index], share: total > 0 ? counts[index] / total : 0
    }));
}

function computeJudgementComposition(records) {
    const n = records.length;
    if (n === 0) return { n: 0, groups: DIAG_JUDGE_GROUPS.map(group => group.key), rows: [] };
    const cut = n >= 2 ? Math.max(1, Math.min(n - 1, Math.floor(n * 0.8))) : n;
    const rows = [
        { key: 'all', n, groups: diagCompositionGroups(records) }
    ];
    if (n >= 2) {
        rows.push({ key: 'early', n: cut, groups: diagCompositionGroups(records.slice(0, cut)) });
        rows.push({ key: 'late', n: n - cut, groups: diagCompositionGroups(records.slice(cut)) });
    }
    return { n, cut, rows };
}

// ---------------------------------------------------------------------------
// Figure 6B -- compare full-tap and XPerfect-only serial memory
// ---------------------------------------------------------------------------

function diagAutocorrelation(values, maxLag) {
    // Standard (biased) sample ACF: deviations use one mean for the whole
    // sequence and the denominator is the full-series sum of squares. Keeping
    // the same estimator at every lag makes the correlogram comparable to the
    // replay report (and avoids recomputing a different mean per lag).
    const mean = diagMean(values);
    let denominator = 0;
    for (let i = 0; i < values.length; i++) {
        const delta = values[i] - mean;
        denominator += delta * delta;
    }
    const results = [];
    for (let lag = 1; lag <= maxLag; lag++) {
        const pairs = values.length - lag;
        if (pairs < 3) {
            results.push({ lag, r: null, pairs: Math.max(0, pairs) });
            continue;
        }
        let covariance = 0;
        for (let i = 0; i < pairs; i++) {
            covariance += (values[i] - mean) * (values[i + lag] - mean);
        }
        results.push({ lag, r: denominator > 0 ? covariance / denominator : null, pairs });
    }
    return results;
}

function computeDiagnosticAcf(records, maxLag) {
    const limit = Number.isFinite(maxLag) && maxLag > 0 ? Math.floor(maxLag) : 30;
    const isMs = records.some(item => Number.isFinite(item[REC.MS]));
    const full = [];
    const xperfect = [];
    records.forEach(item => {
        if (typeof isTapRecord === 'function' && !isTapRecord(item)) return;
        const value = isMs ? item[REC.MS] : item[REC.VALUE];
        if (!Number.isFinite(value)) return;
        full.push(value);
        if (item[REC.JUDGE] === 4) xperfect.push(value);
    });
    return {
        maxLag: limit,
        nFull: full.length,
        nXPerfect: xperfect.length,
        full: diagAutocorrelation(full, limit),
        xperfect: diagAutocorrelation(xperfect, limit)
    };
}
