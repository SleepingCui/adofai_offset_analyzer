// export.js -- PNG export for the analysis. Two entry points: one tall image of
// everything currently on screen, or a hand-picked set of charts as separate
// files. Everything is composed on a plain 2D canvas instead of a screenshot
// library: no new dependency, and the page keeps working offline and straight
// from disk (file://), where modules and fetch are blocked.

const EXPORT_STAGE_WIDTH = 1320;
const EXPORT_PAGE_WIDTH = EXPORT_STAGE_WIDTH + 96;
const EXPORT_PAGE_PADDING = 48;
const EXPORT_FONT_STACK = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const EXPORT_MAX_CANVAS_DIM = 32000;
// Capped well below the browser maximum: an analysis page can stack twenty
// charts into one very tall image, and a 300 MB backing store is not worth it.
const EXPORT_MAX_CANVAS_AREA = 64e6;

const EXPORT_FONTS = {
    kicker: '700 10px ' + EXPORT_FONT_STACK,
    title: '700 32px ' + EXPORT_FONT_STACK,
    section: '700 20px ' + EXPORT_FONT_STACK,
    subtitle: '400 13px ' + EXPORT_FONT_STACK,
    label: '600 10px ' + EXPORT_FONT_STACK,
    value: '700 17px ' + EXPORT_FONT_STACK,
    valueLarge: '700 18px ' + EXPORT_FONT_STACK,
    bigValue: '700 26px ' + EXPORT_FONT_STACK,
    small: '400 12px ' + EXPORT_FONT_STACK,
    note: '400 12.5px ' + EXPORT_FONT_STACK,
    noteStrong: '600 12.5px ' + EXPORT_FONT_STACK,
    chip: '400 12px ' + EXPORT_FONT_STACK,
    xacc: '700 15px ' + EXPORT_FONT_STACK,
    footer: '400 11px ' + EXPORT_FONT_STACK
};

let exportStageEl = null;
let exportRunning = false;
let exportToastTimer = 0;
let exportLastFocus = null;

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initExportUi);
} else {
    initExportUi();
}

// ---- UI -------------------------------------------------------------------

function initExportUi() {
    const toggle = document.getElementById('exportToggle');
    const panel = document.getElementById('exportMenuPanel');
    if (!toggle || !panel) return;

    toggle.addEventListener('click', event => {
        event.stopPropagation();
        setExportMenuOpen(panel.hidden);
    });

    const imageBtn = document.getElementById('exportImageBtn');
    if (imageBtn) imageBtn.addEventListener('click', () => {
        setExportMenuOpen(false);
        runFullImageExport();
    });

    const chartsBtn = document.getElementById('exportChartsBtn');
    if (chartsBtn) chartsBtn.addEventListener('click', () => {
        setExportMenuOpen(false);
        openExportModal();
    });

    document.addEventListener('click', event => {
        if (panel.hidden) return;
        if (event.target.closest('#exportMenu')) return;
        setExportMenuOpen(false);
    });

    // Capture phase: settings.js listens for Escape on the document too, and
    // the export dialog sits above the settings drawer.
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        const modal = document.getElementById('exportModal');
        if (modal && !modal.hidden) {
            event.preventDefault();
            event.stopPropagation();
            if (!exportRunning) closeExportModal();
            return;
        }
        if (panel && !panel.hidden) {
            event.preventDefault();
            event.stopPropagation();
            setExportMenuOpen(false);
        }
    }, true);

    const backdrop = document.getElementById('exportBackdrop');
    if (backdrop) backdrop.addEventListener('click', () => {
        if (!exportRunning) closeExportModal();
    });
    const closeBtn = document.getElementById('exportClose');
    if (closeBtn) closeBtn.addEventListener('click', () => {
        if (!exportRunning) closeExportModal();
    });
    const cancelBtn = document.getElementById('exportCancel');
    if (cancelBtn) cancelBtn.addEventListener('click', () => {
        if (!exportRunning) closeExportModal();
    });

    const selectAll = document.getElementById('exportSelectAll');
    if (selectAll) selectAll.addEventListener('click', () => setExportSelection('all'));
    const selectVisible = document.getElementById('exportSelectVisible');
    if (selectVisible) selectVisible.addEventListener('click', () => setExportSelection('visible'));
    const selectNone = document.getElementById('exportSelectNone');
    if (selectNone) selectNone.addEventListener('click', () => setExportSelection('none'));

    const list = document.getElementById('exportList');
    if (list) list.addEventListener('change', event => {
        if (event.target.matches('input[data-export-key]')) updateExportCount();
    });
    const summaryCheck = document.getElementById('exportSummaryCheck');
    if (summaryCheck) summaryCheck.addEventListener('change', updateExportCount);

    const download = document.getElementById('exportDownload');
    if (download) download.addEventListener('click', runChartExport);

    // Move the dialog out of the way when the browser window shrinks below it.
    initAiExportUi();
    window.addEventListener('resize', positionExportModal);
}

function setExportMenuOpen(open) {
    const panel = document.getElementById('exportMenuPanel');
    const toggle = document.getElementById('exportToggle');
    if (!panel || !toggle) return;
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
}

function openExportModal() {
    if (globalOffsets.length === 0) {
        showExportToast(t('exportNoCharts'), true);
        return;
    }
    exportLastFocus = document.activeElement;
    const summaryCheck = document.getElementById('exportSummaryCheck');
    if (summaryCheck) summaryCheck.checked = true;
    buildExportList();
    setExportStatus('');
    setExportProgress(0, 0);
    const progress = document.getElementById('exportProgress');
    if (progress) progress.hidden = true;
    const backdrop = document.getElementById('exportBackdrop');
    const modal = document.getElementById('exportModal');
    if (backdrop) backdrop.hidden = false;
    if (modal) modal.hidden = false;
    document.body.classList.add('export-open');
    positionExportModal();
    const closeBtn = document.getElementById('exportClose');
    if (closeBtn) closeBtn.focus();
}

function closeExportModal() {
    const modal = document.getElementById('exportModal');
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    const backdrop = document.getElementById('exportBackdrop');
    if (backdrop) backdrop.hidden = true;
    document.body.classList.remove('export-open');
    if (exportLastFocus && typeof exportLastFocus.focus === 'function') exportLastFocus.focus();
    exportLastFocus = null;
}

function positionExportModal() {
    const modal = document.getElementById('exportModal');
    if (!modal || modal.hidden) return;
    // The CSS keeps the dialog centred and inside the viewport; this exists so
    // a resize does not leave it clipped by a stale translate.
    modal.style.left = '50%';
    modal.style.top = '50%';
}

function buildExportList() {
    const list = document.getElementById('exportList');
    if (!list) return;
    list.innerHTML = '';

    CHART_SECTIONS.forEach(entry => {
        const section = document.getElementById(entry.sectionId);
        const heading = section ? section.querySelector('h3') : null;
        const title = heading ? heading.textContent.trim() : t(entry.titleKey);
        const available = isExportEntryAvailable(entry);

        const row = document.createElement('label');
        row.className = 'export-row' + (available ? '' : ' is-unavailable');
        row.htmlFor = 'export-chart-' + entry.key;

        const input = document.createElement('input');
        input.type = 'checkbox';
        input.id = 'export-chart-' + entry.key;
        input.dataset.exportKey = entry.key;
        input.dataset.exportUnavailable = available ? '0' : '1';
        input.checked = available && !!entry.visible;
        input.disabled = !available;

        const name = document.createElement('span');
        name.className = 'export-row-name';
        name.textContent = title;

        const badge = document.createElement('span');
        badge.className = 'export-row-badge';
        badge.textContent = !available
            ? t('exportNoData')
            : (entry.visible ? t('exportShown') : t('exportHidden'));

        row.append(input, name, badge);
        list.appendChild(row);
    });

    updateExportCount();
}

function isExportEntryAvailable(entry) {
    if (globalOffsets.length === 0) return false;
    if (entry.key === 'compare') {
        return typeof forensicCompare !== 'undefined' && !!forensicCompare;
    }
    return true;
}

function setExportSelection(mode) {
    const summaryCheck = document.getElementById('exportSummaryCheck');
    if (summaryCheck) summaryCheck.checked = mode !== 'none';
    document.querySelectorAll('#exportList input[data-export-key]').forEach(input => {
        if (input.dataset.exportUnavailable === '1') {
            input.checked = false;
            return;
        }
        if (mode === 'none') {
            input.checked = false;
            return;
        }
        const entry = getChartSection(input.dataset.exportKey);
        input.checked = mode === 'visible' ? !!(entry && entry.visible) : true;
    });
    updateExportCount();
}

function updateExportCount() {
    const inputs = Array.from(document.querySelectorAll('#exportList input[data-export-key]'));
    const summaryCheck = document.getElementById('exportSummaryCheck');
    const summarySelected = summaryCheck && summaryCheck.checked ? 1 : 0;
    const summaryAvailable = summaryCheck ? 1 : 0;
    const selected = inputs.filter(input => input.checked).length + summarySelected;
    const available = inputs.filter(input => input.dataset.exportUnavailable !== '1').length + summaryAvailable;
    const count = document.getElementById('exportCount');
    if (count) {
        count.textContent = t('exportCount')
            .replace('{selected}', String(selected))
            .replace('{total}', String(available));
    }
}

function setExportStatus(message, isError) {
    const el = document.getElementById('exportStatus');
    if (!el) return;
    el.textContent = message || '';
    el.classList.toggle('is-error', !!isError);
}

function setExportProgress(done, total) {
    const wrap = document.getElementById('exportProgress');
    const bar = document.getElementById('exportProgressBar');
    if (!wrap || !bar) return;
    wrap.hidden = false;
    bar.style.width = total > 0 ? Math.round(done / total * 100) + '%' : '0%';
}

function setExportBusy(busy) {
    exportRunning = !!busy;
    const modal = document.getElementById('exportModal');
    if (modal) modal.classList.toggle('is-busy', !!busy);

    ['exportDownload', 'exportCancel', 'exportClose', 'exportSelectAll', 'exportSelectVisible', 'exportSelectNone', 'exportSummaryCheck']
        .forEach(id => {
            const el = document.getElementById(id);
            if (el) el.disabled = !!busy;
        });

    document.querySelectorAll('#exportList input[data-export-key]').forEach(input => {
        input.disabled = !!busy || input.dataset.exportUnavailable === '1';
    });
}

// ---- Toast ----------------------------------------------------------------

function ensureExportToast() {
    let toast = document.getElementById('exportToast');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'exportToast';
        toast.className = 'export-toast';
        toast.setAttribute('role', 'status');
        toast.setAttribute('aria-live', 'polite');
        document.body.appendChild(toast);
    }
    return toast;
}

function showExportToast(message, isError, duration) {
    const toast = ensureExportToast();
    toast.textContent = message;
    toast.classList.toggle('is-error', !!isError);
    toast.classList.add('is-visible');
    clearTimeout(exportToastTimer);
    const ttl = duration === undefined ? 3200 : duration;
    exportToastTimer = ttl > 0 ? setTimeout(() => toast.classList.remove('is-visible'), ttl) : 0;
}

// ---- Staging --------------------------------------------------------------
// Chart.js sizes a canvas from its container. A section that is hidden (or one
// that sits in a half-width two-column grid) would be captured at the wrong
// size, so the section is parked in a fixed 1320px stage while it renders and
// is put back -- and, when it is on screen, resized back to the real layout --
// before the browser gets a chance to paint.

function getExportStage() {
    if (!exportStageEl || !document.body.contains(exportStageEl)) {
        exportStageEl = document.createElement('div');
        exportStageEl.className = 'export-stage';
        exportStageEl.setAttribute('aria-hidden', 'true');
        document.body.appendChild(exportStageEl);
    }
    return exportStageEl;
}

