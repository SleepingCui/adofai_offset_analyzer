// charts-timing.js -- where the offsets landed (distribution), how far each
// hit moved from the previous one (delta) and the autocorrelation chart.

// Width of the dominant histogram peak at half its height. Unlike 2.355*sigma,
// this stays honest when the distribution is skewed or has a second hump: it
// measures the peak that is actually on screen.
function computeHistogramFwhm(bins) {
    if (!Array.isArray(bins) || bins.length < 3) return null;
    let peak = 0;
    for (let i = 1; i < bins.length; i++) {
        if (bins[i].count > bins[peak].count) peak = i;
    }
    const half = bins[peak].count / 2;
    if (!(half > 0)) return null;

    let left = null;
    for (let i = peak; i > 0; i--) {
        if (bins[i - 1].count < half) {
            const low = bins[i - 1];
            const high = bins[i];
            const span = high.count - low.count;
            const t = span > 0 ? (half - low.count) / span : 0;
            left = low.center + (high.center - low.center) * t;
            break;
        }
    }

    let right = null;
    for (let i = peak; i < bins.length - 1; i++) {
        if (bins[i + 1].count < half) {
            const high = bins[i];
            const low = bins[i + 1];
            const span = high.count - low.count;
            const t = span > 0 ? (high.count - half) / span : 0;
            right = high.center + (low.center - high.center) * t;
            break;
        }
    }

    return left === null || right === null ? null : right - left;
}

const DISTRIBUTION_BIN_COUNT = 60;
// A deliberately narrower band than any game judgment window: it marks where
// the timing landed in wall-clock time, independently of how leniently the
// chart judged it.
const DISTRIBUTION_CENTRAL_ZONE_MS = 15;

function distributionQuantile(sortedValues, q) {
    if (!sortedValues.length) return null;
    const pos = (sortedValues.length - 1) * q;
    const lower = Math.floor(pos);
    const upper = Math.ceil(pos);
    if (lower === upper) return sortedValues[lower];
    return sortedValues[lower] + (sortedValues[upper] - sortedValues[lower]) * (pos - lower);
}

// One stacked series per judgment code, reusing the histogram's exact bin
// edges. The colour of a segment therefore comes from the hit's own verdict,
// never from where its x coordinate happens to fall on the axis.
function buildDistributionDatasets(records, histogramData) {
    const binCount = histogramData.length;
    if (binCount === 0) return { datasets: [], binTotals: [] };

    const xMin = histogramData[0].start;
    const xMax = histogramData[binCount - 1].end;
    const binWidth = (xMax - xMin) / binCount;
    const countsByCode = new Map();
    const binTotals = new Array(binCount).fill(0);

    records.forEach(item => {
        const value = item[REC.VALUE];
        if (!Number.isFinite(value) || value < xMin || value > xMax) return;
        let binIndex = Math.floor((value - xMin) / binWidth);
        if (binIndex >= binCount) binIndex = binCount - 1;
        if (binIndex < 0) binIndex = 0;
        let code = item[REC.JUDGE];
        if (!Number.isInteger(code)) code = -1;
        // Every unrecognised code shares the same "Unknown" legend entry.
        if (getMarginDefinition(code).label === 'Unknown') code = -1;
        if (!countsByCode.has(code)) countsByCode.set(code, new Array(binCount).fill(0));
        countsByCode.get(code)[binIndex] += 1;
        binTotals[binIndex] += 1;
    });

    const orderedCodes = Array.from(getDisplayOrder());
    countsByCode.forEach((_, code) => {
        if (!orderedCodes.includes(code)) orderedCodes.push(code);
    });

    const datasets = [];
    orderedCodes.forEach(code => {
        const counts = countsByCode.get(code);
        if (!counts || counts.reduce((sum, count) => sum + count, 0) === 0) return;
        const color = getMarginColor(code, currentTheme === 'light' ? '#607d8b' : '#cccccc');
        datasets.push({
            label: getMarginDefinition(code).label,
            data: counts.map((count, index) => ({ x: histogramData[index].center, y: count })),
            backgroundColor: color,
            borderColor: color,
            borderWidth: 0,
            borderRadius: 2,
            borderSkipped: false,
            barPercentage: 0.94,
            categoryPercentage: 1.0,
            stack: 'judgements',
            order: 2
        });
    });

    return { datasets, binTotals };
}

