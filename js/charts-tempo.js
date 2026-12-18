// charts-tempo.js -- BPM series and segment table, the floor index chart, and
// the previous-vs-next return map.

function isBpmHitAxis() {
    return document.getElementById('bpmUseHitCheckbox')?.checked === true;
}

// BPM per hit. TBPM -- the floor's BPM already scaled by speed and pitch -- is
// what the judgment bands and the ms/deg conversion work from; records from
// logs without the v8/v9 hit context borrow the header value, so an older log
// draws one flat line instead of nothing.
//
// CBPM and KPS come straight from the log's tempo pair: CBPM is 60 over the
// time the game will spend on the floor, so it is the real charting tempo, and
// KPS is that over 60. Both sit on the right-hand axis with speed, which keeps
// the BPM axis readable when the pair and the floor tempo differ by a factor.
function getHeaderBpmFallbacks() {
    const bpm = Number(currentMetaData && currentMetaData.bpm);
    const speed = Number(currentMetaData && currentMetaData.speed);
    const pitch = Number(currentMetaData && currentMetaData.pitch);
    return {
        bpm: bpm > 0 ? bpm : null,
        speed: speed > 0 ? speed : 1,
        pitch: pitch > 0 ? pitch : 1
    };
}

function buildBpmSeries(useHitAxis, records) {
    if (!records) records = getActiveRecords();
    const fallback = getHeaderBpmFallbacks();
    const fallbackEffective = headerEffectiveBpm();
    const series = { effective: [], speed: [], cbpm: [], kps: [] };

    records.forEach((item, index) => {
        const x = getChartX(item, index, useHitAxis);
        if (!Number.isFinite(x)) return;

        const effective = recordEffectiveBpm(item) || fallbackEffective;
        if (effective > 0) series.effective.push({ x, y: effective });

        const speed = Number.isFinite(item[REC.SPEED]) && item[REC.SPEED] > 0
            ? item[REC.SPEED]
            : fallback.speed;
        series.speed.push({ x, y: speed });

        // Logs that predate the tempo pair simply leave both series empty.
        const cbpm = item[REC.CBPM];
        if (Number.isFinite(cbpm) && cbpm > 0) series.cbpm.push({ x, y: cbpm });

        const kps = recordKps(item);
        if (kps !== null) series.kps.push({ x, y: kps });
    });

    return series;
}

// Consecutive hits that share an effective BPM, in play order. Unlike the band
// segmenter this keeps record indices, because the segment table reports on the
// hits inside each stretch rather than only shading them.
function buildBpmSegments(records) {
    const fallback = headerEffectiveBpm();
    const segments = [];

    records.forEach((item, index) => {
        const bpm = recordEffectiveBpm(item) || fallback;
        if (!(bpm > 0)) return;

        const last = segments[segments.length - 1];
        if (last && !bpmDiffers(bpm, last.bpm)) {
            last.endIndex = index;
        } else {
            segments.push({ bpm, startIndex: index, endIndex: index });
        }
    });

    return segments;
}

// Per-segment scoreboard: mean in the page's current unit, UR in milliseconds
// (the unit UR is defined in), Perfect rate and early/late bias.
function computeBpmSegmentStats(segment, records) {
    const slice = records.slice(segment.startIndex, segment.endIndex + 1);
    const values = slice.map(item => item[0]).filter(value => !isNaN(value));
    const msValues = slice.map(item => item[REC.MS]).filter(value => Number.isFinite(value));
    const perfect = slice.reduce(
        (count, item) => count + (isPerfectFamilyCode(item[REC.JUDGE]) ? 1 : 0), 0);

    const mean = values.length > 0
        ? values.reduce((sum, value) => sum + value, 0) / values.length
        : null;

    let ur = null;
    if (msValues.length > 0) {
        const msMean = msValues.reduce((sum, value) => sum + value, 0) / msValues.length;
        const msVariance = msValues.reduce((sum, value) => sum + (value - msMean) ** 2, 0) / msValues.length;
        ur = Math.sqrt(msVariance) * 10;
    }

    let bias = null;
    if (mean !== null) {
        if (Math.abs(mean) < 1e-9) bias = 'even';
        else bias = mean < 0 ? 'early' : 'late';
    }

    return {
        hits: slice.length,
        mean,
        ur,
        perfectRate: slice.length > 0 ? perfect / slice.length : null,
        bias
    };
}