function withStagedSections(entries, build) {
    const stage = getExportStage();
    const records = [];

    entries.forEach(entry => {
        const section = document.getElementById(entry.sectionId);
        if (!section || !section.parentNode) return;
        records.push({
            entry,
            section,
            parent: section.parentNode,
            next: section.nextSibling,
            wasHidden: section.hidden
        });
    });
    if (!records.length) return null;

    const container = document.getElementById('chartsContainer');
    const pinnedHeight = container ? container.offsetHeight : 0;
    if (container && pinnedHeight > 0) container.style.minHeight = pinnedHeight + 'px';

    let result = null;
    try {
        records.forEach(record => {
            stage.appendChild(record.section);
            record.section.hidden = false;
            try {
                record.entry.render();
            } catch (err) {
                console.warn('[export] could not render chart', record.entry.key, err);
            }
            record.parts = collectSectionParts(record.entry, record.section);
        });
        result = build(records);
    } finally {
        for (let i = records.length - 1; i >= 0; i--) {
            const record = records[i];
            if (record.next && record.next.parentNode === record.parent) {
                record.parent.insertBefore(record.section, record.next);
            } else {
                record.parent.appendChild(record.section);
            }
            record.section.hidden = record.wasHidden;
        }
        if (container) container.style.minHeight = '';

        // The chart was built at stage width; ask Chart.js to lay it out
        // again for its real container. resize() keeps the zoom/pan state that
        // a re-render would throw away.
        records.forEach(record => {
            if (record.wasHidden || globalOffsets.length === 0) return;
            if (typeof Chart === 'undefined' || typeof Chart.getChart !== 'function') return;
            record.section.querySelectorAll('.chart-canvas-box canvas').forEach(canvas => {
                try {
                    const chart = Chart.getChart(canvas);
                    if (chart) chart.resize();
                } catch (err) {
                    // A chart that cannot resize keeps the stage size until the
                    // next window resize or data change.
                }
            });
        });
    }
    return result;
}

function collectSectionParts(entry, section) {
    const heading = section.querySelector('h3');
    const title = heading ? heading.textContent.trim() : t(entry.titleKey);

    // A section may contain several subplot canvases (the decile panel has
    // three, the composition panel two). Keep `canvas` as the first one for
    // older callers, and carry every usable canvas for the image export.
    const canvases = Array.from(section.querySelectorAll('.chart-canvas-box canvas'))
        .filter(candidate => candidate.width > 1 && candidate.height > 1);
    const canvas = canvases[0] || null;

    const stats = [];
    section.querySelectorAll('.stat-tile').forEach(tile => {
        const label = tile.querySelector('.label');
        const value = tile.querySelector('.value');
        stats.push({
            label: label ? label.textContent.trim() : '',
            value: value ? value.textContent.trim() : ''
        });
    });

    const notes = [];
    section.querySelectorAll('.axis-crop-badge, .miss-empty').forEach(el => {
        if (!isElementVisible(el)) return;
        const text = el.textContent.replace(/\s+/g, ' ').trim();
        if (!text) return;
        notes.push({
            text,
            warning: el.classList.contains('axis-crop-badge')
        });
    });

    const legends = [];
    const seenLegends = new Set();
    section.querySelectorAll('.judgement-legend, .combo-legend, .miss-legend').forEach(el => {
        if (seenLegends.has(el)) return;
        seenLegends.add(el);
        const items = [];
        el.querySelectorAll('.legend-item, .judgement-legend-item').forEach(item => {
            const swatch = item.querySelector('.swatch');
            const name = item.querySelector('.legend-name');
            let text;
            if (name) {
                const percent = item.querySelector('.legend-pct');
                const count = item.querySelector('.legend-count');
                text = name.textContent.trim()
                    + (percent ? ' ' + percent.textContent.trim() : '')
                    + (count ? ' ' + count.textContent.trim() : '');
            } else {
                text = item.textContent.replace(/\s+/g, ' ').trim();
            }
            if (!text) return;
            const color = swatch ? getComputedStyle(swatch).backgroundColor : '';
            items.push({
                text,
                color: color && color !== 'rgba(0, 0, 0, 0)' ? color : ''
            });
        });
        if (!items.length) return;
        const legendTitle = el.querySelector('.legend-title');
        legends.push({
            title: legendTitle ? legendTitle.textContent.trim() : '',
            items
        });
    });

    const pieSegments = [];
    if (entry.key === 'pie') {
        section.querySelectorAll('.judgement-segment').forEach(segment => {
            const grow = parseFloat(segment.style.flexGrow);
            if (!Number.isFinite(grow) || grow <= 0) return;
            pieSegments.push({
                grow,
                color: segment.style.background || getComputedStyle(segment).backgroundColor
            });
        });
    }

    const usableCanvas = canvas && canvas.width > 1 && canvas.height > 1 ? canvas : null;
    return { title, canvas: usableCanvas, canvases, stats, notes, legends, pieSegments };
}

function isElementVisible(el) {
    if (!el || el.hidden) return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    return el.getClientRects().length > 0;
}

// ---- Canvas document ------------------------------------------------------

function exportCssVar(name, fallback) {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return value || fallback;
}

function getExportPalette() {
    return {
        panel: exportCssVar('--panel-color', '#1e1e1e'),
        card: exportCssVar('--card-color', '#252525'),
        surface: exportCssVar('--chart-surface', '#0a0a0a'),
        text: exportCssVar('--text-color', '#ffffff'),
        strong: exportCssVar('--text-strong', '#dddddd'),
        muted: exportCssVar('--text-muted', '#aaaaaa'),
        faint: exportCssVar('--text-faint', '#777777'),
        border: exportCssVar('--card-border', '#555555'),
        hairline: exportCssVar('--hairline', '#333333'),
        accent: exportCssVar('--accent-color', '#4caf50'),
        control: exportCssVar('--control-bg', '#2b2b2b'),
        warning: exportCssVar('--warning-color', '#ffb74d'),
        xacc: exportCssVar('--xacc-color', '#60ff4e'),
        xaccBg: exportCssVar('--xacc-bg', 'rgba(96, 255, 78, 0.1)'),
        xaccBorder: exportCssVar('--xacc-border', 'rgba(96, 255, 78, 0.2)')
    };
}

function exportRoundRect(ctx, x, y, width, height, radius) {
    const r = Math.max(0, Math.min(radius, width / 2, height / 2));
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + width - r, y);
    ctx.arcTo(x + width, y, x + width, y + r, r);
    ctx.lineTo(x + width, y + height - r);
    ctx.arcTo(x + width, y + height, x + width - r, y + height, r);
    ctx.lineTo(x + r, y + height);
    ctx.arcTo(x, y + height, x, y + height - r, r);
    ctx.lineTo(x, y + r);
    ctx.arcTo(x, y, x + r, y, r);
    ctx.closePath();
}

function drawExportText(ctx, text, x, y, font, color, align) {
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textAlign = align || 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(String(text), x, y);
    ctx.textAlign = 'left';
}

function wrapCanvasText(ctx, text, maxWidth) {
    const lines = [];
    String(text).split('\n').forEach(paragraph => {
        if (!paragraph) {
            lines.push('');
            return;
        }
        let line = '';
        for (const char of paragraph) {
            const candidate = line + char;
            if (line && ctx.measureText(candidate).width > maxWidth) {
                const breakAt = line.lastIndexOf(' ');
                if (breakAt > 0 && char !== ' ') {
                    lines.push(line.slice(0, breakAt));
                    line = line.slice(breakAt + 1) + char;
                } else {
                    lines.push(line);
                    line = char === ' ' ? '' : char;
                }
            } else {
                line = candidate;
            }
        }
        lines.push(line);
    });
    return lines.length ? lines : [''];
}

function exportCanvasScale(width, height) {
    let scale = 2;
    while (scale > 1) {
        const w = width * scale;
        const h = height * scale;
        if (w <= EXPORT_MAX_CANVAS_DIM && h <= EXPORT_MAX_CANVAS_DIM && w * h <= EXPORT_MAX_CANVAS_AREA) break;
        scale = scale === 2 ? 1.5 : 1;
    }
    return scale;
}

function createExportDocument(width, padding) {
    const palette = getExportPalette();
    const measure = document.createElement('canvas').getContext('2d');
    const blocks = [];
    let cursor = padding;

    const doc = {
        width,
        padding,
        palette,
        contentX: padding,
        contentW: width - padding * 2,
        add(height, draw) {
            if (height <= 0) return;
            blocks.push({ y: cursor, height, draw });
            cursor += height;
        },
        space(height) {
            cursor += Math.max(0, height);
        },
        textWidth(text, font) {
            measure.font = font;
            return measure.measureText(String(text)).width;
        },
        wrap(text, font, maxWidth) {
            measure.font = font;
            return wrapCanvasText(measure, text, maxWidth);
        },
        render() {
            const totalHeight = Math.ceil(cursor + padding);
            const scale = exportCanvasScale(width, totalHeight);
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(width * scale));
            canvas.height = Math.max(1, Math.round(totalHeight * scale));
            const ctx = canvas.getContext('2d');
            ctx.scale(scale, scale);
            ctx.fillStyle = palette.panel;
            ctx.fillRect(0, 0, width, totalHeight);
            blocks.forEach(block => {
                ctx.save();
                block.draw(ctx, block.y);
                ctx.restore();
            });
            return canvas;
        }
    };
    return doc;
}

// ---- Document blocks ------------------------------------------------------

function addExportHeader(doc, options) {
    const palette = doc.palette;
    const x = doc.contentX;
    const width = doc.contentW;
    const titleLines = doc.wrap(options.title || '', EXPORT_FONTS.title, width - 16);
    const subtitleLines = [];
    (options.lines || []).filter(Boolean).forEach(line => {
        doc.wrap(line, EXPORT_FONTS.subtitle, width - 16).forEach(part => subtitleLines.push(part));
    });
    const height = 30 + titleLines.length * 44 + 8 + subtitleLines.length * 19 + 22;

    doc.add(height, (ctx, y) => {
        ctx.fillStyle = palette.accent;
        exportRoundRect(ctx, x, y + 3, 4, 18, 2);
        ctx.fill();
        drawExportText(ctx, 'ADOFAI OFFSET ANALYZER', x + 14, y + 6, EXPORT_FONTS.kicker, palette.accent);

        let cursor = y + 30;
        titleLines.forEach(line => {
            drawExportText(ctx, line, x, cursor, EXPORT_FONTS.title, palette.text);
            cursor += 44;
        });
        cursor += 8;
        subtitleLines.forEach(line => {
            drawExportText(ctx, line, x, cursor, EXPORT_FONTS.subtitle, palette.muted);
            cursor += 19;
        });

        ctx.fillStyle = palette.hairline;
        ctx.fillRect(x, y + height - 1, width, 1);
    });
    doc.space(22);
}

function addExportSectionTitle(doc, title) {
    doc.add(28, (ctx, y) => {
        drawExportText(ctx, title, doc.contentX, y, EXPORT_FONTS.section, doc.palette.strong);
    });
}

function addExportFooter(doc) {
    doc.space(26);
    const text = t('exportFooter').replace('{date}', exportDateText());
    doc.add(30, (ctx, y) => {
        ctx.fillStyle = doc.palette.hairline;
        ctx.fillRect(doc.contentX, y, doc.contentW, 1);
        drawExportText(ctx, text, doc.contentX, y + 11, EXPORT_FONTS.footer, doc.palette.faint);
    });
}

function addExportSummaryStats(doc) {
    const cards = readSummaryCards();
    if (!cards.length) return;
    const gap = 14;
    const cardWidth = (doc.contentW - gap * (cards.length - 1)) / cards.length;
    const cardHeight = 106;

    doc.add(cardHeight, (ctx, y) => {
        cards.forEach((card, index) => {
            const x = doc.contentX + index * (cardWidth + gap);
            ctx.fillStyle = doc.palette.card;
            exportRoundRect(ctx, x, y, cardWidth, cardHeight, 10);
            ctx.fill();
            ctx.strokeStyle = doc.palette.hairline;
            ctx.lineWidth = 1;
            ctx.stroke();

            ctx.save();
            exportRoundRect(ctx, x, y, cardWidth, cardHeight, 10);
            ctx.clip();
            ctx.fillStyle = card.accent || doc.palette.accent;
            ctx.fillRect(x, y, 4, cardHeight);
            ctx.restore();

            let textY = y + 16;
            doc.wrap(card.label, EXPORT_FONTS.label, cardWidth - 36).slice(0, 2).forEach(line => {
                drawExportText(ctx, line, x + 18, textY, EXPORT_FONTS.label, doc.palette.muted);
                textY += 14;
            });

            if (card.rows.length) {
                let rowY = y + 52;
                card.rows.forEach(row => {
                    drawExportText(ctx, row.name, x + 18, rowY + 3, EXPORT_FONTS.small, doc.palette.muted);
                    drawExportText(ctx, row.value || '-', x + cardWidth - 18, rowY, EXPORT_FONTS.value, doc.palette.strong, 'right');
                    rowY += 25;
                });
            } else {
                drawExportText(ctx, card.value || '-', x + 18, y + 46, EXPORT_FONTS.bigValue, doc.palette.text);
            }
        });
    });
    doc.space(18);
}