function distributionCentralZone(records) {
    const total = records.length;
    if (!total || !records.every(item => Number.isFinite(item[REC.MS]))) {
        return { available: false, count: 0, total, rate: null };
    }
    const count = records.reduce((sum, item) =>
        Math.abs(item[REC.MS]) <= DISTRIBUTION_CENTRAL_ZONE_MS ? sum + 1 : sum, 0);
    return { available: true, count, total, rate: count / total * 100 };
}

// In degree mode the axis is not milliseconds, so the ±15 ms band has to be
// projected onto that axis before it can be shaded. The median ms-to-degree
// slope is the honest representative when the chart mixes tempos.
function distributionCentralHalfWidth(records) {
    if (displayUnit === 'ms') return DISTRIBUTION_CENTRAL_ZONE_MS;
    const slopes = [];
    records.forEach(item => {
        const ms = item[REC.MS];
        const value = item[REC.VALUE];
        if (Number.isFinite(ms) && Number.isFinite(value) && ms !== 0) {
            slopes.push(Math.abs(value / ms));
        }
    });
    if (!slopes.length) return null;
    slopes.sort((a, b) => a - b);
    return distributionQuantile(slopes, 0.5) * DISTRIBUTION_CENTRAL_ZONE_MS;
}

function renderDistributionChart() {
    const records = getActiveRecords();
    if (records.length === 0) return;

    const unit = getUnit();
    // Local to this render: the distribution describes the active Hit range,
    // while the scatter plot keeps its own whole-run references.
    const stats = calculateStatistics(records);
    const mean = stats.mean;
    const stdDev = stats.stdDev;
    const total = records.length;
    const validOffsets = records.map(item => item[REC.VALUE]).filter(Number.isFinite);
    const sortedOffsets = validOffsets.slice().sort((a, b) => a - b);
    const median = distributionQuantile(sortedOffsets, 0.5);

    const showOutOfRange = isChartShowOutOfRange('distribution');
    const histogramData = createHistogramData(
        records,
        DISTRIBUTION_BIN_COUNT,
        showOutOfRange ? null : calculateRobustAxisRange(records)
    );
    // An import whose offsets are all non-numeric yields no bins; the plot is
    // empty in that case, so fall back to a placeholder axis.
    const hasBins = histogramData.length > 0;
    const xMin = hasBins ? histogramData[0].start : 0;
    const xMax = hasBins ? histogramData[histogramData.length - 1].end : 1;

    // Points the cropped axis left off the histogram. Everything else on this
    // chart (mean, median, shape statistics, the ±15 ms share) still uses the
    // full data set, so the badge is the only place clipping is visible.
    const outsideCount = records.reduce((count, item) => {
        const value = item[REC.VALUE];
        return (Number.isFinite(value) && (value < xMin || value > xMax)) ? count + 1 : count;
    }, 0);
    const axisCropBadge = document.getElementById('distAxisCropBadge');
    if (axisCropBadge) {
        if (outsideCount > 0) {
            axisCropBadge.innerText = (t('axisClipped') || `轴已裁剪至 {min} ~ {max}{unit}（{count} 个点超出范围）`)
                .replace('{min}', xMin.toFixed(1))
                .replace('{max}', xMax.toFixed(1))
                .replace('{unit}', unit)
                .replace('{count}', outsideCount);
            axisCropBadge.style.display = 'block';
        } else {
            axisCropBadge.style.display = 'none';
        }
    }

    const { datasets, binTotals } = buildDistributionDatasets(records, histogramData);

    const xpCount = records.reduce((count, item) =>
        (item[REC.JUDGE] === 4 || item[REC.JUDGE] === 12) ? count + 1 : count, 0);
    const nonXpCount = total - xpCount;
    const earlyNonXpCount = records.reduce((count, item) => {
        const judge = item[REC.JUDGE];
        if (judge === 4 || judge === 12) return count;
        const value = item[REC.VALUE];
        return Number.isFinite(value) && value < 0 ? count + 1 : count;
    }, 0);
    const xpRate = total ? xpCount / total * 100 : null;
    const earlyNonXpRate = nonXpCount ? earlyNonXpCount / nonXpCount * 100 : null;
    const central = distributionCentralZone(records);
    const centralHalfWidth = distributionCentralHalfWidth(records);

    const formatSigned = value => {
        if (!Number.isFinite(value)) return '—';
        return `${value > 0 ? '+' : ''}${value.toFixed(2)}${unit}`;
    };
    const formatPercent = value => value === null || !Number.isFinite(value) ? '—' : `${value.toFixed(2)}%`;

    const distStatsContainer = document.getElementById('distributionStats');
    distStatsContainer.innerHTML = `
        <div class="stat-tile">
            <div class="label">n</div>
            <div class="value">${total.toLocaleString()}</div>
        </div>
        <div class="stat-tile">
            <div class="label">${t('distMean')}</div>
            <div class="value">${formatSigned(mean)}</div>
        </div>
        <div class="stat-tile">
            <div class="label">${t('distMedian')}</div>
            <div class="value">${formatSigned(median)}</div>
        </div>
        <div class="stat-tile">
            <div class="label">${t('distXperfectRate')}</div>
            <div class="value">${formatPercent(xpRate)}</div>
        </div>
        <div class="stat-tile" title="${t('distCentralZoneHint').replace('{ms}', String(DISTRIBUTION_CENTRAL_ZONE_MS))}">
            <div class="label">${t('distCentralZone')} ±${DISTRIBUTION_CENTRAL_ZONE_MS} ms</div>
            <div class="value">${central.available ? formatPercent(central.rate) : '—'}</div>
        </div>
        <div class="stat-tile">
            <div class="label">${t('distNonXperfectEarlyCount').replace('{count}', nonXpCount.toLocaleString())}</div>
            <div class="value">${formatPercent(earlyNonXpRate)}</div>
        </div>
    `;

    const shapeStatsContainer = document.getElementById('distributionShapeStats');
    shapeStatsContainer.innerHTML = `
        <div class="stat-tile">
            <div class="label">${t('stdDev')}</div>
            <div class="value">${stdDev.toFixed(2)}${unit}</div>
        </div>
        <div class="stat-tile">
            <div class="label">${t('skewness')}</div>
            <div class="value" id="skewnessValue">-</div>
        </div>
        <div class="stat-tile">
            <div class="label">${t('kurtosis')}</div>
            <div class="value" id="kurtosisValue">-</div>
        </div>
        <div class="stat-tile">
            <div class="label">${t('fwhm')}</div>
            <div class="value" id="fwhmValue">-</div>
        </div>
        <div class="stat-tile">
            <div class="label">${t('shapiroWilk')}</div>
            <div class="value" id="shapiroValue">-</div>
        </div>
    `;

    if (validOffsets.length > 0 && stdDev > 0) {
        const n = validOffsets.length;
        const skewness = validOffsets.reduce((sum, val) => sum + Math.pow((val - mean) / stdDev, 3), 0) / n;
        document.getElementById('skewnessValue').textContent = skewness.toFixed(3);

        // Raw (not excess) kurtosis, so the guide's 3.2 threshold applies directly.
        const kurtosis = validOffsets.reduce((sum, val) => sum + Math.pow((val - mean) / stdDev, 4), 0) / n;
        document.getElementById('kurtosisValue').textContent = kurtosis.toFixed(3);

        const fwhm = computeHistogramFwhm(histogramData);
        if (fwhm !== null) {
            document.getElementById('fwhmValue').textContent = fwhm.toFixed(2) + unit;
        }

        if (typeof computeShapiroWilk === 'function') {
            const shapiro = computeShapiroWilk(validOffsets);
            if (shapiro && shapiro.p !== null) {
                document.getElementById('shapiroValue').textContent = shapiro.p.toFixed(3);
            }
        }
    }

    const fitToggle = document.getElementById('showDistributionNormalFit');
    if (fitToggle) fitToggle.disabled = !(stdDev > 0 && hasBins);
    const showNormalFit = Boolean(fitToggle && fitToggle.checked && stdDev > 0 && hasBins);

    const normalCurveData = [];
    if (showNormalFit) {
        const step = (xMax - xMin) / 200;
        const maxCount = Math.max(...histogramData.map(bin => bin.count), 1);
        const scaleFactor = maxCount / gaussianPDF(mean, mean, stdDev);
        for (let x = xMin; x <= xMax; x += step) {
            normalCurveData.push({ x: x, y: gaussianPDF(x, mean, stdDev) * scaleFactor });
        }
        if (datasets.length > 0) {
            datasets.push({
                label: t('normalFit'),
                data: normalCurveData,
                type: 'line',
                borderColor: CHART_COLORS.meanLine,
                borderWidth: 2.25,
                pointRadius: 0,
                fill: false,
                tension: 0.4,
                stack: 'normalFit',
                order: 1
            });
        }
    }

    if (distributionChart) {
        distributionChart.destroy();
    }

    const ctx = document.getElementById('distributionChart').getContext('2d');
    const annotationsConfig = {};
    if (central.available && centralHalfWidth !== null && hasBins) {
        const bandMin = Math.max(xMin, -centralHalfWidth);
        const bandMax = Math.min(xMax, centralHalfWidth);
        if (bandMax > bandMin) {
            annotationsConfig.centralZone = {
                type: 'box',
                xMin: bandMin,
                xMax: bandMax,
                backgroundColor: currentTheme === 'light'
                    ? 'rgba(2, 119, 189, 0.07)'
                    : 'rgba(77, 204, 255, 0.07)',
                borderWidth: 0,
                drawTime: 'beforeDatasetsDraw'
            };
        }
    }

    annotationsConfig.zeroLine = {
        type: 'line',
        xMin: 0,
        xMax: 0,
        borderColor: CHART_COLORS.zeroLine,
        borderWidth: 1.25,
        drawTime: 'afterDatasetsDraw'
    };

    if (Number.isFinite(mean) && mean >= xMin && mean <= xMax) {
        annotationsConfig.meanLine = {
            type: 'line',
            xMin: mean,
            xMax: mean,
            borderColor: CHART_COLORS.meanLine,
            borderWidth: 2,
            drawTime: 'afterDatasetsDraw',
            label: {
                display: true,
                content: `${t('distMean')} ${formatSigned(mean)}`,
                position: 'end',
                backgroundColor: CHART_COLORS.meanLabelBg,
                color: '#fff',
                font: { size: 10, weight: 'bold' },
                yAdjust: 0
            }
        };
    }

    if (Number.isFinite(median) && median >= xMin && median <= xMax) {
        annotationsConfig.medianLine = {
            type: 'line',
            xMin: median,
            xMax: median,
            borderColor: CHART_COLORS.zeroLine,
            borderWidth: 1.75,
            borderDash: [5, 4],
            drawTime: 'afterDatasetsDraw',
            label: {
                display: true,
                content: `${t('distMedian')} ${formatSigned(median)}`,
                position: 'end',
                backgroundColor: currentTheme === 'light' ? 'rgba(71, 85, 105, 0.9)' : 'rgba(100, 116, 139, 0.9)',
                color: '#fff',
                font: { size: 10, weight: 'bold' },
                yAdjust: 24
            }
        };
    }

    distributionChart = new Chart(ctx, {
        type: 'bar',
        data: { datasets },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            layout: {
                padding: { top: 20, right: 15, bottom: 5, left: 15 }
            },
            interaction: { mode: 'index', intersect: false },
            scales: {
                x: {
                    type: 'linear',
                    stacked: true,
                    min: xMin,
                    max: xMax,
                    title: { display: true, text: t('offsetX') + ` (${unit.trim()})`, color: CHART_COLORS.axisTitle },
                    grid: { color: CHART_COLORS.grid },
                    ticks: {
                        color: CHART_COLORS.axisTick,
                        maxTicksLimit: 10,
                        callback: function(value) { return value.toFixed(1); }
                    }
                },
                y: {
                    stacked: true,
                    title: { display: true, text: t('frequency'), color: CHART_COLORS.axisTitle },
                    grid: { color: CHART_COLORS.grid },
                    ticks: { color: CHART_COLORS.axisTick, precision: 0 },
                    beginAtZero: true
                }
            },
            plugins: {
                legend: {
                    position: 'top',
                    labels: {
                        color: CHART_COLORS.legend,
                        boxWidth: 10,
                        boxHeight: 10,
                        font: { size: 12 },
                        padding: 10
                    }
                },
                tooltip: {
                    filter: function(item) {
                        return item.dataset.type !== 'line' && item.parsed.y > 0;
                    },
                    callbacks: {
                        title: function(items) {
                            if (!items.length || !hasBins) return '';
                            const bin = histogramData[items[0].dataIndex];
                            if (!bin) return '';
                            return `${t('offsetX')}: ${bin.start.toFixed(2)} ~ ${bin.end.toFixed(2)}${unit}`;
                        },
                        label: function(context) {
                            if (context.dataset.type === 'line') {
                                return `${t('normalFitValue')}: ${Number(context.parsed.y).toFixed(2)}`;
                            }
                            return `${context.dataset.label}: ${context.parsed.y}`;
                        },
                        footer: function(items) {
                            if (!items.length) return '';
                            const binTotal = binTotals[items[0].dataIndex];
                            return Number.isFinite(binTotal) ? `${t('frequency')}: ${binTotal}` : '';
                        }
                    }
                },
                annotation: { annotations: annotationsConfig }
            }
        }
    });
}