// A log with a change every few hits would produce a table taller than the page
// is; the cap keeps the DOM bounded and the note says what was left out.
const BPM_SEGMENT_TABLE_MAX = 200;

function renderBpmSegmentTable(segments, records, unit) {
    const container = document.getElementById('bpmSegments');
    if (!container) return;

    if (segments.length === 0) {
        container.innerHTML = '';
        return;
    }

    const shown = segments.slice(0, BPM_SEGMENT_TABLE_MAX);
    const rows = shown.map(segment => {
        const stats = computeBpmSegmentStats(segment, records);
        const first = records[segment.startIndex];
        const last = records[segment.endIndex];
        const range = `${getRecordHitNumber(first)}-${getRecordHitNumber(last)}`;
        const format = (value, digits = 2) => Number.isFinite(value) ? value.toFixed(digits) : '-';
        const biasKey = stats.bias === 'early' ? 'biasEarly'
            : stats.bias === 'late' ? 'biasLate' : 'biasEven';
        const biasClass = stats.bias === 'early' ? 'bias-early'
            : stats.bias === 'late' ? 'bias-late' : '';

        return `
            <tr>
                <td>${range}</td>
                <td>${segment.bpm.toFixed(2)}</td>
                <td>${stats.hits}</td>
                <td>${format(stats.mean)}${unit}</td>
                <td>${format(stats.ur)}</td>
                <td>${stats.perfectRate === null ? '-' : (stats.perfectRate * 100).toFixed(1) + '%'}</td>
                <td class="${biasClass}">${stats.bias ? t(biasKey) : '-'}</td>
            </tr>`;
    }).join('');

    const note = segments.length > shown.length
        ? `<div class="bpm-segments-note">${t('bpmSegTruncated')
            .replace('{count}', segments.length)
            .replace('{shown}', shown.length)}</div>`
        : '';

    container.innerHTML = `
        <table>
            <thead>
                <tr>
                    <th>${t('bpmSegRange')}</th>
                    <th>${t('bpmSegBpm')}</th>
                    <th>${t('bpmSegHits')}</th>
                    <th>${t('bpmSegMean')}</th>
                    <th>${t('bpmSegUR')}</th>
                    <th>${t('bpmSegPerfect')}</th>
                    <th>${t('bpmSegBias')}</th>
                </tr>
            </thead>
            <tbody>${rows}</tbody>
        </table>
        ${note}`;
}

// Vertical guides on the offset charts at every BPM change, so a dip in the
// scatter or the rolling mean can be checked against a tempo change at a
// glance. A chart that changes faster than the eye can follow gets no guides
// rather than a wall of lines.
const BPM_MARKER_MAX = 60;

function buildBpmChangeMarkers(records, useHitAxis) {
    const fallback = headerEffectiveBpm();
    const annotations = {};
    let previous = null;
    let count = 0;

    for (let index = 0; index < records.length; index++) {
        const bpm = recordEffectiveBpm(records[index]) || fallback;
        if (!(bpm > 0)) continue;

        if (previous !== null && bpmDiffers(bpm, previous)) {
            const x = getChartX(records[index], index, useHitAxis);
            if (!Number.isFinite(x)) {
                previous = bpm;
                continue;
            }
            if (count >= BPM_MARKER_MAX) return {};

            count++;
            annotations[`bpmChange${count}`] = {
                type: 'line',
                xMin: x,
                xMax: x,
                borderColor: 'rgba(79, 195, 247, 0.4)',
                borderWidth: 1,
                borderDash: [4, 4]
            };
        }

        previous = bpm;
    }

    return annotations;
}

// Float-epsilon comparison: a constant-BPM run can still carry tiny per-hit
// differences, and those must not read as tempo changes. Same tolerance the
// band segmenter uses.
function bpmDiffers(a, b) {
    return Math.abs(a - b) > Math.max(1e-6, Math.max(Math.abs(a), Math.abs(b)) * 1e-6);
}

