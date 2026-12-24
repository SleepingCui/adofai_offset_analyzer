// charts-diagnostics.js -- opt-in views built from the replay diagnostics:
//   * decile performance (UR / XPerfect / severe misses),
//   * contiguous BPM stretches as a mean-offset vs UR bubble chart,
//   * the first and second hit of consecutive same-floor groups,
//   * judgement composition plus full-vs-XPerfect serial autocorrelation.
//
// All four sections consume the active range through getForensicRecords().
// Each panel owns its canvases and releases them from clearDiagnosticPanels().

let diagPhaseUrChart = null;
let diagPhaseXpChart = null;
let diagPhaseSevereChart = null;
let diagBpmBubbleChart = null;
let diagFloorRepeatChart = null;
let diagCompositionChart = null;
let diagSerialChart = null;

const DIAG_PHASE_COUNT = 10;
const DIAG_BPM_MIN_HITS = 16;
const DIAG_FLOOR_PLOT_LIMIT = 12;
const DIAG_SERIAL_MAX_LAG = 30;

function diagNum(value, digits) {
    return Number.isFinite(value) ? value.toFixed(digits === undefined ? 2 : digits) : '—';
}

function diagSigned(value, digits) {
    if (!Number.isFinite(value)) return '—';
    const places = digits === undefined ? 1 : digits;
    return (value > 0 ? '+' : '') + value.toFixed(places);
}

function diagPct(value, digits) {
    return Number.isFinite(value) ? (value * 100).toFixed(digits === undefined ? 1 : digits) + '%' : '—';
}

function diagRgba(hex, alpha) {
    const raw = String(hex || '').replace('#', '');
    if (raw.length !== 6) return hex;
    const r = parseInt(raw.slice(0, 2), 16);
    const g = parseInt(raw.slice(2, 4), 16);
    const b = parseInt(raw.slice(4, 6), 16);
    return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + alpha + ')';
}

function diagSetTiles(id, tiles) {
    const el = document.getElementById(id);
    if (!el) return;
    el.innerHTML = '';
    tiles.forEach(tile => {
        const box = document.createElement('div');
        box.className = 'stat-tile';
        const label = document.createElement('div');
        label.className = 'label';
        label.textContent = tile[0];
        const value = document.createElement('div');
        value.className = 'value';
        value.textContent = tile[1];
        box.appendChild(label);
        box.appendChild(value);
        el.appendChild(box);
    });
}

function diagSetHint(id, text) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
}

function diagLegendOptions(display) {
    return {
        display,
        position: 'top',
        labels: { color: CHART_COLORS.legend, boxWidth: 12, font: { size: 12 }, padding: 12 }
    };
}

function diagBaseScale(titleKey, extra) {
    return Object.assign({
        title: { display: !!titleKey, text: titleKey ? titleKey : '', color: CHART_COLORS.axisTitle },
        grid: { color: CHART_COLORS.grid },
        ticks: { color: CHART_COLORS.axisTick }
    }, extra || {});
}

function clearDiagnosticPanels() {
    [diagPhaseUrChart, diagPhaseXpChart, diagPhaseSevereChart,
        diagBpmBubbleChart, diagFloorRepeatChart, diagCompositionChart, diagSerialChart]
        .forEach(chart => { if (chart) chart.destroy(); });
    diagPhaseUrChart = null;
    diagPhaseXpChart = null;
    diagPhaseSevereChart = null;
    diagBpmBubbleChart = null;
    diagFloorRepeatChart = null;
    diagCompositionChart = null;
    diagSerialChart = null;

    ['phaseStats', 'bpmBubbleStats', 'floorRepeatStats', 'compStats'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = '';
    });
    ['phaseHint', 'bpmBubbleHint', 'floorRepeatHint', 'compHint'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.textContent = '';
            el.hidden = true;
        }
    });
}

// ---------------------------------------------------------------------------
// Figure 3 -- decile performance
// ---------------------------------------------------------------------------