function addExportMarginCounts(doc) {
    const counts = readMarginCounts();
    if (!counts) return;
    const height = 76;

    doc.add(height, (ctx, y) => {
        ctx.fillStyle = doc.palette.card;
        exportRoundRect(ctx, doc.contentX, y, doc.contentW, height, 10);
        ctx.fill();
        ctx.strokeStyle = doc.palette.hairline;
        ctx.lineWidth = 1;
        ctx.stroke();

        const chipWidth = counts.xacc
            ? doc.textWidth(counts.xacc, EXPORT_FONTS.xacc) + 28
            : 0;
        const itemsWidth = doc.contentW - 32 - chipWidth - (chipWidth ? 18 : 0);
        const itemWidth = itemsWidth / Math.max(1, counts.items.length);
        counts.items.forEach((item, index) => {
            const centerX = doc.contentX + 16 + index * itemWidth + itemWidth / 2;
            drawExportText(ctx, item.label, centerX, y + 17, EXPORT_FONTS.label, doc.palette.muted, 'center');
            drawExportText(ctx, item.value, centerX, y + 37, EXPORT_FONTS.valueLarge, item.color || doc.palette.text, 'center');
        });

        if (counts.xacc) {
            const chipHeight = 30;
            const chipX = doc.contentX + doc.contentW - 16 - chipWidth;
            const chipY = y + (height - chipHeight) / 2;
            ctx.fillStyle = doc.palette.xaccBg;
            exportRoundRect(ctx, chipX, chipY, chipWidth, chipHeight, 6);
            ctx.fill();
            ctx.strokeStyle = doc.palette.xaccBorder;
            ctx.lineWidth = 1;
            ctx.stroke();
            drawExportText(ctx, counts.xacc, chipX + chipWidth / 2, chipY + 8, EXPORT_FONTS.xacc, doc.palette.xacc, 'center');
        }
    });
    doc.space(18);
}

function readSummaryCards() {
    const grid = document.getElementById('statsGrid');
    if (!grid || grid.hidden) return [];
    return Array.from(grid.querySelectorAll('.stats-card'))
        .filter(card => isElementVisible(card))
        .map(card => {
        const labelEl = card.querySelector('h3');
        const valueEl = card.querySelector('.value');
        const rows = Array.from(card.querySelectorAll('.ratio-row')).map(row => ({
            name: (row.querySelector('.ratio-name') || {}).textContent || '',
            value: (row.querySelector('.value') || {}).textContent || ''
        }));
        const accent = getComputedStyle(card).borderLeftColor;
        return {
            label: labelEl ? labelEl.textContent.trim().toUpperCase() : '',
            value: valueEl ? valueEl.textContent.trim() : '',
            rows,
            accent: accent && accent !== 'rgba(0, 0, 0, 0)' ? accent : ''
        };
    });
}

function readMarginCounts() {
    const box = document.getElementById('marginCountsBox');
    if (!box || box.hidden) return null;
    const items = [];
    box.querySelectorAll('.pure-number').forEach(el => {
        const labelEl = el.querySelector('.pure-number-label');
        const valueEl = el.querySelector('.pure-number-value');
        if (!labelEl || !valueEl) return;
        items.push({
            label: labelEl.textContent.trim().toUpperCase(),
            value: valueEl.textContent.trim(),
            color: el.style.color || getComputedStyle(el).color
        });
    });
    if (!items.length) return null;
    const xaccEl = document.getElementById('xaccValue');
    return {
        items,
        xacc: xaccEl ? xaccEl.textContent.trim() : ''
    };
}

// ---- Overview card --------------------------------------------------------
// The summary panel exported on its own, laid out as a finished card instead of
// a crop of the page: four tinted stat tiles, a judgement strip and an XACC
// ring. Composed at 2x with the same palette as the page.

const SUMMARY_PAGE_WIDTH = 1416;
const SUMMARY_PAGE_PADDING = 56;

const SUMMARY_FONTS = {
    kicker: '700 10px ' + EXPORT_FONT_STACK,
    title: '700 34px ' + EXPORT_FONT_STACK,
    meta: '400 13px ' + EXPORT_FONT_STACK,
    cardLabel: '700 10px ' + EXPORT_FONT_STACK,
    cardValue: '700 52px ' + EXPORT_FONT_STACK,
    cardRowName: '500 11px ' + EXPORT_FONT_STACK,
    cardRowValue: '700 21px ' + EXPORT_FONT_STACK,
    panelLabel: '700 10px ' + EXPORT_FONT_STACK,
    judgeLabel: '600 9px ' + EXPORT_FONT_STACK,
    judgeValue: '700 17px ' + EXPORT_FONT_STACK,
    ringValue: '700 21px ' + EXPORT_FONT_STACK,
    ringLabel: '700 9px ' + EXPORT_FONT_STACK,
    footer: '400 11px ' + EXPORT_FONT_STACK
};

function buildSummaryCanvas() {
    const cards = readSummaryCards();
    if (!cards.length) return null;

    const counts = readMarginCounts();
    const palette = getExportPalette();
    const isLight = typeof currentTheme !== 'undefined' && currentTheme === 'light';
    const width = SUMMARY_PAGE_WIDTH;
    const pad = SUMMARY_PAGE_PADDING;
    const contentW = width - pad * 2;
    const measure = document.createElement('canvas').getContext('2d');

    const cardAccents = cards.map(card => {
        const accent = card.accent || palette.accent;
        return isLight ? exportMixColor(accent, palette.text, 0.35) : accent;
    });
    const glowAccent = cardAccents.length > 2 ? cardAccents[2] : palette.accent;

    measure.font = SUMMARY_FONTS.title;
    const titleLines = wrapCanvasText(measure, exportSongTitle(), contentW - 200).slice(0, 2);
    const metaLines = [];
    [exportMetaLine(), exportContextLine()].filter(Boolean).forEach(line => {
        measure.font = SUMMARY_FONTS.meta;
        wrapCanvasText(measure, line, contentW - 200).forEach(part => metaLines.push(part));
    });

    const titleTop = pad + 27;
    const titleLineH = 43;
    const metaTop = titleTop + titleLines.length * titleLineH + 9;
    const metaLineH = 20;
    const ringCx = width - pad - 50;
    const ringCy = pad + 60;
    const ringR = 46;
    const headerBottom = Math.max(metaTop + metaLines.length * metaLineH, ringCy + ringR + 10) + 30;

    const cardH = 176;
    const cardGap = 16;
    const cardW = (contentW - cardGap * (cards.length - 1)) / cards.length;
    const cardsY = headerBottom;
    const hasJudgements = !!(counts && counts.items.length);
    const panelGap = hasJudgements ? 20 : 0;
    const panelH = hasJudgements ? 116 : 0;
    const panelY = cardsY + cardH + panelGap;
    const footerTop = panelY + panelH + 30;
    const height = footerTop + 44;

    const scale = exportCanvasScale(width, height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    ctx.textBaseline = 'top';

    ctx.fillStyle = palette.panel;
    ctx.fillRect(0, 0, width, height);

    const topGlow = ctx.createRadialGradient(width * 0.12, -80, 40, width * 0.12, -80, 760);
    topGlow.addColorStop(0, exportColorAlpha(palette.accent, isLight ? 0.09 : 0.16));
    topGlow.addColorStop(0.55, exportColorAlpha(palette.accent, isLight ? 0.03 : 0.05));
    topGlow.addColorStop(1, exportColorAlpha(palette.accent, 0));
    ctx.fillStyle = topGlow;
    ctx.fillRect(0, 0, width, height);

    const bottomGlow = ctx.createRadialGradient(width * 0.94, height, 20, width * 0.94, height, 700);
    bottomGlow.addColorStop(0, exportColorAlpha(glowAccent, isLight ? 0.07 : 0.12));
    bottomGlow.addColorStop(0.55, exportColorAlpha(glowAccent, 0));
    ctx.fillStyle = bottomGlow;
    ctx.fillRect(0, 0, width, height);

    const topLine = ctx.createLinearGradient(0, 0, width, 0);
    topLine.addColorStop(0, exportColorAlpha(palette.accent, 0.9));
    topLine.addColorStop(0.45, exportColorAlpha(glowAccent, 0.55));
    topLine.addColorStop(1, exportColorAlpha(glowAccent, 0));
    ctx.fillStyle = topLine;
    ctx.fillRect(0, 0, width, 3);

    ctx.fillStyle = palette.accent;
    ctx.beginPath();
    ctx.arc(pad + 4, pad + 7, 4, 0, Math.PI * 2);
    ctx.fill();
    drawExportTrackedText(ctx, String(t('exportSummaryKicker') || '').toUpperCase(),
        pad + 16, pad + 2, SUMMARY_FONTS.kicker, palette.accent, 2);

    let titleY = titleTop;
    titleLines.forEach(line => {
        drawExportText(ctx, line, pad, titleY, SUMMARY_FONTS.title, palette.text);
        titleY += titleLineH;
    });
    metaLines.forEach((line, index) => {
        drawExportText(ctx, line, pad, metaTop + index * metaLineH, SUMMARY_FONTS.meta, palette.muted);
    });

    const xaccPercent = counts ? parseExportPercent(counts.xacc) : null;
    const arcRatio = xaccPercent === null ? 0 : Math.max(0, Math.min(1, xaccPercent / 100));
    drawExportRing(ctx, ringCx, ringCy, ringR, 8, arcRatio,
        palette.xacc, exportColorAlpha(palette.xacc, 0.18));
    // "100.00%" is wider than the ring's inner circle at the base size, so the
    // value shrinks to fit instead of spilling over the track.
    const ringText = xaccPercent === null ? '—' : xaccPercent.toFixed(2) + '%';
    const ringMaxWidth = (ringR - 4) * 2 - 12;
    let ringSize = 21;
    ctx.font = '700 ' + ringSize + 'px ' + EXPORT_FONT_STACK;
    while (ringSize > 13 && ctx.measureText(ringText).width > ringMaxWidth) {
        ringSize -= 1;
        ctx.font = '700 ' + ringSize + 'px ' + EXPORT_FONT_STACK;
    }
    drawExportText(ctx, ringText, ringCx, ringCy - ringSize / 2 - 4,
        '700 ' + ringSize + 'px ' + EXPORT_FONT_STACK, palette.xacc, 'center');
    drawExportTrackedText(ctx, 'XACC', ringCx, ringCy + 14, SUMMARY_FONTS.ringLabel, palette.muted, 1.6, 'center');

    cards.forEach((card, index) => {
        drawSummaryCard(ctx, card, pad + index * (cardW + cardGap), cardsY, cardW, cardH,
            cardAccents[index], palette, isLight);
    });

    if (hasJudgements) {
        ctx.save();
        exportRoundRect(ctx, pad, panelY, contentW, panelH, 18);
        ctx.clip();
        ctx.fillStyle = palette.card;
        ctx.fillRect(pad, panelY, contentW, panelH);
        const panelTint = ctx.createLinearGradient(pad, panelY, pad + contentW, panelY);
        panelTint.addColorStop(0, exportColorAlpha(palette.accent, isLight ? 0.05 : 0.07));
        panelTint.addColorStop(0.55, exportColorAlpha(palette.accent, 0));
        ctx.fillStyle = panelTint;
        ctx.fillRect(pad, panelY, contentW, panelH);
        ctx.restore();

        exportRoundRect(ctx, pad + 0.5, panelY + 0.5, contentW - 1, panelH - 1, 18);
        ctx.strokeStyle = exportColorAlpha(palette.border, isLight ? 0.42 : 0.25);
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = palette.accent;
        ctx.beginPath();
        ctx.arc(pad + 24, panelY + 23, 3, 0, Math.PI * 2);
        ctx.fill();
        drawExportTrackedText(ctx, String(t('pieTitle') || '').toUpperCase(),
            pad + 34, panelY + 17, SUMMARY_FONTS.panelLabel, palette.muted, 1.4);

        const items = counts.items;
        const startX = pad + 22;
        const itemW = (contentW - 44) / items.length;
        items.forEach((item, index) => {
            const centerX = startX + index * itemW + itemW / 2;
            const color = isLight
                ? exportMixColor(item.color || palette.text, palette.text, 0.35)
                : (item.color || palette.text);
            ctx.fillStyle = exportColorAlpha(color, 0.9);
            exportRoundRect(ctx, centerX - 9, panelY + 48, 18, 3, 1.5);
            ctx.fill();
            drawExportText(ctx, item.label, centerX, panelY + 58, SUMMARY_FONTS.judgeLabel, palette.muted, 'center');
            drawExportText(ctx, item.value, centerX, panelY + 75, SUMMARY_FONTS.judgeValue, color, 'center');
        });
    }

    ctx.fillStyle = palette.hairline;
    ctx.fillRect(pad, footerTop, contentW, 1);
    drawExportText(ctx, t('exportFooter').replace('{date}', exportDateText()),
        pad, footerTop + 13, SUMMARY_FONTS.footer, palette.faint);
    drawExportTrackedText(ctx, 'ADOFAI OFFSET ANALYZER', width - pad, footerTop + 13,
        SUMMARY_FONTS.ringLabel, palette.faint, 1.4, 'right');

    return canvas;
}

function drawSummaryCard(ctx, card, x, y, width, height, accent, palette, isLight) {
    ctx.save();
    exportRoundRect(ctx, x, y, width, height, 18);
    ctx.clip();
    ctx.fillStyle = palette.card;
    ctx.fillRect(x, y, width, height);

    const tint = ctx.createLinearGradient(x, y, x + width, y + height);
    tint.addColorStop(0, exportColorAlpha(accent, isLight ? 0.1 : 0.15));
    tint.addColorStop(0.58, exportColorAlpha(accent, 0));
    ctx.fillStyle = tint;
    ctx.fillRect(x, y, width, height);

    const glow = ctx.createRadialGradient(x + width, y, 0, x + width, y, width * 0.95);
    glow.addColorStop(0, exportColorAlpha(accent, isLight ? 0.09 : 0.13));
    glow.addColorStop(1, exportColorAlpha(accent, 0));
    ctx.fillStyle = glow;
    ctx.fillRect(x, y, width, height);
    ctx.restore();

    exportRoundRect(ctx, x + 0.5, y + 0.5, width - 1, height - 1, 18);
    ctx.strokeStyle = exportColorAlpha(palette.border, isLight ? 0.42 : 0.25);
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(x + 24, y + 27, 4, 0, Math.PI * 2);
    ctx.fill();
    drawExportTrackedText(ctx, card.label, x + 36, y + 21, SUMMARY_FONTS.cardLabel, palette.muted, 1.4);

    if (card.rows.length) {
        const rowTop = y + 62;
        const rowH = 52;
        card.rows.forEach((row, index) => {
            const ry = rowTop + index * rowH;
            if (index > 0) {
                ctx.fillStyle = exportColorAlpha(palette.hairline, 0.9);
                ctx.fillRect(x + 22, ry - 8, width - 44, 1);
            }
            drawExportText(ctx, row.name, x + 22, ry + 5, SUMMARY_FONTS.cardRowName, palette.muted);
            drawExportText(ctx, row.value || '—', x + width - 22, ry,
                SUMMARY_FONTS.cardRowValue, palette.strong, 'right');
        });
    } else {
        drawExportText(ctx, card.value || '—', x + 22, y + 66, SUMMARY_FONTS.cardValue, palette.text);
    }

    ctx.fillStyle = exportColorAlpha(accent, 0.65);
    exportRoundRect(ctx, x + 22, y + height - 26, 28, 3, 1.5);
    ctx.fill();
}

function drawExportTrackedText(ctx, text, x, y, font, color, tracking, align) {
    const value = String(text || '');
    const step = Number(tracking) || 0;
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    let total = 0;
    for (const char of value) total += ctx.measureText(char).width + step;
    total = Math.max(0, total - step);
    let cursor = x;
    if (align === 'center') cursor -= total / 2;
    else if (align === 'right') cursor -= total;
    for (const char of value) {
        ctx.fillText(char, cursor, y);
        cursor += ctx.measureText(char).width + step;
    }
}

function drawExportRing(ctx, cx, cy, radius, thickness, ratio, color, track) {
    ctx.save();
    ctx.lineWidth = thickness;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.strokeStyle = track;
    ctx.stroke();
    if (ratio > 0) {
        ctx.beginPath();
        ctx.arc(cx, cy, radius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ratio);
        ctx.strokeStyle = color;
        ctx.stroke();
    }
    ctx.restore();
}

function parseExportPercent(text) {
    const match = String(text || '').match(/(-?\d+(?:\.\d+)?)\s*%/);
    if (!match) return null;
    const value = Number(match[1]);
    return Number.isFinite(value) ? value : null;
}

function exportParseColor(color) {
    const value = String(color || '').trim();
    let match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
    if (match) {
        let hex = match[1];
        if (hex.length === 3) hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
        return {
            r: parseInt(hex.slice(0, 2), 16),
            g: parseInt(hex.slice(2, 4), 16),
            b: parseInt(hex.slice(4, 6), 16)
        };
    }
    match = /^rgba?\(\s*([0-9.]+)[\s,]+([0-9.]+)[\s,]+([0-9.]+)/i.exec(value);
    if (match) {
        return { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]) };
    }
    return null;
}