function renderBpmChart() {
    const records = getActiveRecords();
    if (records.length === 0) return;

    const filterContainer = document.getElementById('bpmFilterContainer');
    if (filterContainer) filterContainer.style.display = 'flex';

    const useHitAxis = isBpmHitAxis();
    const useTimeline = !useHitAxis && hasTimelineData();
    const unit = getUnit();
    const series = buildBpmSeries(useHitAxis, records);
    const segments = buildBpmSegments(records);

    const statsEl = document.getElementById('bpmStats');
    if (statsEl) {
        // reduce, not Math.min(...values): a long run would blow the argument
        // limit of a spread call.
        const minBpm = series.effective.reduce((min, point) => Math.min(min, point.y), Infinity);
        const maxBpm = series.effective.reduce((max, point) => Math.max(max, point.y), -Infinity);
        const format = value => Number.isFinite(value) ? value.toFixed(2) : '-';

        statsEl.innerHTML = `
            <div class="stat-tile">
                <div class="label">${t('bpmMin')}</div>
                <div class="value">${format(minBpm)}</div>
            </div>
            <div class="stat-tile">
                <div class="label">${t('bpmMax')}</div>
                <div class="value">${format(maxBpm)}</div>
            </div>
            <div class="stat-tile">
                <div class="label">${t('bpmChanges')}</div>
                <div class="value">${Math.max(0, segments.length - 1)}</div>
            </div>
        `;
    }

    renderBpmSegmentTable(segments, records, unit);

    const showSpeed = document.getElementById('bpmSpeedCheckbox')?.checked === true;
    const showCbpm = document.getElementById('bpmCbpmCheckbox')?.checked === true;
    const showKps = document.getElementById('bpmKpsCheckbox')?.checked === true;

    const datasets = [{
        label: t('bpmTbpm'),
        data: series.effective,
        borderColor: CHART_COLORS.bpmLine,
        borderWidth: 2,
        pointRadius: 0,
        pointHoverRadius: 5,
        // BPM holds until the floor changes it; a diagonal would suggest a
        // gradual tempo slide the level does not have.
        stepped: 'after',
        fill: false
    }];

    // CBPM is a tempo in BPM, so it stays on the left axis and reads directly
    // against TBPM: when they separate, the floor is only part of a beat.
    if (showCbpm) {
        datasets.push({
            label: t('bpmCbpm'),
            data: series.cbpm,
            borderColor: CHART_COLORS.seriesGreen,
            borderWidth: 1.5,
            pointRadius: 0,
            pointHoverRadius: 4,
            stepped: 'after',
            fill: false
        });
    }

    // Speed and KPS are multipliers-ish (0.5-4, single-digit), so they take the
    // right-hand axis; sharing the BPM axis would flatten them to the baseline.
    if (showSpeed) {
        datasets.push({
            label: t('speed'),
            data: series.speed,
            yAxisID: 'y1',
            borderColor: CHART_COLORS.seriesPurple,
            borderWidth: 1.5,
            borderDash: [5, 4],
            pointRadius: 0,
            pointHoverRadius: 4,
            stepped: 'after',
            fill: false
        });
    }

    if (showKps) {
        datasets.push({
            label: t('bpmKps'),
            data: series.kps,
            yAxisID: 'y2',
            borderColor: CHART_COLORS.meanLine,
            borderWidth: 1.5,
            borderDash: [2, 3],
            pointRadius: 0,
            pointHoverRadius: 4,
            stepped: 'after',
            fill: false
        });
    }

    const scales = {
        x: {
            type: 'linear',
            title: { display: true, text: useTimeline ? t('timeX') : t('keyX'), color: CHART_COLORS.axisTitle },
            grid: { color: CHART_COLORS.grid },
            ticks: { color: CHART_COLORS.axisTick, maxTicksLimit: 12 }
        },
        y: {
            title: { display: true, text: t('bpm'), color: CHART_COLORS.axisTitle },
            grid: { color: CHART_COLORS.grid },
            ticks: { color: CHART_COLORS.axisTick }
        }
    };

    if (showSpeed) {
        scales.y1 = {
            position: 'right',
            title: { display: true, text: t('bpmFactor'), color: CHART_COLORS.axisTitle },
            grid: { drawOnChartArea: false },
            ticks: { color: CHART_COLORS.axisTick, callback: value => `${value}×` }
        };
    }

    // Both right-hand axes stay clear of the plot area so the BPM grid is the
    // only one drawn; KPS sits outside speed, which keeps the ticks apart.
    if (showKps) {
        scales.y2 = {
            position: 'right',
            title: { display: true, text: t('bpmKps'), color: CHART_COLORS.axisTitle },
            grid: { drawOnChartArea: false },
            ticks: { color: CHART_COLORS.axisTick },
            offset: showSpeed
        };
    }

    if (bpmChart) bpmChart.destroy();

    const ctx = document.getElementById('bpmChart').getContext('2d');
    bpmChart = new Chart(ctx, {
        type: 'line',
        data: { datasets },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            interaction: { mode: 'index', intersect: false },
            scales,
            plugins: {
                zoom: buildChartZoom('x'),
                legend: {
                    position: 'top',
                    labels: { color: CHART_COLORS.legend, boxWidth: 12, font: { size: 14 }, padding: 15 }
                },
                tooltip: {
                    callbacks: {
                        title: items => items.length > 0
                            ? `${useTimeline ? t('timeX') : t('keyX')} ${items[0].parsed.x.toFixed(0)}`
                            : '',
                        label: context => {
                            const factor = context.dataset.yAxisID === 'y1' ? '×' : '';
                            return `${context.dataset.label}: ${context.parsed.y.toFixed(2)}${factor}`;
                        }
                    }
                }
            }
        }
    });
}