function renderDeltaChart() {
    // The active selection, not globalOffsets: this module is range-aware, and
    // pairing up neighbours across the edge of a selection would report a step
    // the user did not ask about -- the seam between two regions is not a step
    // in anyone's timing.
    const records = getActiveRecords();
    if (records.length === 0) return;

    const unit = getUnit();
    const deltas = buildDeltas(records);
    const stats = computeDeltaStats(deltas);
    const showOutOfRange = isChartShowOutOfRange('delta');
    const histogramData = binValues(deltas, 60, showOutOfRange ? null : calculateRobustValueRange(deltas));

    // A selection holding only one tap, or a run whose offsets are all
    // non-numeric, yields no bins. The plot is empty then, so fall back to a
    // placeholder axis -- same treatment as the distribution chart.
    const hasBins = histogramData.length > 0;
    const xMin = hasBins ? histogramData[0].start : 0;
    const xMax = hasBins ? histogramData[histogramData.length - 1].end : 1;

    const statsEl = document.getElementById('deltaStats');
    if (statsEl) {
        statsEl.innerHTML = `
            <div class="stat-tile">
                <div class="label">${t('deltaPairs')}</div>
                <div class="value">${stats ? stats.count : 0}</div>
            </div>
            <div class="stat-tile">
                <div class="label">${t('deltaMeanAbs')}</div>
                <div class="value">${stats ? stats.meanAbs.toFixed(2) + unit : '-'}</div>
            </div>
            <div class="stat-tile">
                <div class="label">${t('deltaMedianAbs')}</div>
                <div class="value">${stats ? stats.medianAbs.toFixed(2) + unit : '-'}</div>
            </div>
            <div class="stat-tile">
                <div class="label">${t('deltaMean')}</div>
                <div class="value">${stats ? (stats.mean >= 0 ? '+' : '') + stats.mean.toFixed(2) + unit : '-'}</div>
            </div>
            <div class="stat-tile">
                <div class="label">${t('deltaStdDev')}</div>
                <div class="value">${stats ? stats.stdDev.toFixed(2) + unit : '-'}</div>
            </div>
        `;
    }

    // Steps the robust axis left outside, reported rather than silently clipped
    // -- same behaviour as the distribution chart's badge.
    const outsideCount = deltas.reduce((count, value) =>
        (value < xMin || value > xMax) ? count + 1 : count, 0);
    const badgeEl = document.getElementById('deltaAxisCropBadge');
    if (badgeEl) {
        if (outsideCount > 0) {
            badgeEl.innerText = (t('axisClipped') || '')
                .replace('{min}', xMin.toFixed(1))
                .replace('{max}', xMax.toFixed(1))
                .replace('{unit}', unit)
                .replace('{count}', outsideCount);
            badgeEl.style.display = 'block';
        } else {
            badgeEl.style.display = 'none';
        }
    }

    if (deltaChart) deltaChart.destroy();

    const ctx = document.getElementById('deltaChart').getContext('2d');

    const annotationsConfig = {
        // Zero reads as "this hit landed where the previous one did": the spike
        // a run makes when it is not correcting at all, and the line the
        // histogram's asymmetry is measured against.
        zeroLine: {
            type: 'line',
            xMin: 0, xMax: 0,
            borderColor: CHART_COLORS.zeroLine,
            borderWidth: 1.5,
            label: {
                display: true,
                content: 'Δ = 0',
                position: 'start',
                backgroundColor: 'rgba(0,0,0,0.6)',
                color: '#fff',
                font: { size: 10 }
            }
        }
    };

    if (stats) {
        annotationsConfig.meanLine = {
            type: 'line',
            xMin: stats.mean, xMax: stats.mean,
            borderColor: CHART_COLORS.meanLine,
            borderWidth: 2,
            borderDash: [5, 5],
            label: {
                display: true,
                content: `μΔ = ${stats.mean >= 0 ? '+' : ''}${stats.mean.toFixed(2)}${unit}`,
                position: 'end',
                backgroundColor: CHART_COLORS.meanLabelBg,
                color: '#fff',
                font: { size: 10, weight: 'bold' },
                yAdjust: -10
            }
        };
    }

    // Indigo, to keep this histogram from reading as the offset distribution's
    // green one when both are on screen -- the two axes carry different units of
    // meaning even though both are milliseconds.
    deltaChart = new Chart(ctx, {
        type: 'bar',
        data: {
            datasets: [{
                label: t('deltaTitle'),
                data: histogramData.map(bin => ({ x: bin.center, y: bin.count })),
                backgroundColor: 'rgba(121, 134, 203, 0.6)',
                borderColor: 'rgba(121, 134, 203, 0.85)',
                borderWidth: 1,
                barPercentage: 1.0,
                categoryPercentage: 1.0
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            layout: {
                padding: { top: 25, right: 15, bottom: 5, left: 15 }
            },
            scales: {
                x: {
                    type: 'linear',
                    min: xMin,
                    max: xMax,
                    title: { display: true, text: t('deltaX') + ` (${unit.trim()})`, color: CHART_COLORS.axisTitle },
                    grid: { color: CHART_COLORS.grid },
                    ticks: {
                        color: CHART_COLORS.axisTick,
                        maxTicksLimit: 10,
                        callback: function(value) { return value.toFixed(1); }
                    }
                },
                y: {
                    title: { display: true, text: t('frequency'), color: CHART_COLORS.axisTitle },
                    grid: { color: CHART_COLORS.grid },
                    ticks: { color: CHART_COLORS.axisTick },
                    beginAtZero: true
                }
            },
            plugins: {
                // One series: the section title names it, so no legend box.
                legend: { display: false },
                tooltip: {
                    callbacks: {
                        label: function(context) {
                            return `${t('frequency')}: ${context.raw.y}`;
                        }
                    }
                },
                annotation: { annotations: annotationsConfig }
            }
        }
    });
}

function renderAcfChart() {
    // The active selection, like the delta module: a correlation is a property of
    // the stretch being looked at, and a lag that reached outside it would be
    // measuring a different run.
    const records = getActiveRecords();
    if (records.length === 0) return;

    const results = computeAutocorrelation(records);
    const lag1 = results.length > 0 ? results[0] : null;
    const strongest = getStrongestAcfLag(results);
    const cycle = typeof computeAcfCycle === 'function' ? computeAcfCycle(results) : null;

    const statsEl = document.getElementById('acfStats');
    if (statsEl) {
        statsEl.innerHTML = `
            <div class="stat-tile">
                <div class="label">${t('acfPairs')}</div>
                <div class="value">${lag1 ? lag1.pairs : 0}</div>
            </div>
            <div class="stat-tile">
                <div class="label">${t('acfLag1')}</div>
                <div class="value">${lag1 && lag1.r !== null ? lag1.r.toFixed(3) : '-'}</div>
            </div>
            <div class="stat-tile">
                <div class="label">${t('acfStrongest')}</div>
                <div class="value">${strongest ? `lag ${strongest.lag}` : '-'}</div>
            </div>
            <div class="stat-tile">
                <div class="label">${t('acfStrongest')} r</div>
                <div class="value">${strongest ? strongest.r.toFixed(3) : '-'}</div>
            </div>
            <div class="stat-tile">
                <div class="label">${t('acfCyclePeriod')}</div>
                <div class="value">${cycle && cycle.period ? 'lag ' + cycle.period : '-'}</div>
            </div>
            <div class="stat-tile">
                <div class="label">${t('acfCyclePeak')}</div>
                <div class="value">${cycle && cycle.peakR !== null ? cycle.peakR.toFixed(3) : '-'}</div>
            </div>
            <div class="stat-tile">
                <div class="label">${t('acfCycleRegularity')}</div>
                <div class="value">${cycle ? Math.round(cycle.regularity * 100) + '%' : '-'}</div>
            </div>
            <div class="stat-tile">
                <div class="label">${t('acfCycleNegativeHalf')}</div>
                <div class="value">${cycle && cycle.negativeHalf ? '✓' : '—'}</div>
            </div>
        `;
    }

    // Fifty lags are fifty chances for one to cross its band on noise alone, and
    // at 5% that is two or three of them. Said out loud next to the plot, because
    // a reader who finds a single spike at lag 34 has no way to know that from
    // the picture.
    const noteEl = document.getElementById('acfNote');
    if (noteEl) {
        const cycleNote = cycle && cycle.period
            ? ' · ' + t('acfCycleFound')
                .replace('{lag}', String(cycle.period))
                .replace('{reg}', Math.round(cycle.regularity * 100) + '%')
            : '';
        noteEl.innerText = results.length > 0 ? t('acfMultiTest') + cycleNote : '';
        noteEl.style.display = results.length > 0 ? 'block' : 'none';
    }

    if (acfChart) acfChart.destroy();

    const ctx = document.getElementById('acfChart').getContext('2d');

    const bandHalfWidth = (entry) => getAcfBandHalfWidth(entry.pairs);
    const maxAbsR = results.reduce((max, entry) =>
        entry.r === null ? max : Math.max(max, Math.abs(entry.r)), 0);
    const maxBand = results.reduce((max, entry) => {
        const halfWidth = bandHalfWidth(entry);
        return halfWidth === null ? max : Math.max(max, halfWidth);
    }, 0);

    // A full +/-1 axis would squash every real autocorrelation in timing data into
    // the middle and leave the band a hairline on the zero line. The window is
    // whatever the data and the band actually occupy, floored at +/-0.2 so a flat
    // run does not blow a 0.01 wobble up to full height, and capped at +/-1
    // because a correlation cannot leave it.
    const span = Math.min(1, Math.max(0.2, maxAbsR * 1.3, maxBand * 1.3));

    acfChart = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: results.map(entry => String(entry.lag)),
            datasets: [
                {
                    label: t('acfTitle'),
                    data: results.map(entry => entry.r),
                    backgroundColor: 'rgba(0, 188, 212, 0.7)',
                    borderColor: 'rgba(0, 188, 212, 0.9)',
                    borderWidth: 1,
                    barPercentage: 0.7,
                    categoryPercentage: 1.0,
                    order: 2
                },
                {
                    label: t('acfBand'),
                    data: results.map(entry => bandHalfWidth(entry)),
                    type: 'line',
                    borderColor: CHART_COLORS.bandLine,
                    borderWidth: 1,
                    borderDash: [4, 4],
                    pointRadius: 0,
                    fill: false,
                    order: 0
                },
                {
                    // Second half of the band, filled towards the first: one
                    // shaded funnel rather than two loose lines. Kept out of the
                    // legend and the tooltip, which would otherwise name the same
                    // band twice.
                    label: t('acfBand'),
                    data: results.map(entry => {
                        const halfWidth = bandHalfWidth(entry);
                        return halfWidth === null ? null : -halfWidth;
                    }),
                    type: 'line',
                    borderColor: CHART_COLORS.bandLine,
                    borderWidth: 1,
                    borderDash: [4, 4],
                    pointRadius: 0,
                    fill: { target: 1 },
                    backgroundColor: CHART_COLORS.bandFill,
                    order: 1
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            layout: {
                padding: { top: 25, right: 15, bottom: 5, left: 15 }
            },
            scales: {
                x: {
                    title: { display: true, text: t('acfX'), color: CHART_COLORS.axisTitle },
                    grid: { color: CHART_COLORS.grid },
                    ticks: {
                        color: CHART_COLORS.axisTick,
                        // The labels are already the lag numbers; this only thins
                        // them out when 50 ticks would collide.
                        maxTicksLimit: 12
                    }
                },
                y: {
                    min: -span,
                    max: span,
                    title: { display: true, text: t('returnCorr'), color: CHART_COLORS.axisTitle },
                    grid: { color: CHART_COLORS.grid },
                    ticks: { color: CHART_COLORS.axisTick, callback: function(value) { return value.toFixed(2); } }
                }
            },
            plugins: {
                legend: {
                    position: 'top',
                    labels: {
                        color: '#fff',
                        boxWidth: 12,
                        font: { size: 14 },
                        padding: 15,
                        filter: (item) => item.datasetIndex !== 2
                    }
                },
                tooltip: {
                    mode: 'index',
                    intersect: false,
                    filter: (item) => item.datasetIndex !== 2,
                    callbacks: {
                        title: (items) => `lag ${items[0].label}`,
                        label: (context) => {
                            if (context.datasetIndex === 0) {
                                return context.parsed.y === null || context.parsed.y === undefined
                                    ? t('acfPairs') + ': 0'
                                    : `${t('returnCorr')}: ${context.parsed.y.toFixed(3)}`;
                            }
                            return `${t('acfBand')}: ±${Math.abs(context.parsed.y).toFixed(3)}`;
                        },
                        afterLabel: (context) => {
                            const entry = results[context.dataIndex];
                            return context.datasetIndex === 0 && entry
                                ? `${t('acfPairs')}: ${entry.pairs}`
                                : '';
                        }
                    }
                },
                annotation: {
                    annotations: {
                        // Sign boundary: a bar above it means the two lags move
                        // together, below it means each undoes the other.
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