function exportColorAlpha(color, alpha) {
    const rgb = exportParseColor(color);
    if (!rgb) return color;
    return 'rgba(' + Math.round(rgb.r) + ', ' + Math.round(rgb.g) + ', ' +
        Math.round(rgb.b) + ', ' + alpha + ')';
}

function exportMixColor(from, to, amount) {
    const a = exportParseColor(from);
    const b = exportParseColor(to);
    if (!a || !b) return from;
    const ratio = Math.max(0, Math.min(1, Number(amount) || 0));
    return 'rgb(' + Math.round(a.r + (b.r - a.r) * ratio) + ', ' +
        Math.round(a.g + (b.g - a.g) * ratio) + ', ' +
        Math.round(a.b + (b.b - a.b) * ratio) + ')';
}

function addExportChartBody(doc, parts) {
    if (parts.stats.length) {
        addExportStatTiles(doc, parts.stats);
        doc.space(14);
    }
    const canvases = parts.canvases && parts.canvases.length
        ? parts.canvases
        : (parts.canvas ? [parts.canvas] : []);
    if (canvases.length) {
        // A wide lead plot (the decile UR chart) stays full-width. Compact
        // companion plots share a row, so their labels are not enlarged to
        // billboard size by being stretched across the whole export page.
        const leadIsWide = canvases.length > 1
            && (canvases[0].width / canvases[0].height)
                > 1.4 * (canvases[1].width / canvases[1].height);
        const firstInGrid = leadIsWide ? 1 : 0;
        if (leadIsWide) {
            addExportChartSurface(doc, canvases[0], parts.legends);
            doc.space(12);
        }
        const remaining = canvases.slice(firstInGrid);
        if (remaining.length === 1) {
            addExportChartSurface(doc, remaining[0], leadIsWide ? [] : parts.legends);
            doc.space(12);
        } else if (remaining.length > 1) {
            addExportChartGrid(doc, remaining, leadIsWide ? [] : parts.legends);
            doc.space(12);
        }
    } else if (parts.pieSegments.length) {
        addExportPieSurface(doc, parts.pieSegments, parts.legends);
        doc.space(12);
    }
    if (parts.notes.length) addExportNotes(doc, parts.notes);
}

function addExportChartGrid(doc, canvases, legends) {
    const gap = 12;
    const padding = 14;
    const columns = Math.min(2, canvases.length);
    const cardW = (doc.contentW - gap * (columns - 1)) / columns;
    const imageW = cardW - padding * 2;
    const cards = canvases.map(canvas => {
        const imageH = Math.max(90, Math.round(imageW * canvas.height / canvas.width));
        return { canvas, imageH, height: padding * 2 + imageH };
    });
    const rows = [];
    for (let start = 0; start < cards.length; start += columns) {
        rows.push(cards.slice(start, start + columns));
    }
    const gridH = rows.reduce((sum, row) => sum + Math.max.apply(null, row.map(card => card.height)), 0)
        + gap * (rows.length - 1);
    const legend = layoutExportLegends(doc, legends || [], doc.contentW);
    const legendGap = legend.height ? 12 : 0;
    const totalH = gridH + legendGap + legend.height;

    doc.add(totalH, (ctx, y) => {
        let cursorY = y;
        rows.forEach(row => {
            const rowH = Math.max.apply(null, row.map(card => card.height));
            row.forEach((card, column) => {
                const x = doc.contentX + column * (cardW + gap);
                ctx.fillStyle = doc.palette.surface;
                exportRoundRect(ctx, x, cursorY, cardW, rowH, 10);
                ctx.fill();
                ctx.strokeStyle = doc.palette.hairline;
                ctx.lineWidth = 1;
                ctx.stroke();
                ctx.drawImage(card.canvas, x + padding, cursorY + padding, imageW, card.imageH);
            });
            cursorY += rowH + gap;
        });
        if (legend.height) legend.draw(ctx, doc.contentX, y + gridH + legendGap);
    });
}

function addExportStatTiles(doc, stats) {
    const gap = 10;
    const innerPadding = 12;
    const tileHeight = 52;
    const perRow = Math.min(
        stats.length,
        Math.max(1, Math.floor((doc.contentW - innerPadding * 2 + gap) / (130 + gap)))
    );
    const rows = Math.ceil(stats.length / perRow);
    const height = innerPadding * 2 + rows * tileHeight + (rows - 1) * 6;

    doc.add(height, (ctx, y) => {
        ctx.fillStyle = doc.palette.card;
        exportRoundRect(ctx, doc.contentX, y, doc.contentW, height, 10);
        ctx.fill();
        ctx.strokeStyle = doc.palette.hairline;
        ctx.lineWidth = 1;
        ctx.stroke();

        const usableWidth = doc.contentW - innerPadding * 2;
        const tileWidth = (usableWidth - (perRow - 1) * gap) / perRow;
        stats.forEach((stat, index) => {
            const row = Math.floor(index / perRow);
            const column = index % perRow;
            const x = doc.contentX + innerPadding + column * (tileWidth + gap);
            const y2 = y + innerPadding + row * (tileHeight + 6);
            drawExportText(ctx, stat.label.toUpperCase(), x + tileWidth / 2, y2 + 2, EXPORT_FONTS.label, doc.palette.muted, 'center');
            drawExportText(ctx, stat.value, x + tileWidth / 2, y2 + 20, EXPORT_FONTS.value, doc.palette.strong, 'center');
        });
    });
}

function addExportChartSurface(doc, canvas, legends) {
    const imageWidth = doc.contentW - 28;
    const imageHeight = Math.max(90, Math.round(imageWidth * canvas.height / canvas.width));
    const legend = layoutExportLegends(doc, legends, imageWidth);
    const legendGap = legend.height ? 12 : 0;
    const height = 14 + imageHeight + legendGap + legend.height + 14;

    doc.add(height, (ctx, y) => {
        ctx.fillStyle = doc.palette.surface;
        exportRoundRect(ctx, doc.contentX, y, doc.contentW, height, 10);
        ctx.fill();
        ctx.strokeStyle = doc.palette.hairline;
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.drawImage(canvas, doc.contentX + 14, y + 14, imageWidth, imageHeight);
        if (legend.height) legend.draw(ctx, doc.contentX + 14, y + 14 + imageHeight + 12);
    });
}