function renderPhaseDiagnostics() {
    const records = getForensicRecords();
    const stats = computePhaseDiagnostics(records, DIAG_PHASE_COUNT);

    diagSetTiles('phaseStats', [
        [t('diagOverallUr'), stats.overallUr === null ? '—' : diagNum(stats.overallUr, 1)],
        [t('diagOverallXp'), diagPct(stats.overallXPerfect, 1)],
        [t('diagSevereTotal'), String(stats.severeCount)],
        [t('diagLateSevereShare'), diagPct(stats.lateSevereShare, 1)]
    ]);

    [diagPhaseUrChart, diagPhaseXpChart, diagPhaseSevereChart].forEach(chart => {
        if (chart) chart.destroy();
    });
    diagPhaseUrChart = null;
    diagPhaseXpChart = null;
    diagPhaseSevereChart = null;

    if (records.length < 4) {
        diagSetHint('phaseHint', t('diagTooFew'));
        return;
    }

    const segments = stats.segments;
    const labels = segments.map(segment => String(segment.index));
    const commonTitle = items => {
        const segment = segments[items[0].dataIndex];
        return segment ? t('diagSegmentRange')
            .replace('{index}', String(segment.index))
            .replace('{from}', String(segment.fromHit))
            .replace('{to}', String(segment.toHit)) : '';
    };

    const urCanvas = document.getElementById('phaseUrChart');
    if (urCanvas && stats.overallUr !== null) {
        diagPhaseUrChart = new Chart(urCanvas.getContext('2d'), {
            type: 'bar',
            data: {
                labels,
                datasets: [
                    {
                        label: t('diagUrLegend'),
                        data: segments.map(segment => segment.ur),
                        backgroundColor: diagRgba('#2eb8a9', 0.76),
                        borderColor: '#33c9b8',
                        borderWidth: 1,
                        borderRadius: 3,
                        categoryPercentage: 0.78,
                        barPercentage: 0.9,
                        order: 2
                    },
                    {
                        label: t('diagOverallUr'),
                        data: segments.map(() => stats.overallUr),
                        type: 'line',
                        borderColor: '#f3b34d',
                        borderWidth: 1.5,
                        borderDash: [6, 4],
                        pointRadius: 0,
                        fill: false,
                        order: 1
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                scales: {
                    x: diagBaseScale(null),
                    y: diagBaseScale(t('diagUrAxis'), { beginAtZero: true })
                },
                plugins: {
                    legend: diagLegendOptions(true),
                    tooltip: {
                        callbacks: {
                            title: commonTitle,
                            label: context => context.dataset.type === 'line'
                                ? context.dataset.label + ': ' + diagNum(context.parsed.y, 1)
                                : t('diagUrLegend') + ': ' + diagNum(context.parsed.y, 1)
                        }
                    }
                }
            }
        });
    }

    const xpCanvas = document.getElementById('phaseXpChart');
    if (xpCanvas) {
        diagPhaseXpChart = new Chart(xpCanvas.getContext('2d'), {
            type: 'line',
            data: {
                labels,
                datasets: [
                    {
                        label: t('diagXpRateLegend'),
                        data: segments.map(segment => segment.xpRate * 100),
                        borderColor: '#27b7ce',
                        backgroundColor: '#27b7ce',
                        borderWidth: 2,
                        tension: 0.22,
                        pointRadius: 4,
                        pointHoverRadius: 5,
                        fill: false,
                        order: 2
                    },
                    {
                        label: t('diagOverallXp'),
                        data: segments.map(() => stats.overallXPerfect * 100),
                        borderColor: '#f3b34d',
                        borderWidth: 1.5,
                        borderDash: [6, 4],
                        pointRadius: 0,
                        fill: false,
                        order: 1
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                scales: {
                    x: diagBaseScale(null),
                    y: diagBaseScale(t('diagXpAxis'), {
                        suggestedMin: 0,
                        suggestedMax: 100,
                        ticks: { color: CHART_COLORS.axisTick, callback: value => value + '%' }
                    })
                },
                plugins: {
                    legend: diagLegendOptions(true),
                    tooltip: {
                        callbacks: {
                            title: commonTitle,
                            label: context => context.dataset.label + ': ' + diagNum(context.parsed.y, 1) + '%'
                        }
                    }
                }
            }
        });
    }

    const severeCanvas = document.getElementById('phaseSevereChart');
    if (severeCanvas) {
        diagPhaseSevereChart = new Chart(severeCanvas.getContext('2d'), {
            type: 'bar',
            data: {
                labels,
                datasets: [{
                    label: t('diagSevereCount'),
                    data: segments.map(segment => segment.severeCount),
                    backgroundColor: diagRgba('#e06060', 0.76),
                    borderColor: '#ef7373',
                    borderWidth: 1,
                    borderRadius: 3,
                    categoryPercentage: 0.78,
                    barPercentage: 0.9
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                scales: {
                    x: diagBaseScale(null),
                    y: diagBaseScale(t('diagSevereAxis'), {
                        beginAtZero: true,
                        ticks: { color: CHART_COLORS.axisTick, precision: 0 }
                    })
                },
                plugins: {
                    legend: diagLegendOptions(false),
                    tooltip: {
                        callbacks: {
                            title: commonTitle,
                            label: context => t('diagSevereCount') + ': ' + context.parsed.y
                        }
                    }
                }
            }
        });
    }

    diagSetHint('phaseHint', stats.overallUr === null ? t('diagNoMsUr') : '');
}

// ---------------------------------------------------------------------------
// Figure 4 -- contiguous BPM stretches as bubbles
// ---------------------------------------------------------------------------

function renderBpmBubbleChart() {
    const records = getForensicRecords();
    const fallbackBpm = typeof headerEffectiveBpm === 'function' ? headerEffectiveBpm() : null;
    const stats = computeBpmBubbles(records, {
        minHits: DIAG_BPM_MIN_HITS,
        fallbackBpm
    });
    const points = stats.points;

    let maxUrPoint = null;
    let largestPoint = null;
    points.forEach(point => {
        if (!maxUrPoint || point.ur > maxUrPoint.ur) maxUrPoint = point;
        if (!largestPoint || point.hits > largestPoint.hits) largestPoint = point;
    });

    diagSetTiles('bpmBubbleStats', [
        [t('diagBpmEligible'), stats.eligibleCount + ' / ' + stats.totalSegments],
        [t('diagBpmMaxUr'), maxUrPoint ? '#' + maxUrPoint.run + ' · ' + diagNum(maxUrPoint.ur, 1) : '—'],
        [t('diagBpmMostHits'), largestPoint ? '#' + largestPoint.run + ' · ' + largestPoint.hits : '—']
    ]);

    if (diagBpmBubbleChart) {
        diagBpmBubbleChart.destroy();
        diagBpmBubbleChart = null;
    }

    if (!points.length) {
        const key = stats.eligibleCount > 0 && !stats.isMs ? 'diagNoMsUr' : 'diagBpmEmpty';
        diagSetHint('bpmBubbleHint', t(key).replace('{n}', String(stats.minHits)));
        return;
    }

    diagSetHint('bpmBubbleHint', '');

    const canvas = document.getElementById('bpmBubbleChart');
    if (!canvas) return;
    const unit = stats.isMs ? 'ms' : getUnit().trim();
    const bpms = Array.from(new Set(points.map(point => point.bpm))).sort((a, b) => a - b);
    const palette = ['#2b8cbe', '#159a8c', '#d98a21', '#8f63cc', '#3c9d5c', '#d25773', '#4e79a7'];
    const maxHits = Math.max.apply(null, points.map(point => point.hits));
    const data = points.map((point, index) => {
        const color = palette[bpms.indexOf(point.bpm) % palette.length];
        return {
            x: point.mean,
            y: point.ur,
            r: Math.max(5, 23 * Math.sqrt(point.hits / maxHits)),
            run: point.run,
            bpm: point.bpm,
            hits: point.hits,
            xpRate: point.xpRate,
            fromHit: point.fromHit,
            toHit: point.toHit,
            mean: point.mean,
            ur: point.ur,
            color
        };
    });

    const labelsPlugin = {
        id: 'diagBubbleRunLabels',
        afterDatasetsDraw(chart) {
            if (data.length > 32) return;
            const ctx = chart.ctx;
            const meta = chart.getDatasetMeta(0);
            ctx.save();
            ctx.font = '600 11px "Segoe UI", sans-serif';
            ctx.textAlign = 'center';
            ctx.lineJoin = 'round';
            ctx.lineWidth = 3.5;
            ctx.strokeStyle = diagRgba(CHART_COLORS.surface, 0.94);
            ctx.fillStyle = CHART_COLORS.axisTitle;
            const placed = [];
            const overlaps = rect => placed.some(other =>
                rect.left <= other.right + 2 && rect.right >= other.left - 2
                && rect.top <= other.bottom + 2 && rect.bottom >= other.top - 2);
            data.forEach((point, index) => {
                const element = meta.data[index];
                if (!element) return;
                const text = '#' + point.run;
                // Large bubbles get a centred label so it cannot collide with
                // the smaller bubbles and labels stacked immediately above.
                const inside = point.r >= 15;
                const width = ctx.measureText(text).width;
                const candidates = inside
                    ? [{ x: element.x, y: element.y + 0.5, align: 'center', baseline: 'middle' }]
                    : [
                        { x: element.x, y: element.y - point.r - 4, align: 'center', baseline: 'bottom' },
                        { x: element.x + point.r + 4, y: element.y + 0.5, align: 'left', baseline: 'middle' },
                        { x: element.x, y: element.y + point.r + 4, align: 'center', baseline: 'top' },
                        { x: element.x - point.r - 4, y: element.y + 0.5, align: 'right', baseline: 'middle' }
                    ];
                let choice = null;
                for (const candidate of candidates) {
                    const left = candidate.align === 'center' ? candidate.x - width / 2
                        : candidate.align === 'right' ? candidate.x - width : candidate.x;
                    const top = candidate.baseline === 'middle' ? candidate.y - 7
                        : candidate.baseline === 'bottom' ? candidate.y - 13 : candidate.y;
                    const rect = { left: left - 1, right: left + width + 1, top, bottom: top + 14 };
                    if (!overlaps(rect)) {
                        choice = candidate;
                        placed.push(rect);
                        break;
                    }
                }
                if (!choice) {
                    // Four positions were blocked (a very dense cluster):
                    // keep the conventional above-bubble placement.
                    choice = candidates[0];
                    const left = choice.align === 'center' ? choice.x - width / 2
                        : choice.align === 'right' ? choice.x - width : choice.x;
                    const top = choice.baseline === 'middle' ? choice.y - 7
                        : choice.baseline === 'bottom' ? choice.y - 13 : choice.y;
                    placed.push({ left: left - 1, right: left + width + 1, top, bottom: top + 14 });
                }
                const x = choice.x;
                const y = choice.y;
                ctx.textAlign = choice.align;
                ctx.textBaseline = choice.baseline;
                ctx.strokeText(text, x, y);
                ctx.fillText(text, x, y);
            });
            ctx.restore();
        }
    };

    diagBpmBubbleChart = new Chart(canvas.getContext('2d'), {
        type: 'bubble',
        data: {
            datasets: [{
                label: t('diagBpmBubbleLegend'),
                data,
                backgroundColor: context => diagRgba(context.raw.color, 0.62),
                borderColor: context => context.raw.color,
                hoverBackgroundColor: context => diagRgba(context.raw.color, 0.8),
                borderWidth: 1.5
            }]
        },
        plugins: [labelsPlugin],
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            scales: {
                x: diagBaseScale(t('diagBubbleX').replace('{unit}', unit)),
                y: diagBaseScale(t('diagUrAxis'), { beginAtZero: false })
            },
            plugins: {
                legend: diagLegendOptions(false),
                tooltip: {
                    callbacks: {
                        title: items => {
                            const point = items[0].raw;
                            return t('diagSegmentRange')
                                .replace('{index}', String(point.run))
                                .replace('{from}', String(point.fromHit))
                                .replace('{to}', String(point.toHit));
                        },
                        label: context => {
                            const point = context.raw;
                            return [
                                'BPM: ' + point.bpm.toFixed(2),
                                t('diagMean') + ': ' + diagSigned(point.mean, 2) + ' ' + unit,
                                t('diagUrAxis') + ': ' + point.ur.toFixed(2),
                                t('diagHits') + ': ' + point.hits,
                                'XPerfect: ' + diagPct(point.xpRate, 1)
                            ];
                        }
                    }
                },
                annotation: {
                    annotations: {
                        zeroOffset: {
                            type: 'line',
                            xMin: 0, xMax: 0,
                            borderColor: CHART_COLORS.bandZero,
                            borderWidth: 1
                        }
                    }
                }
            }
        }
    });
}

// ---------------------------------------------------------------------------
// Figure 5 -- same-floor consecutive hits
// ---------------------------------------------------------------------------

function renderFloorRepeatChart() {
    const records = getForensicRecords();
    const stats = computeRepeatedFloorPairs(records);
    const unit = stats.isMs ? 'ms' : (typeof getUnit === 'function' ? getUnit().trim() : '');
    const pairCount = stats.pairs.length;

    diagSetTiles('floorRepeatStats', [
        [t('diagFloorPairs'), String(pairCount)],
        [t('diagFloorMeanDelta'), pairCount ? diagSigned(stats.meanDelta, 1) + ' ' + unit : '—'],
        [t('diagFloorFirstSevere'), pairCount ? stats.firstSevere + ' / ' + pairCount : '—'],
        [t('diagFloorSecondSevere'), pairCount ? stats.secondSevere + ' / ' + pairCount : '—']
    ]);

    if (diagFloorRepeatChart) {
        diagFloorRepeatChart.destroy();
        diagFloorRepeatChart = null;
    }

    if (!pairCount) {
        const key = stats.repeatedGroups > 0 ? 'diagFloorNeedOffsets' : 'diagFloorEmpty';
        diagSetHint('floorRepeatHint', t(key));
        return;
    }

    const shown = stats.pairs.slice()
        .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
        .slice(0, DIAG_FLOOR_PLOT_LIMIT)
        .sort((a, b) => a.order - b.order);
    diagSetHint('floorRepeatHint', '');

    const canvas = document.getElementById('floorRepeatChart');
    if (!canvas) return;
    const labels = shown.map(pair => '#' + pair.firstHit + ' → #' + pair.secondHit);
    const firstColor = '#d94b6c';
    const secondColor = '#12a696';

    const linkPlugin = {
        id: 'diagFloorLinks',
        beforeDatasetsDraw(chart) {
            const ctx = chart.ctx;
            const xScale = chart.scales.x;
            const yScale = chart.scales.y;
            ctx.save();
            ctx.strokeStyle = diagRgba(CHART_COLORS.axisTick, 0.48);
            ctx.fillStyle = diagRgba(CHART_COLORS.axisTick, 0.58);
            ctx.lineWidth = 1.4;
            shown.forEach((pair, index) => {
                const startX = xScale.getPixelForValue(pair.first);
                const endX = xScale.getPixelForValue(pair.second);
                const y = yScale.getPixelForValue(index);
                const direction = endX >= startX ? 1 : -1;
                const tipX = endX - direction * 7;
                if (Math.abs(endX - startX) <= 2) return;
                ctx.beginPath();
                ctx.moveTo(startX, y);
                ctx.lineTo(tipX, y);
                ctx.stroke();
                if (Math.abs(endX - startX) > 14) {
                    ctx.beginPath();
                    ctx.moveTo(tipX, y);
                    ctx.lineTo(tipX - direction * 6, y - 4);
                    ctx.lineTo(tipX - direction * 6, y + 4);
                    ctx.closePath();
                    ctx.fill();
                }
            });
            ctx.restore();
        },
        afterDatasetsDraw(chart) {
            // The right-hand delta column makes the direction and magnitude
            // readable without hovering every point.
            const ctx = chart.ctx;
            const area = chart.chartArea;
            const yScale = chart.scales.y;
            ctx.save();
            ctx.font = '600 11px "Segoe UI", sans-serif';
            ctx.fillStyle = CHART_COLORS.axisTitle;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            shown.forEach((pair, index) => {
                ctx.fillText(diagSigned(pair.delta, 1) + ' ' + unit,
                    area.right + 10, yScale.getPixelForValue(index));
            });
            ctx.restore();
        }
    };

    diagFloorRepeatChart = new Chart(canvas.getContext('2d'), {
        type: 'scatter',
        data: {
            datasets: [
                {
                    label: t('diagFloorFirst'),
                    data: shown.map((pair, index) => ({ x: pair.first, y: index, pair })),
                    backgroundColor: firstColor,
                    borderColor: firstColor,
                    pointRadius: 5.5,
                    pointHoverRadius: 7,
                    order: 2
                },
                {
                    label: t('diagFloorSecond'),
                    data: shown.map((pair, index) => ({ x: pair.second, y: index, pair })),
                    backgroundColor: secondColor,
                    borderColor: secondColor,
                    pointRadius: 5.5,
                    pointHoverRadius: 7,
                    order: 1
                }
            ]
        },
        plugins: [linkPlugin],
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            layout: {
                padding: { right: 86 }
            },
            scales: {
                x: diagBaseScale(t('diagFloorX').replace('{unit}', unit)),
                y: {
                    reverse: true,
                    min: -0.5,
                    max: shown.length - 0.5,
                    grid: { display: false },
                    // Linear axes otherwise generate half-integer ticks for
                    // the visual row slots (-0.5 .. n-0.5), which the label
                    // callback correctly rejected. Pin one tick per pair.
                    afterBuildTicks: axis => {
                        axis.ticks = shown.map((pair, index) => ({ value: index }));
                    },
                    ticks: {
                        color: CHART_COLORS.axisTick,
                        autoSkip: false,
                        maxRotation: 0,
                        callback: value => Number.isInteger(value) && labels[value] ? labels[value] : ''
                    }
                }
            },
            plugins: {
                legend: diagLegendOptions(true),
                tooltip: {
                    callbacks: {
                        title: items => {
                            const pair = items[0].raw.pair;
                            return '#' + pair.firstHit + ' → #' + pair.secondHit;
                        },
                        label: context => {
                            const pair = context.raw.pair;
                            if (context.datasetIndex === 0) {
                                return t('diagFloorFirst') + ': ' + diagSigned(pair.first, 2) + ' ' + unit
                                    + ' · ' + diagJudgeName(pair.firstJudge);
                            }
                            return t('diagFloorSecond') + ': ' + diagSigned(pair.second, 2) + ' ' + unit
                                + ' · ' + diagJudgeName(pair.secondJudge);
                        },
                        footer: items => {
                            const pair = items[0].raw.pair;
                            return t('diagFloorDelta') + ': ' + diagSigned(pair.delta, 2) + ' ' + unit;
                        }
                    }
                },
                annotation: {
                    annotations: {
                        zeroOffset: {
                            type: 'line',
                            xMin: 0, xMax: 0,
                            borderColor: CHART_COLORS.bandZero,
                            borderWidth: 1
                        }
                    }
                }
            }
        }
    });
}

// ---------------------------------------------------------------------------
// Figure 6 -- composition and serial-memory contrast
// ---------------------------------------------------------------------------

function diagCompositionRowLabel(row) {
    const base = row.key === 'all' ? t('diagCompAll')
        : row.key === 'early' ? t('diagCompEarly') : t('diagCompLate');
    return base + ' · n=' + row.n;
}

function renderCompositionDiagnostics() {
    const records = getForensicRecords();
    const composition = computeJudgementComposition(records);
    const acf = computeDiagnosticAcf(records, DIAG_SERIAL_MAX_LAG);

    const overall = composition.rows[0] || null;
    const overallXp = overall ? overall.groups.find(group => group.key === 'xperfect') : null;
    const lateRow = composition.rows.find(row => row.key === 'late') || overall;
    const severeKeys = ['tooEarly', 'veryEarly', 'veryLate', 'tooLate'];
    const lateSevereRate = lateRow
        ? lateRow.groups.reduce((sum, group) => sum + (severeKeys.includes(group.key) ? group.share : 0), 0)
        : null;
    const fullLag1 = acf.full[0] ? acf.full[0].r : null;
    const xpLag1 = acf.xperfect[0] ? acf.xperfect[0].r : null;

    diagSetTiles('compStats', [
        [t('diagOverallXp'), overallXp ? diagPct(overallXp.share, 1) : '—'],
        [t('diagLateSevereRate'), diagPct(lateSevereRate, 2)],
        [t('diagAcfLag1All'), diagNum(fullLag1, 3)],
        [t('diagAcfLag1Xp'), diagNum(xpLag1, 3)]
    ]);

    if (diagCompositionChart) {
        diagCompositionChart.destroy();
        diagCompositionChart = null;
    }
    if (diagSerialChart) {
        diagSerialChart.destroy();
        diagSerialChart = null;
    }

    if (!composition.rows.length) {
        diagSetHint('compHint', t('diagCompEmpty'));
        return;
    }

    const usedGroups = [];
    composition.rows.forEach(row => row.groups.forEach(group => {
        if (group.count > 0 && !usedGroups.some(used => used.key === group.key)) {
            usedGroups.push(group);
        }
    }));
    const rowTitles = composition.rows.map(row => diagCompositionRowLabel(row));

    const compCanvas = document.getElementById('compChart');
    if (compCanvas) {
        diagCompositionChart = new Chart(compCanvas.getContext('2d'), {
            type: 'bar',
            data: {
                labels: rowTitles,
                datasets: usedGroups.map(group => ({
                    label: group.label,
                    data: composition.rows.map(row => {
                        const entry = row.groups.find(item => item.key === group.key);
                        return entry ? entry.share * 100 : 0;
                    }),
                    backgroundColor: group.color,
                    borderColor: CHART_COLORS.surface,
                    borderWidth: 1,
                    stack: 'judgement',
                    barPercentage: 0.72,
                    categoryPercentage: 0.82
                }))
            },
            options: {
                indexAxis: 'y',
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                scales: {
                    x: diagBaseScale(t('diagCompX'), {
                        stacked: true,
                        min: 0,
                        max: 100,
                        ticks: { color: CHART_COLORS.axisTick, callback: value => value + '%' }
                    }),
                    y: {
                        stacked: true,
                        grid: { display: false },
                        ticks: {
                            color: CHART_COLORS.axisTick,
                            autoSkip: false,
                            font: { size: 11 },
                            callback: function(value) { return this.getLabelForValue(value); }
                        }
                    }
                },
                plugins: {
                    legend: {
                        position: 'bottom',
                        labels: { color: CHART_COLORS.legend, boxWidth: 10, font: { size: 11 }, padding: 9 }
                    },
                    tooltip: {
                        mode: 'index',
                        intersect: false,
                        callbacks: {
                            title: items => {
                                const row = composition.rows[items[0].dataIndex];
                                return row ? diagCompositionRowLabel(row) : '';
                            },
                            label: context => {
                                const group = usedGroups[context.datasetIndex];
                                if (!group) return '';
                                const entry = context.raw;
                                return group.label + ': ' + (entry ? entry.toFixed(1) : '0.0') + '%';
                            }
                        }
                    }
                }
            }
        });
    }

    const fullHasData = acf.full.some(entry => entry.r !== null);
    const xpHasData = acf.xperfect.some(entry => entry.r !== null);
    const serialCanvas = document.getElementById('serialChart');
    if (serialCanvas && (fullHasData || xpHasData)) {
        const light = typeof currentTheme !== 'undefined' && currentTheme === 'light';
        const fullColor = light ? '#007f94' : '#39c5d6';
        const xpColor = light ? '#c05a00' : '#ffb454';
        const datasets = [];
        if (fullHasData) {
            datasets.push({
                label: t('diagAcfFull'),
                data: acf.full.map(entry => entry.r),
                borderColor: fullColor,
                backgroundColor: fullColor,
                borderWidth: 2,
                pointRadius: 3,
                pointHoverRadius: 4,
                pointBackgroundColor: fullColor,
                tension: 0.15,
                spanGaps: false
            });
        }
        if (xpHasData) {
            datasets.push({
                label: t('diagAcfXp'),
                data: acf.xperfect.map(entry => entry.r),
                borderColor: xpColor,
                backgroundColor: xpColor,
                borderWidth: 2,
                borderDash: [5, 3],
                pointRadius: 3,
                pointHoverRadius: 4,
                pointBackgroundColor: xpColor,
                tension: 0.15,
                spanGaps: false
            });
        }
        let minR = 0;
        let maxR = 0;
        acf.full.concat(acf.xperfect).forEach(entry => {
            if (entry.r === null) return;
            minR = Math.min(minR, entry.r);
            maxR = Math.max(maxR, entry.r);
        });
        diagSerialChart = new Chart(serialCanvas.getContext('2d'), {
            type: 'line',
            data: {
                labels: acf.full.map(entry => String(entry.lag)),
                datasets
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                scales: {
                    x: diagBaseScale(t('diagAcfLagX'), {
                        ticks: {
                            color: CHART_COLORS.axisTick,
                            autoSkip: true,
                            maxRotation: 0,
                            maxTicksLimit: 16
                        }
                    }),
                    y: diagBaseScale(t('diagAcfR'), {
                        suggestedMin: Math.max(-0.2, minR * 1.15 - 0.03),
                        suggestedMax: Math.max(0.2, maxR * 1.15 + 0.03),
                        ticks: { color: CHART_COLORS.axisTick, callback: value => Number(value).toFixed(2) }
                    })
                },
                plugins: {
                    legend: diagLegendOptions(true),
                    tooltip: {
                        callbacks: {
                            title: items => 'lag ' + items[0].label,
                            label: context => context.dataset.label + ': '
                                + (context.parsed.y === null ? '—' : Number(context.parsed.y).toFixed(3)),
                            footer: items => {
                                const datasetIndex = items[0].datasetIndex;
                                const source = fullHasData && datasetIndex === 0
                                    ? (acf.full[items[0].dataIndex] ? acf.full[items[0].dataIndex].pairs : 0)
                                    : (acf.xperfect[items[0].dataIndex] ? acf.xperfect[items[0].dataIndex].pairs : 0);
                                return t('diagAcfPairs') + ': ' + source;
                            }
                        }
                    },
                    annotation: {
                        annotations: {
                            zeroR: {
                                type: 'line',
                                yMin: 0, yMax: 0,
                                borderColor: CHART_COLORS.bandZero,
                                borderWidth: 1
                            }
                        }
                    }
                }
            }
        });
    }

    let hint = '';
    if (!fullHasData && !xpHasData) hint = t('diagCompAcfNotEnough');
    else if (!xpHasData) hint = t('diagCompXpTooFew').replace('{n}', String(acf.nXPerfect));
    diagSetHint('compHint', hint);
}