// Consecutive hits sharing a floor id. In ADOFAI a floor can carry more than
// one planet, and those hits are logged back to back under the same id -- so a
// group of two or more is exactly the chord / multipress case. A record with no
// context (old logs, floor -1) breaks the current group instead of joining it.
function buildFloorGroups(records) {
    const groups = [];
    let current = null;

    records.forEach((item, index) => {
        const floorId = item[REC.FLOOR];
        if (!(floorId >= 0)) {
            current = null;
            return;
        }

        if (current && current.floorId === floorId) {
            current.endIndex = index;
            current.records.push(item);
        } else {
            current = { floorId, startIndex: index, endIndex: index, records: [item] };
            groups.push(current);
        }
    });

    return groups;
}

function renderReturnChart() {
    const records = getActiveRecords();
    if (records.length === 0) return;

    const unit = getUnit();
    const pairs = buildReturnPairs(records);
    const correlation = computeCorrelation(pairs);
    const verdictKey = getReturnVerdictKey(correlation);
    const limit = getSymmetricOffsetLimit(pairs, isChartShowOutOfRange('returnMap'));
    // The return map has two candidate axes: y = x (error carries over) and
    // y = -x (error is corrected). People usually show both, scripts mostly the
    // first. sigmaPerp / sigmaParallel quantifies how much the cloud hugs y = x.
    const axes = typeof computeReturnAxes === 'function' ? computeReturnAxes(pairs) : null;

    const statsEl = document.getElementById('returnStats');
    if (statsEl) {
        statsEl.innerHTML = `
            <div class="stat-tile">
                <div class="label">${t('returnPairs')}</div>
                <div class="value">${pairs.length}</div>
            </div>
            <div class="stat-tile">
                <div class="label">${t('returnCorr')}</div>
                <div class="value">${correlation === null ? '-' : correlation.toFixed(3)}</div>
            </div>
            <div class="stat-tile">
                <div class="label">${t('returnVerdict')}</div>
                <div class="value">${verdictKey ? t(verdictKey) : '-'}</div>
            </div>
            <div class="stat-tile">
                <div class="label">${t('returnAxisRatio')}</div>
                <div class="value">${axes && axes.ratio !== null ? axes.ratio.toFixed(3) : '-'}</div>
            </div>
            <div class="stat-tile">
                <div class="label">${t('returnOpposite')}</div>
                <div class="value">${axes ? (axes.oppositeShare * 100).toFixed(1) + '%' : '-'}</div>
            </div>
        `;
    }

    // Points the robust axis limit left outside, reported rather than silently
    // clipped -- same behaviour as the distribution chart's axis badge.
    const outside = pairs.reduce((count, pair) =>
        (Math.abs(pair.previous) > limit || Math.abs(pair.current) > limit) ? count + 1 : count, 0);
    const badgeEl = document.getElementById('returnAxisCropBadge');
    if (badgeEl) {
        if (outside > 0) {
            badgeEl.innerText = (t('axisClipped') || '')
                .replace('{min}', (-limit).toFixed(1))
                .replace('{max}', limit.toFixed(1))
                .replace('{unit}', unit)
                .replace('{count}', outside);
            badgeEl.style.display = 'block';
        } else {
            badgeEl.style.display = 'none';
        }
    }

    if (returnChart) returnChart.destroy();

    const ctx = document.getElementById('returnChart').getContext('2d');
    returnChart = new Chart(ctx, {
        type: 'scatter',
        data: {
            datasets: [{
                label: t('returnTitle'),
                // normalized is deliberately not set: x is the previous offset,
                // which is not sorted.
                data: pairs.map(pair => ({ x: pair.previous, y: pair.current, hit: pair.hit })),
                backgroundColor: 'rgba(79, 195, 247, 0.55)',
                pointRadius: 3,
                pointHoverRadius: 6,
                showLine: false
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            scales: {
                x: {
                    type: 'linear',
                    min: -limit,
                    max: limit,
                    title: { display: true, text: `${t('returnX')} (${unit.trim()})`, color: CHART_COLORS.axisTitle },
                    grid: { color: CHART_COLORS.grid },
                    ticks: { color: CHART_COLORS.axisTick }
                },
                y: {
                    type: 'linear',
                    min: -limit,
                    max: limit,
                    title: { display: true, text: t('offsetX') + ` (${unit.trim()})`, color: CHART_COLORS.axisTitle },
                    grid: { color: CHART_COLORS.grid },
                    ticks: { color: CHART_COLORS.axisTick }
                }
            },
            plugins: {
                zoom: buildChartZoom('xy'),
                // One series: the section title names it, so no legend box.
                legend: { display: false },
                tooltip: {
                    callbacks: {
                        label: context => {
                            const pair = context.raw;
                            return `${t('keyX')} ${pair.hit}: ${pair.x.toFixed(2)} → ${pair.y.toFixed(2)}${unit}`;
                        }
                    }
                },
                annotation: {
                    annotations: {
                        diagonal: {
                            type: 'line',
                            xMin: -limit, xMax: limit, yMin: -limit, yMax: limit,
                            borderColor: CHART_COLORS.bandZero,
                            borderWidth: 1,
                            borderDash: [6, 6],
                            label: {
                                display: true,
                                content: 'y = x',
                                position: 'end',
                                backgroundColor: 'rgba(0,0,0,0.6)',
                                color: '#fff',
                                font: { size: 10 }
                            }
                        },
                        antiDiagonal: {
                            type: 'line',
                            xMin: -limit, xMax: limit, yMin: limit, yMax: -limit,
                            borderColor: 'rgba(160, 255, 78, 0.4)',
                            borderWidth: 1,
                            borderDash: [4, 6],
                            label: {
                                display: true,
                                content: 'y = -x',
                                position: 'start',
                                backgroundColor: 'rgba(0,0,0,0.55)',
                                color: '#a0ff4e',
                                font: { size: 10 }
                            }
                        },
                        zeroX: {
                            type: 'line',
                            xMin: 0, xMax: 0, yMin: -limit, yMax: limit,
                            borderColor: CHART_COLORS.bandZero,
                            borderWidth: 1
                        },
                        zeroY: {
                            type: 'line',
                            yMin: 0, yMax: 0, xMin: -limit, xMax: limit,
                            borderColor: CHART_COLORS.bandZero,
                            borderWidth: 1
                        }
                    }
                }
            }
        }
    });
}