function addExportPieSurface(doc, segments, legends) {
    const barHeight = 40;
    const legend = layoutExportLegends(doc, legends, doc.contentW - 28);
    const height = 20 + barHeight + (legend.height ? 16 : 0) + legend.height + 20;

    doc.add(height, (ctx, y) => {
        ctx.fillStyle = doc.palette.surface;
        exportRoundRect(ctx, doc.contentX, y, doc.contentW, height, 10);
        ctx.fill();
        ctx.strokeStyle = doc.palette.hairline;
        ctx.lineWidth = 1;
        ctx.stroke();

        const barX = doc.contentX + 14;
        const barY = y + 20;
        const barWidth = doc.contentW - 28;
        const total = segments.reduce((sum, segment) => sum + segment.grow, 0) || 1;

        ctx.save();
        exportRoundRect(ctx, barX, barY, barWidth, barHeight, 6);
        ctx.clip();
        let cursor = barX;
        segments.forEach(segment => {
            const segmentWidth = barWidth * segment.grow / total;
            ctx.fillStyle = segment.color || doc.palette.control;
            ctx.fillRect(cursor, barY, segmentWidth, barHeight);
            cursor += segmentWidth;
        });
        ctx.restore();

        if (legend.height) {
            legend.draw(ctx, barX, barY + barHeight + 16);
        }
    });
}

function layoutExportLegends(doc, legends, maxWidth) {
    if (!legends || !legends.length) return { height: 0, draw() {} };

    const chips = [];
    legends.forEach(group => {
        if (group.title) chips.push({ kind: 'title', text: group.title, color: '' });
        group.items.forEach(item => chips.push({ kind: 'item', text: item.text, color: item.color }));
    });
    if (!chips.length) return { height: 0, draw() {} };

    const chipHeight = 24;
    const rowGap = 4;
    const itemGap = 18;
    const rows = [];
    let row = [];
    let rowWidth = 0;

    chips.forEach(chip => {
        const textWidth = doc.textWidth(chip.text, EXPORT_FONTS.chip);
        const chipWidth = (chip.kind === 'item' ? 18 : 0) + textWidth;
        if (row.length && rowWidth + itemGap + chipWidth > maxWidth) {
            rows.push(row);
            row = [];
            rowWidth = 0;
        }
        const chipX = row.length ? rowWidth + itemGap : rowWidth;
        row.push({ ...chip, x: chipX, width: chipWidth });
        rowWidth = chipX + chipWidth;
    });
    if (row.length) rows.push(row);

    const height = rows.length * chipHeight + (rows.length - 1) * rowGap;
    return {
        height,
        draw(ctx, x, y) {
            rows.forEach((rowItems, rowIndex) => {
                const rowY = y + rowIndex * (chipHeight + rowGap);
                rowItems.forEach(item => {
                    if (item.kind === 'title') {
                        drawExportText(ctx, item.text, x + item.x, rowY + 6, EXPORT_FONTS.chip, doc.palette.muted);
                        return;
                    }
                    ctx.fillStyle = item.color || doc.palette.muted;
                    exportRoundRect(ctx, x + item.x, rowY + 6, 12, 12, 3);
                    ctx.fill();
                    drawExportText(ctx, item.text, x + item.x + 18, rowY + 6, EXPORT_FONTS.chip, doc.palette.strong);
                });
            });
        }
    };
}

function addExportNotes(doc, notes) {
    notes.forEach(note => {
        const font = note.warning ? EXPORT_FONTS.noteStrong : EXPORT_FONTS.note;
        const lines = doc.wrap(note.text, font, doc.contentW - 24);
        const height = lines.length * 19 + 4;
        doc.add(height, (ctx, y) => {
            let cursor = y + 2;
            lines.forEach(line => {
                drawExportText(ctx, line, doc.contentX + 4, cursor, font, note.warning ? doc.palette.warning : doc.palette.muted);
                cursor += 19;
            });
        });
    });
}

// ---- Composition ----------------------------------------------------------

function hasExportVisual(parts) {
    return !!(parts && ((parts.canvases && parts.canvases.length) || parts.canvas
        || (parts.pieSegments && parts.pieSegments.length)));
}

function buildFullImageCanvas() {
    const entries = CHART_SECTIONS.filter(entry => entry.visible);
    if (!entries.length) return null;

    return withStagedSections(entries, records => {
        const doc = createExportDocument(EXPORT_PAGE_WIDTH, EXPORT_PAGE_PADDING);
        addExportHeader(doc, {
            title: exportSongTitle(),
            lines: [exportMetaLine(), exportContextLine()]
        });
        addExportSummaryStats(doc);
        addExportMarginCounts(doc);

        records.forEach(record => {
            if (!hasExportVisual(record.parts)) return;
            doc.space(30);
            addExportSectionTitle(doc, record.parts.title);
            doc.space(10);
            addExportChartBody(doc, record.parts);
        });

        addExportFooter(doc);
        return doc.render();
    });
}

function buildSingleChartCanvas(record) {
    const doc = createExportDocument(EXPORT_PAGE_WIDTH, EXPORT_PAGE_PADDING);
    addExportHeader(doc, {
        title: record.parts.title,
        lines: [[exportSongTitle(), currentLogFileName, exportDateText()].filter(Boolean).join('  ·  ')]
    });
    addExportChartBody(doc, record.parts);
    addExportFooter(doc);
    return doc.render();
}

function captureSingleChart(entry) {
    return withStagedSections([entry], records => {
        const record = records[0];
        if (!record || !hasExportVisual(record.parts)) return null;
        return buildSingleChartCanvas(record);
    });
}

function exportSongTitle() {
    if (currentMetaData && currentMetaData.songName) return currentMetaData.songName;
    return t('exportUntitled');
}

function exportMetaLine() {
    const pieces = [];
    if (currentLogFileName) pieces.push(currentLogFileName);
    if (currentMetaData && currentMetaData.playerCount > 1) {
        pieces.push(t('playerLabel') + ' ' + (activePlayer + 1) + '/' + currentMetaData.playerCount);
    }
    pieces.push(t('valueMode') + ': ' + (displayUnit === 'deg' ? 'Angle (°)' : 'Timing (ms)'));
    return pieces.join('  ·  ');
}

function exportContextLine() {
    if (!currentMetaData) return '';
    const pieces = [];
    if (currentMetaData.bpm !== null && currentMetaData.bpm !== undefined) {
        pieces.push('BPM ' + currentMetaData.bpm);
    }
    try {
        if (typeof getLogDifficulty === 'function' && typeof getDifficultyLabel === 'function') {
            pieces.push(t('difficulty') + ': ' + getDifficultyLabel(getLogDifficulty()));
        }
    } catch (err) {
        // Difficulty is decoration; never let it break an export.
    }
    pieces.push(t('recordCount') + ': ' + globalOffsets.length.toLocaleString());
    if (typeof getActiveRange === 'function') {
        const activeRange = getActiveRange();
        if (activeRange) {
            const records = getActiveRecords();
            if (records.length > 0) {
                const lastIndex = records.length - 1;
                const from = getRecordHitNumber(records[0], 0);
                const to = getRecordHitNumber(records[lastIndex], lastIndex);
                pieces.push(t('exportRangeContext')
                    .replace('{from}', String(from))
                    .replace('{to}', String(to))
                    .replace('{count}', String(records.length)));
            }
        }
    }
    return pieces.join('  ·  ');
}

function exportDateText() {
    const locale = currentLang === 'zh' ? 'zh-CN' : (currentLang === 'kr' ? 'ko-KR' : 'en-US');
    try {
        return new Date().toLocaleString(locale);
    } catch (err) {
        return new Date().toLocaleString();
    }
}

// ---- Running --------------------------------------------------------------

async function runFullImageExport() {
    if (exportRunning) {
        showExportToast(t('exportBusy'), true);
        return;
    }
    if (globalOffsets.length === 0 || !CHART_SECTIONS.some(entry => entry.visible)) {
        showExportToast(t('exportNoCharts'), true);
        return;
    }

    exportRunning = true;
    showExportToast(t('exportPreparing'), false, 0);
    try {
        await exportNextFrame();
        const canvas = buildFullImageCanvas();
        if (!canvas) {
            showExportToast(t('exportNoCharts'), true);
            return;
        }
        await saveExportCanvas(canvas, exportFileNameBase() + '.png');
        showExportToast(t('exportImageDone'));
    } catch (err) {
        console.error('[export] full image failed', err);
        showExportToast(t('exportFailed'), true);
    } finally {
        exportRunning = false;
    }
}

async function runChartExport() {
    if (exportRunning) {
        setExportStatus(t('exportBusy'), true);
        return;
    }
    const summaryCheck = document.getElementById('exportSummaryCheck');
    const includeSummary = !!(summaryCheck && summaryCheck.checked);
    const inputs = Array.from(document.querySelectorAll('#exportList input[data-export-key]:checked'));
    if (!inputs.length && !includeSummary) {
        setExportStatus(t('exportSelectHint'), true);
        return;
    }

    const entries = inputs
        .map(input => getChartSection(input.dataset.exportKey))
        .filter(Boolean);
    const baseName = exportFileNameBase();
    const total = entries.length + (includeSummary ? 1 : 0);

    setExportBusy(true);
    setExportStatus('');
    setExportProgress(0, total);

    let done = 0;
    let skipped = 0;
    let failed = 0;
    let step = 0;

    try {
        if (includeSummary) {
            setExportStatus(t('exportGenerating') + ' 1/' + total + ' · ' + t('exportSummary'));
            setExportProgress(0, total);
            await exportNextFrame();

            let summaryCanvas = null;
            try {
                summaryCanvas = buildSummaryCanvas();
            } catch (err) {
                console.error('[export] overview card failed', err);
            }
            if (!summaryCanvas) {
                skipped++;
            } else {
                try {
                    await saveExportCanvas(summaryCanvas, baseName + '_00_overview.png');
                    done++;
                } catch (err) {
                    console.error('[export] save failed', err);
                    failed++;
                }
            }
            step = 1;
            await exportDelay(280);
        }

        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            const section = document.getElementById(entry.sectionId);
            const heading = section ? section.querySelector('h3') : null;
            const title = heading ? heading.textContent.trim() : t(entry.titleKey);

            setExportStatus(t('exportGenerating') + ' ' + (step + i + 1) + '/' + total + ' · ' + title);
            setExportProgress(step + i, total);
            await exportNextFrame();

            let canvas = null;
            try {
                canvas = captureSingleChart(entry);
            } catch (err) {
                console.error('[export] chart failed', entry.key, err);
            }
            if (!canvas) {
                skipped++;
                continue;
            }

            const index = CHART_SECTIONS.indexOf(entry);
            const name = baseName
                + '_' + String(index + 1).padStart(2, '0')
                + '_' + sanitizeFilenamePart(title, entry.key)
                + '.png';
            try {
                await saveExportCanvas(canvas, name);
                done++;
            } catch (err) {
                console.error('[export] save failed', err);
                failed++;
            }
            await exportDelay(280);
        }

        setExportProgress(total, total);
        if (skipped > 0 || failed > 0) {
            setExportStatus(
                t('exportDonePartial')
                    .replace('{count}', String(done))
                    .replace('{skipped}', String(skipped))
                    .replace('{failed}', String(failed))
            );
        } else {
            setExportStatus(t('exportDone').replace('{count}', String(done)));
        }
    } finally {
        setExportBusy(false);
    }
}

// ---- Files ----------------------------------------------------------------

function exportFileNameBase() {
    const date = new Date();
    const stamp = date.getFullYear()
        + String(date.getMonth() + 1).padStart(2, '0')
        + String(date.getDate()).padStart(2, '0');
    let song = currentMetaData && currentMetaData.songName
        ? currentMetaData.songName
        : String(currentLogFileName || '').replace(/\.(json|tlog|gz|crpl2)$/i, '');
    if (currentMetaData && currentMetaData.playerCount > 1) {
        song += '_P' + (activePlayer + 1);
    }
    return sanitizeFilenamePart(song, 'adofai') + '_' + stamp;
}

function sanitizeFilenamePart(value, fallback) {
    const cleaned = String(value || '')
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
        .replace(/\s+/g, ' ')
        .replace(/^[.\s]+|[.\s]+$/g, '')
        .slice(0, 80)
        .trim();
    return cleaned || fallback || 'chart';
}

function saveExportCanvas(canvas, filename) {
    return new Promise((resolve, reject) => {
        canvas.toBlob(blob => {
            if (!blob) {
                reject(new Error('Canvas could not be encoded as PNG'));
                return;
            }
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = filename;
            link.rel = 'noopener';
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 4000);
            resolve();
        }, 'image/png');
    });
}

function exportNextFrame() {
    return new Promise(resolve => {
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
        else setTimeout(resolve, 16);
    });
}

function exportDelay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// ---- AI report -------------------------------------------------------------
//
// The third export is text, not a picture: a Markdown report a model can read,
// the same numbers as JSON for a script, and optionally one CSV row per hit.
// Everything is computed from the records the charts draw, in ONE unit -- ms
// when the log carries a millisecond column, otherwise the angle/native value --
// so the numbers agree with each other even where the page plots something else.

const AI_REPORT_SCHEMA = 'adofai-offset-report/1';
const AI_SEGMENT_COUNT = 10;
const AI_CSV_MAX_ROWS = 50000;
const AI_LIST_LIMIT = 12;
const AI_HURST_BAND = 0.06;
const AI_FENCE = String.fromCharCode(96).repeat(3);

const AI_JUDGE_NAMES = [
    'Too Early', 'Very Early', 'Early Perfect', 'Perfect', 'XPerfect', 'Perfect+',
    'Late Perfect', 'Very Late', 'Too Late', 'Multipress', 'Miss', 'Overload',
    'Auto', 'OverPress', 'Midspin', 'Failed Floor'
];

function aiFinite(values) {
    const out = [];
    for (let i = 0; i < values.length; i++) {
        if (Number.isFinite(values[i])) out.push(values[i]);
    }
    return out;
}

function aiMean(values) {
    if (!values.length) return null;
    let sum = 0;
    for (let i = 0; i < values.length; i++) sum += values[i];
    return sum / values.length;
}

function aiSigma(values, mean) {
    if (!values.length) return null;
    const mu = mean === undefined ? aiMean(values) : mean;
    let sum = 0;
    for (let i = 0; i < values.length; i++) sum += (values[i] - mu) * (values[i] - mu);
    return Math.sqrt(sum / values.length);
}

// Linear interpolation between the order statistics around the position, which
// is the same definition a box plot uses.
function aiQuantile(sorted, q) {
    if (!sorted.length) return null;
    if (sorted.length === 1) return sorted[0];
    const position = (sorted.length - 1) * q;
    const lower = Math.floor(position);
    const upper = Math.ceil(position);
    if (lower === upper) return sorted[lower];
    return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function aiRound(value, digits) {
    if (!Number.isFinite(value)) return null;
    const factor = Math.pow(10, digits === undefined ? 2 : digits);
    const rounded = Math.round(value * factor) / factor;
    return Object.is(rounded, -0) ? 0 : rounded;
}

function aiCell(value, digits) {
    const rounded = aiRound(value, digits);
    return rounded === null ? 'null' : String(rounded);
}

function aiUnitSuffix(report) {
    return report.unit.value === 'ms' ? ' ms' : ' deg';
}

function aiRecordValue(item, useMs) {
    const ms = item[REC.MS];
    if (useMs && Number.isFinite(ms)) return ms;
    return item[REC.VALUE];
}

function aiReportRecords() {
    if (typeof getActiveRecords === 'function') return getActiveRecords();
    return globalOffsets;
}

function aiReportUnit(records) {
    const useMs = typeof forensicUsesMs === 'function'
        ? forensicUsesMs(records)
        : records.every(item => Number.isFinite(item[REC.MS]));
    return {
        useMs: useMs,
        key: useMs ? 'ms' : (displayUnit === 'deg' ? 'deg' : 'ms')
    };
}

function aiIsoTimestamp() {
    const date = new Date();
    const pad = value => String(Math.floor(Math.abs(value))).padStart(2, '0');
    const offset = -date.getTimezoneOffset();
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
        + 'T' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
        + (offset >= 0 ? '+' : '-') + pad(Math.abs(offset) / 60) + ':' + pad(Math.abs(offset) % 60);
}

function aiYamlString(value) {
    const text = String(value === null || value === undefined ? '' : value);
    return "'" + text.split("'").join("''") + "'";
}

function aiDifficultyLabel() {
    try {
        if (typeof getLogDifficulty === 'function' && typeof getDifficultyLabel === 'function') {
            return getDifficultyLabel(getLogDifficulty());
        }
    } catch (err) {
        // Decoration only.
    }
    return '';
}

function aiMarginScale(records) {
    let scale = 1;
    if (typeof recordMarginScale !== 'function') return scale;
    records.forEach(item => {
        const value = recordMarginScale(item);
        if (Number.isFinite(value) && value > scale) scale = value;
    });
    return aiRound(scale, 3);
}

function aiJudgeCounts(records) {
    const counts = new Array(16).fill(0);
    records.forEach(item => {
        const code = item[REC.JUDGE];
        if (Number.isInteger(code) && code >= 0 && code < 16) counts[code]++;
    });
    return counts;
}

// The exact bucket split the XACC card uses (see charts-judgement.js): the
// failure codes collapse into one 0-weight bucket, and Auto sits with Perfect.
function aiXaccBuckets(counts) {
    return [
        counts[10] + counts[11] + counts[13] + counts[15],
        counts[0],
        counts[1],
        counts[2],
        counts[3] + counts[4] + counts[5] + counts[12],
        counts[6],
        counts[7] + counts[8]
    ];
}

function aiDeltaStats(records, useMs) {
    const deltas = [];
    let previous = null;
    records.forEach(item => {
        if (!isTapRecord(item)) {
            previous = null;
            return;
        }
        const value = aiRecordValue(item, useMs);
        if (!Number.isFinite(value)) {
            previous = null;
            return;
        }
        if (previous !== null) deltas.push(value - previous);
        previous = value;
    });

    if (!deltas.length) return null;
    if (typeof computeDeltaStats === 'function') {
        const stats = computeDeltaStats(deltas);
        return {
            count: stats.count,
            mean: aiRound(stats.mean, 3),
            meanAbs: aiRound(stats.meanAbs, 3),
            medianAbs: aiRound(stats.medianAbs, 3),
            sd: aiRound(stats.stdDev, 3)
        };
    }
    const mean = aiMean(deltas);
    return {
        count: deltas.length,
        mean: aiRound(mean, 3),
        meanAbs: aiRound(aiMean(deltas.map(value => Math.abs(value))), 3),
        medianAbs: null,
        sd: aiRound(aiSigma(deltas, mean), 3)
    };
}

function aiDriftStats(values) {
    if (typeof computeDriftStats === 'function') {
        const drift = computeDriftStats(values);
        return {
            head: aiRound(drift.headMean, 3),
            tail: aiRound(drift.tailMean, 3),
            delta: aiRound(drift.drift, 3)
        };
    }
    return { head: null, tail: null, delta: null };
}

function aiBuildSegments(records, useMs) {
    const rows = [];
    if (!records.length) return rows;
    const span = records.length / AI_SEGMENT_COUNT;
    for (let index = 0; index < AI_SEGMENT_COUNT; index++) {
        const from = Math.floor(index * span);
        const to = index === AI_SEGMENT_COUNT - 1
            ? records.length
            : Math.min(records.length, Math.floor((index + 1) * span));
        if (to <= from) continue;
        const slice = records.slice(from, to);
        const values = aiFinite(slice.map(item => aiRecordValue(item, useMs)));
        const mean = aiMean(values);
        rows.push({
            index: index + 1,
            from: from + 1,
            to: to,
            hits: slice.length,
            mean: mean === null ? null : aiRound(mean, 2),
            sd: values.length > 1 ? aiRound(aiSigma(values, mean), 2) : null
        });
    }
    return rows;
}

function aiBuildStability(records) {
    if (typeof computeRollingUr !== 'function') return null;
    const windowSize = typeof getRollingWindowSize === 'function' ? getRollingWindowSize() : 100;
    const rolling = computeRollingUr(records, windowSize);
    const points = (rolling.points || []).filter(Boolean);
    if (!points.length) {
        return {
            window: rolling.window, samples: 0, mean_ur: null,
            max_ur: null, max_hit: null, min_ur: null, min_hit: null
        };
    }

    let sum = 0;
    let maxPoint = points[0];
    let minPoint = points[0];
    points.forEach(point => {
        sum += point.ur;
        if (point.ur > maxPoint.ur) maxPoint = point;
        if (point.ur < minPoint.ur) minPoint = point;
    });

    return {
        window: rolling.window,
        samples: points.length,
        mean_ur: aiRound(sum / points.length, 2),
        max_ur: aiRound(maxPoint.ur, 2),
        max_hit: maxPoint.hit,
        min_ur: aiRound(minPoint.ur, 2),
        min_hit: minPoint.hit
    };
}

function aiBuildTempo(records, useMs) {
    if (typeof buildBpmSegments !== 'function') return { total: 0, rows: [] };
    const segments = buildBpmSegments(records);
    const rows = segments.map(segment => {
        const slice = records.slice(segment.startIndex, segment.endIndex + 1);
        const values = aiFinite(slice.map(item => aiRecordValue(item, useMs)));
        const stats = typeof computeBpmSegmentStats === 'function'
            ? computeBpmSegmentStats(segment, records)
            : null;
        const mean = aiMean(values);
        return {
            bpm: aiRound(segment.bpm, 2),
            hits: slice.length,
            mean: mean === null ? null : aiRound(mean, 2),
            ur: stats && Number.isFinite(stats.ur) ? aiRound(stats.ur, 2) : null,
            perfect_rate: stats && Number.isFinite(stats.perfectRate) ? aiRound(stats.perfectRate * 100, 2) : null
        };
    });
    return { total: rows.length, rows: rows.slice(0, AI_LIST_LIMIT) };
}

function aiBuildFloors(records, useMs) {
    if (typeof buildFloorGroups !== 'function') return { total: 0, rows: [] };
    const groups = buildFloorGroups(records).reduce((rows, group) => {
        const values = aiFinite(group.records.map(item => aiRecordValue(item, useMs)));
        const mean = aiMean(values);
        if (mean === null) return rows;
        rows.push({
            floor: group.floorId,
            hits: group.records.length,
            mean: aiRound(mean, 2),
            sd: values.length > 1 ? aiRound(aiSigma(values, mean), 2) : null
        });
        return rows;
    }, []);

    const sorted = groups.slice().sort((a, b) => Math.abs(b.mean) - Math.abs(a.mean));
    return { total: sorted.length, rows: sorted.slice(0, 8) };
}

function buildAiReportData() {
    const records = aiReportRecords();
    const unit = aiReportUnit(records);
    const values = aiFinite(records.map(item => aiRecordValue(item, unit.useMs)));
    const total = records.length;
    const counts = aiJudgeCounts(records);

    const shape = typeof computeDistributionShape === 'function'
        ? computeDistributionShape(values)
        : null;
    const mean = shape && Number.isFinite(shape.mean) ? shape.mean : aiMean(values);
    const sigma = shape && Number.isFinite(shape.sigma) ? shape.sigma : aiSigma(values, mean);

    const sorted = values.slice().sort((a, b) => a - b);
    const p25 = aiQuantile(sorted, 0.25);
    const p75 = aiQuantile(sorted, 0.75);

    const xacc = typeof calcXACC === 'function' ? calcXACC(aiXaccBuckets(counts)) : null;
    const perfectCombo = typeof computePerfectRuns === 'function'
        ? computePerfectRuns(records).reduce((max, run) => Math.max(max, run.length), 0)
        : 0;
    const xperfectCombo = typeof computeLongestRun === 'function' && typeof isXPerfectComboHitCode === 'function'
        ? computeLongestRun(records, isXPerfectComboHitCode)
        : 0;

    const perfect = counts[3] + counts[5];
    const xperfect = counts[4];
    const auto = counts[12];
    const miss = counts[10] + counts[11] + counts[13] + counts[15];

    const metrics = typeof computeForensicMetrics === 'function'
        ? computeForensicMetrics(records)
        : null;
    const drift = aiDriftStats(values);
    const range = typeof getActiveRange === 'function' ? getActiveRange() : null;
    const marginScale = aiMarginScale(records);

    const report = {
        generatedAt: aiIsoTimestamp(),
        source: {
            file: currentLogFileName || '',
            song: exportSongTitle(),
            difficulty: aiDifficultyLabel(),
            bpm: currentMetaData && Number.isFinite(Number(currentMetaData.bpm))
                ? Number(currentMetaData.bpm) : null,
            players: currentMetaData && currentMetaData.playerCount ? currentMetaData.playerCount : 1,
            player: (activePlayer || 0) + 1
        },
        unit: {
            value: unit.key,
            available: unit.useMs,
            marginScale: marginScale,
            display: displayUnit === 'deg' ? 'deg' : 'ms'
        },
        selection: range
            ? { from: range.start + 1, to: range.end + 1, count: range.end - range.start + 1 }
            : null,
        summary: {
            hits: total,
            usable: values.length,
            mean: aiRound(mean, 3),
            sd: aiRound(sigma, 3),
            ur: unit.useMs && sigma !== null ? aiRound(sigma * 10, 2) : null,
            xacc: xacc === null ? null : aiRound(xacc * 100, 2),
            median: aiRound(aiQuantile(sorted, 0.5), 3),
            p25: aiRound(p25, 3),
            p75: aiRound(p75, 3),
            iqr: p25 === null || p75 === null ? null : aiRound(p75 - p25, 3),
            p5: aiRound(aiQuantile(sorted, 0.05), 3),
            p95: aiRound(aiQuantile(sorted, 0.95), 3),
            skewness: shape && Number.isFinite(shape.skewness) ? aiRound(shape.skewness, 3) : null,
            excessKurtosis: shape && Number.isFinite(shape.excessKurtosis) ? aiRound(shape.excessKurtosis, 3) : null,
            shapiroW: shape && shape.shapiro && Number.isFinite(shape.shapiro.w) ? aiRound(shape.shapiro.w, 4) : null,
            perfectCombo: perfectCombo,
            xperfectCombo: xperfectCombo,
            perfectRate: total ? aiRound((perfect + xperfect + auto) / total * 100, 2) : null,
            xperfectRate: total ? aiRound((xperfect + auto) / total * 100, 2) : null,
            autoRate: total ? aiRound(auto / total * 100, 2) : null,
            missRate: total ? aiRound(miss / total * 100, 2) : null,
            driftHead: drift.head,
            driftTail: drift.tail,
            drift: drift.delta
        },
        judgements: [],
        segments: aiBuildSegments(records, unit.useMs),
        delta: aiDeltaStats(records, unit.useMs),
        stability: aiBuildStability(records),
        longRange: null,
        compensation: null,
        tempo: aiBuildTempo(records, unit.useMs),
        floors: aiBuildFloors(records, unit.useMs),
        notes: []
    };

    for (let code = 0; code < 16; code++) {
        if (!counts[code]) continue;
        report.judgements.push({
            code: code,
            name: AI_JUDGE_NAMES[code],
            count: counts[code],
            share: total ? aiRound(counts[code] / total * 100, 2) : null
        });
    }

    if (metrics && metrics.hurst) {
        report.longRange = {
            hurst: {
                h: aiRound(metrics.hurst.h, 3),
                r2: aiRound(metrics.hurst.r2, 3),
                points: metrics.hurst.points
            },
            dfa: metrics.dfa
                ? { alpha: aiRound(metrics.dfa.alpha, 3), r2: aiRound(metrics.dfa.r2, 3) }
                : null,
            spectrum: metrics.spectrum
                ? {
                    dominant_period: aiRound(metrics.spectrum.dominantPeriod, 1),
                    peak_share: aiRound(metrics.spectrum.peakShare * 100, 2),
                    flatness: aiRound(metrics.spectrum.flatness, 3)
                }
                : null,
            acf: metrics.acfCycle
                ? {
                    period: metrics.acfCycle.period === null ? null : Math.round(metrics.acfCycle.period),
                    peak_r: aiRound(metrics.acfCycle.peakR, 3),
                    regularity: aiRound(metrics.acfCycle.regularity, 3)
                }
                : null
        };
    }

    if (metrics && (metrics.lag1 || metrics.returnAxes || metrics.fatigue)) {
        report.compensation = {
            lag1: metrics.lag1
                ? { rho: aiRound(metrics.lag1.rho, 3), pairs: metrics.lag1.pairs }
                : null,
            returnMap: metrics.returnAxes
                ? {
                    count: metrics.returnAxes.count,
                    ratio: aiRound(metrics.returnAxes.ratio, 3),
                    corr: aiRound(metrics.returnAxes.corr, 3),
                    opposite_share: aiRound(metrics.returnAxes.oppositeShare * 100, 2)
                }
                : null,
            fatigue: metrics.fatigue
                ? {
                    slope: aiRound(metrics.fatigue.slope, 4),
                    r2: aiRound(metrics.fatigue.r2, 3),
                    max_combo: metrics.fatigue.maxCombo,
                    bins: metrics.fatigue.bins
                }
                : null
        };
    }

    if (report.selection) report.notes.push('selection');
    if (values.length < 12) report.notes.push('small_sample');
    if (!unit.useMs) report.notes.push('no_ms');
    if (Number.isFinite(marginScale) && marginScale > 1.001) report.notes.push('scaled_margin');

    return report;
}

function aiHurstVerdict(hurst) {
    if (!hurst || !Number.isFinite(hurst.h)) return '';
    const delta = hurst.h - 0.5;
    if (delta > AI_HURST_BAND) return t('aiHurstPersistent');
    if (delta < -AI_HURST_BAND) return t('aiHurstAnti');
    if (Math.abs(delta) <= 0.03) return t('aiHurstRandom');
    return t('aiHurstUnclear');
}

function aiAcfVerdict(acf) {
    if (!acf) return '';
    if (Number.isFinite(acf.period) && Number.isFinite(acf.peak_r) && acf.peak_r > 0.3) {
        return t('aiVerdictCycle').replace('{hits}', String(acf.period));
    }
    return t('aiVerdictNoCycle');
}

function aiMarkdownTable(headers, rows) {
    const lines = [];
    lines.push('| ' + headers.join(' | ') + ' |');
    lines.push('|' + headers.map(() => ' --- ').join('|') + '|');
    rows.forEach(row => lines.push('| ' + row.join(' | ') + ' |'));
    return lines;
}

function buildAiReportMarkdown(report) {
    const out = [];
    const unit = aiUnitSuffix(report);
    const summary = report.summary;

    out.push('---');
    out.push('schema: ' + AI_REPORT_SCHEMA);
    out.push('generated_at: ' + aiYamlString(report.generatedAt));
    out.push('source_file: ' + aiYamlString(report.source.file));
    out.push('song: ' + aiYamlString(report.source.song));
    out.push('difficulty: ' + aiYamlString(report.source.difficulty));
    out.push('bpm: ' + (report.source.bpm === null ? 'null' : report.source.bpm));
    out.push('players: ' + report.source.players);
    out.push('player: ' + report.source.player);
    out.push('unit: ' + report.unit.value);
    out.push('unit_available: ' + report.unit.available);
    out.push('margin_scale: ' + report.unit.marginScale);
    out.push('hits: ' + summary.hits);
    out.push('selection: ' + (report.selection
        ? aiYamlString(report.selection.from + '-' + report.selection.to)
        : 'whole-run'));
    out.push('sampled: false');
    out.push('---');
    out.push('');
    out.push('# ' + report.source.song + ' · ' + t('aiReportHeading'));
    out.push('');
    out.push(t('aiReportIntro'));
    out.push('');
    out.push('## ' + t('aiReadGuide'));
    out.push('- ' + t('aiGuideUnit'));
    out.push('- ' + t('aiGuideUr'));
    out.push('- ' + t('aiGuideXacc'));
    out.push('- ' + t('aiGuideNull'));
    out.push('- judge codes: ' + AI_JUDGE_NAMES.map((name, code) => code + ' ' + name).join(' · '));
    out.push('');

    out.push('## ' + t('aiSectionSummary'));
    out.push('');
    const summaryRows = [
        ['hits', String(summary.hits)],
        ['usable', String(summary.usable)],
        ['mean', aiCell(summary.mean, 3) + unit],
        ['sd', aiCell(summary.sd, 3) + unit],
        ['UR', summary.ur === null ? 'null' : aiCell(summary.ur, 2)],
        ['XACC', summary.xacc === null ? 'null' : aiCell(summary.xacc, 2) + ' %'],
        ['median', aiCell(summary.median, 3) + unit],
        ['IQR', summary.iqr === null ? 'null' : aiCell(summary.iqr, 3) + unit],
        ['P5', aiCell(summary.p5, 3) + unit],
        ['P95', aiCell(summary.p95, 3) + unit],
        ['skewness', aiCell(summary.skewness, 3)],
        ['excess kurtosis', aiCell(summary.excessKurtosis, 3)],
        ['Shapiro-Wilk W', aiCell(summary.shapiroW, 4)],
        ['perfect combo', String(summary.perfectCombo)],
        ['xperfect combo', String(summary.xperfectCombo)],
        ['perfect rate', aiCell(summary.perfectRate, 2) + ' %'],
        ['xperfect rate', aiCell(summary.xperfectRate, 2) + ' %'],
        ['miss rate', aiCell(summary.missRate, 2) + ' %'],
        ['drift (tail - head)', aiCell(summary.drift, 3) + unit]
    ];
    aiMarkdownTable(['metric', 'value'], summaryRows).forEach(line => out.push(line));
    out.push('');

    if (report.segments.length) {
        out.push('## ' + t('aiSectionSegments'));
        out.push('');
        const rows = report.segments.map(segment => [
            String(segment.index),
            segment.from + '-' + segment.to,
            String(segment.hits),
            aiCell(segment.mean, 2),
            aiCell(segment.sd, 2)
        ]);
        aiMarkdownTable(['#', 'range', 'n', 'mean ' + unit.trim(), 'sd ' + unit.trim()], rows)
            .forEach(line => out.push(line));
        out.push('');
    }

    if (report.judgements.length) {
        out.push('## ' + t('aiSectionJudges'));
        out.push('');
        const rows = report.judgements.map(entry => [
            String(entry.code),
            entry.name,
            String(entry.count),
            aiCell(entry.share, 2) + ' %'
        ]);
        aiMarkdownTable(['code', 'judgment', 'count', 'share'], rows).forEach(line => out.push(line));
        out.push('');
    }

    if (report.stability) {
        out.push('## ' + t('aiSectionStability'));
        out.push('');
        out.push('- window: ' + report.stability.window + ' hits');
        out.push('- samples: ' + report.stability.samples);
        out.push('- mean rolling UR: ' + aiCell(report.stability.mean_ur, 2));
        out.push('- max rolling UR: ' + aiCell(report.stability.max_ur, 2));
        out.push('- min rolling UR: ' + aiCell(report.stability.min_ur, 2));
        out.push('');
    }

    if (report.longRange) {
        const hurst = report.longRange.hurst;
        const dfa = report.longRange.dfa;
        const spectrum = report.longRange.spectrum;
        const acf = report.longRange.acf;
        out.push('## ' + t('aiSectionLongRange'));
        out.push('');
        const rows = [
            ['Hurst H', aiCell(hurst.h, 3), 'r2 ' + aiCell(hurst.r2, 3) + ', n ' + hurst.points],
            ['DFA alpha', aiCell(dfa ? dfa.alpha : null, 3), dfa ? 'r2 ' + aiCell(dfa.r2, 3) : 'null'],
            ['spectrum peak', spectrum ? aiCell(spectrum.dominant_period, 1) + ' hits' : 'null',
                spectrum ? 'share ' + aiCell(spectrum.peak_share, 2) + ' %, flatness ' + aiCell(spectrum.flatness, 3) : 'null'],
            ['ACF cycle', acf && acf.period !== null ? acf.period + ' hits' : 'null',
                acf ? 'peak r ' + aiCell(acf.peak_r, 3) + ', regularity ' + aiCell(acf.regularity, 3) : 'null']
        ];
        aiMarkdownTable(['metric', 'value', 'detail'], rows).forEach(line => out.push(line));
        out.push('');
        const verdict = aiHurstVerdict(hurst);
        if (verdict) out.push('- ' + verdict);
        const acfVerdict = aiAcfVerdict(acf);
        if (acfVerdict) out.push('- ' + acfVerdict);
        out.push('');
    }

    if (report.compensation || report.delta) {
        out.push('## ' + t('aiSectionCompensation'));
        out.push('');
        if (report.delta) {
            out.push('- delta (hit to hit): mean ' + aiCell(report.delta.mean, 3) + unit
                + ', mean |delta| ' + aiCell(report.delta.meanAbs, 3) + unit
                + ', median |delta| ' + aiCell(report.delta.medianAbs, 3) + unit
                + ', pairs ' + report.delta.count);
        }
        if (report.compensation && report.compensation.lag1) {
            out.push('- lag-1 rho: ' + aiCell(report.compensation.lag1.rho, 3)
                + ' over ' + report.compensation.lag1.pairs + ' pairs');
        }
        if (report.compensation && report.compensation.returnMap) {
            const map = report.compensation.returnMap;
            out.push('- return map: ratio ' + aiCell(map.ratio, 3)
                + ', r ' + aiCell(map.corr, 3)
                + ', opposite share ' + aiCell(map.opposite_share, 2) + ' %'
                + ', pairs ' + map.count);
        }
        if (report.compensation && report.compensation.fatigue) {
            const fatigue = report.compensation.fatigue;
            out.push('- combo fatigue: slope ' + aiCell(fatigue.slope, 4)
                + ', r2 ' + aiCell(fatigue.r2, 3)
                + ', max combo ' + fatigue.max_combo
                + ', buckets ' + fatigue.bins);
        }
        out.push('');
    }

    if (report.tempo.rows.length) {
        out.push('## ' + t('aiSectionTempo'));
        out.push('');
        const rows = report.tempo.rows.map(row => [
            aiCell(row.bpm, 2),
            String(row.hits),
            aiCell(row.mean, 2),
            aiCell(row.ur, 2),
            aiCell(row.perfect_rate, 2)
        ]);
        aiMarkdownTable(['bpm', 'hits', 'mean ' + unit.trim(), 'UR', 'perfect %'], rows)
            .forEach(line => out.push(line));
        if (report.tempo.total > report.tempo.rows.length) {
            out.push('');
            out.push(t('bpmSegTruncated')
                .replace('{count}', String(report.tempo.total))
                .replace('{shown}', String(report.tempo.rows.length)));
        }
        out.push('');
    }

    if (report.floors.rows.length) {
        out.push('## ' + t('aiSectionFloors'));
        out.push('');
        const rows = report.floors.rows.map(row => [
            String(row.floor),
            String(row.hits),
            aiCell(row.mean, 2),
            aiCell(row.sd, 2)
        ]);
        aiMarkdownTable(['floor', 'hits', 'mean ' + unit.trim(), 'sd ' + unit.trim()], rows)
            .forEach(line => out.push(line));
        out.push('');
    }

    if (report.notes.length) {
        out.push('## ' + t('aiSectionNotes'));
        out.push('');
        report.notes.forEach(code => {
            if (code === 'selection' && report.selection) {
                out.push('- ' + t('aiNoteSelection')
                    .replace('{from}', String(report.selection.from))
                    .replace('{to}', String(report.selection.to)));
            } else if (code === 'small_sample') {
                out.push('- ' + t('aiNoteSmall'));
            } else if (code === 'no_ms') {
                out.push('- ' + t('aiNoteNoMs'));
            } else if (code === 'scaled_margin') {
                out.push('- ' + t('aiNoteScaled').replace('{scale}', String(report.unit.marginScale)));
            }
        });
        out.push('');
    }

    out.push('## Prompt template');
    out.push('');
    out.push(AI_FENCE + 'text');
    out.push('This is an ADOFAI hit-offset report in ' + report.unit.value + '.');
    out.push('Unit and definitions: see the reading guide; null means not computable.');
    out.push('Explain what the numbers say about timing consistency, systematic bias and');
    out.push('long-range structure, then name the three most useful next steps.');
    out.push(AI_FENCE);
    out.push('');
    out.push('<!-- ' + t('exportFooter').replace('{date}', report.generatedAt) + ' -->');
    out.push('');

    return out.join(String.fromCharCode(10));
}

function buildAiReportJson(report) {
    const payload = {
        schema: AI_REPORT_SCHEMA,
        generated_at: report.generatedAt,
        source: report.source,
        unit: {
            value: report.unit.value,
            available: report.unit.available,
            margin_scale: report.unit.marginScale,
            display: report.unit.display
        },
        selection: report.selection,
        hits: report.summary.hits,
        summary: report.summary,
        judgements: report.judgements,
        series: {
            step: report.segments.length ? Math.round(report.summary.hits / report.segments.length) : 0,
            count: report.segments.length,
            offset_mean: report.segments.map(segment => segment.mean),
            offset_sd: report.segments.map(segment => segment.sd),
            hits: report.segments.map(segment => segment.hits)
        },
        delta: report.delta,
        stability: report.stability,
        long_range: report.longRange,
        compensation: report.compensation,
        tempo: report.tempo,
        floors: report.floors,
        notes: report.notes
    };
    return JSON.stringify(payload, null, 2) + String.fromCharCode(10);
}

function aiCsvField(value) {
    const text = value === null || value === undefined ? '' : String(value);
    if (text.indexOf(',') < 0 && text.indexOf('"') < 0 && text.indexOf(String.fromCharCode(10)) < 0) {
        return text;
    }
    return '"' + text.split('"').join('""') + '"';
}

// One row per hit, evenly sampled when the play is longer than the row budget:
// a 100k-hit CSV is roughly 150k tokens, which is more than the report is worth.
function buildAiReportCsv(report, records) {
    const step = Math.max(1, Math.ceil(records.length / AI_CSV_MAX_ROWS));
    const lines = [];
    const offsetColumn = 'offset_' + report.unit.value;
    lines.push([
        'hit', 'index', 'judge', 'judge_name', offsetColumn, 'offset_raw',
        'time', 'angle', 'bpm', 'tbpm', 'cbpm', 'kps', 'speed', 'pitch', 'floor', 'margin_scale'
    ].join(','));

    let written = 0;
    for (let i = 0; i < records.length; i += step) {
        const item = records[i];
        const offset = aiRecordValue(item, report.unit.available);
        const row = [
            i + 1,
            Number.isFinite(item[REC.INDEX]) ? item[REC.INDEX] + 1 : i + 1,
            item[REC.JUDGE],
            aiCsvField(AI_JUDGE_NAMES[item[REC.JUDGE]] || ''),
            aiCell(offset, 3),
            aiCell(item[REC.RAW], 3),
            aiCell(item[REC.TIME], 3),
            aiCell(item[REC.ANGLE], 3),
            aiCell(recordEffectiveBpm(item), 3),
            aiCell(item[REC.TBPM], 3),
            aiCell(item[REC.CBPM], 3),
            aiCell(recordKps(item), 3),
            aiCell(item[REC.SPEED], 3),
            aiCell(item[REC.PITCH], 3),
            Number.isFinite(item[REC.FLOOR]) ? item[REC.FLOOR] : '',
            aiCell(typeof recordMarginScale === 'function' ? recordMarginScale(item) : 1, 3)
        ];
        lines.push(row.join(','));
        written++;
    }

    return {
        text: lines.join(String.fromCharCode(10)) + String.fromCharCode(10),
        rows: written,
        sampled: step > 1
    };
}

function saveExportText(text, filename, mime) {
    const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// ---- AI report UI ----------------------------------------------------------

function isAiModalOpen() {
    const modal = document.getElementById('exportAiModal');
    return !!modal && !modal.hidden;
}

function setAiStatus(message, isError) {
    const el = document.getElementById('exportAiStatus');
    if (!el) return;
    el.textContent = message || '';
    el.classList.toggle('is-error', !!isError);
}

function setAiBusy(busy) {
    exportRunning = !!busy;
    ['exportAiDownload', 'exportAiCancel', 'exportAiClose'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.disabled = !!busy;
    });
    ['exportAiMd', 'exportAiJson', 'exportAiCsv'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.disabled = !!busy;
    });
}

function openAiModal() {
    if (globalOffsets.length === 0) {
        showExportToast(t('exportNoCharts'), true);
        return;
    }
    exportLastFocus = document.activeElement;
    const backdrop = document.getElementById('exportBackdrop');
    const modal = document.getElementById('exportAiModal');
    if (backdrop) backdrop.hidden = false;
    if (modal) modal.hidden = false;
    document.body.classList.add('export-open');
    setAiStatus('');
    const closeBtn = document.getElementById('exportAiClose');
    if (closeBtn) closeBtn.focus();
}

function closeAiModal() {
    const modal = document.getElementById('exportAiModal');
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    const chartsModal = document.getElementById('exportModal');
    if (!chartsModal || chartsModal.hidden) {
        const backdrop = document.getElementById('exportBackdrop');
        if (backdrop) backdrop.hidden = true;
        document.body.classList.remove('export-open');
    }
    if (exportLastFocus && typeof exportLastFocus.focus === 'function') exportLastFocus.focus();
    exportLastFocus = null;
}

async function runAiExport() {
    if (exportRunning) return;

    const mdBox = document.getElementById('exportAiMd');
    const jsonBox = document.getElementById('exportAiJson');
    const csvBox = document.getElementById('exportAiCsv');
    const wantMd = !!(mdBox && mdBox.checked);
    const wantJson = !!(jsonBox && jsonBox.checked);
    const wantCsv = !!(csvBox && csvBox.checked);
    if (!wantMd && !wantJson && !wantCsv) {
        setAiStatus(t('aiSelectOne'), true);
        return;
    }

    setAiBusy(true);
    setAiStatus(t('aiPreparing'));
    try {
        await exportNextFrame();
        const records = aiReportRecords();
        const report = buildAiReportData();
        const baseName = exportFileNameBase();
        let files = 0;

        if (wantMd) {
            saveExportText(buildAiReportMarkdown(report), baseName + '_report.md', 'text/markdown;charset=utf-8');
            files++;
            await exportDelay(260);
        }
        if (wantJson) {
            saveExportText(buildAiReportJson(report), baseName + '_data.json', 'application/json;charset=utf-8');
            files++;
            await exportDelay(260);
        }
        let csvSampled = false;
        if (wantCsv) {
            const csv = buildAiReportCsv(report, records);
            saveExportText(csv.text, baseName + '_hits.csv', 'text/csv;charset=utf-8');
            files++;
            csvSampled = csv.sampled;
        }

        // A sampled CSV says so instead of the plain count: "every 2nd hit"
        // missing from the dialog would be a silent lie about the file.
        if (csvSampled) {
            setAiStatus(t('aiNoteCsvSampled').replace('{count}', String(files)));
        } else {
            setAiStatus(t('aiExportDone').replace('{count}', String(files)));
        }
    } catch (err) {
        console.error('[export] ai report failed', err);
        setAiStatus(t('aiFailed'), true);
    } finally {
        setAiBusy(false);
    }
}

function initAiExportUi() {
    const aiBtn = document.getElementById('exportAiBtn');
    if (aiBtn) {
        aiBtn.addEventListener('click', () => {
            setExportMenuOpen(false);
            openAiModal();
        });
    }

    const closeBtn = document.getElementById('exportAiClose');
    if (closeBtn) closeBtn.addEventListener('click', () => {
        if (!exportRunning) closeAiModal();
    });
    const cancelBtn = document.getElementById('exportAiCancel');
    if (cancelBtn) cancelBtn.addEventListener('click', () => {
        if (!exportRunning) closeAiModal();
    });
    const backdrop = document.getElementById('exportBackdrop');
    if (backdrop) backdrop.addEventListener('click', () => {
        if (!exportRunning) closeAiModal();
    });
    const download = document.getElementById('exportAiDownload');
    if (download) download.addEventListener('click', runAiExport);

    // Settings owns an Escape handler further down the page; stop the event
    // here while the dialog is open so it does not also close the drawer.
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !isAiModalOpen()) return;
        event.preventDefault();
        event.stopPropagation();
        if (!exportRunning) closeAiModal();
    }, true);
}
