// Range analysis is an independent workspace. Opening it moves the existing
// stat cards and chart grid into a native modal dialog, so every chart keeps
// its one canvas and its one Chart.js instance. Closing puts those same nodes
// back in the main page. Hit numbers are one-based and inclusive; the shared
// selection layer stores zero-based array indices.

let rangeWorkspaceNodes = null;
let rangeAnalysisOpener = null;

function isRangeAnalysisWindowOpen() {
    const dialog = document.getElementById('rangeAnalysisDialog');
    return !!(dialog && dialog.open);
}

function mountRangeWorkspace(content) {
    if (rangeWorkspaceNodes) return;
    const ids = ['statsGrid', 'marginCountsBox', 'chartsContainer'];
    const nodes = ids.map(id => document.getElementById(id));
    if (nodes.some(node => !node || !node.parentNode) || !content) return;

    rangeWorkspaceNodes = nodes.map((node, index) => {
        const placeholder = document.createComment('range-workspace:' + ids[index]);
        node.parentNode.insertBefore(placeholder, node);
        content.appendChild(node);
        return { node, placeholder };
    });
}

function restoreRangeWorkspace() {
    if (!rangeWorkspaceNodes) return;
    rangeWorkspaceNodes.forEach(({ node, placeholder }) => {
        if (placeholder.parentNode) {
            placeholder.parentNode.insertBefore(node, placeholder);
            placeholder.remove();
        }
    });
    rangeWorkspaceNodes = null;
}

function openRangeAnalysisWindow() {
    const dialog = document.getElementById('rangeAnalysisDialog');
    const content = document.getElementById('rangeAnalysisContent');
    const trigger = document.getElementById('rangeAnalysisOpen');
    if (!dialog || !content || !trigger || dialog.open || globalOffsets.length === 0) return;
    if (document.body.classList.contains('export-open')) return;

    rangeAnalysisOpener = trigger;
    if (typeof setChartConfigOpen === 'function') setChartConfigOpen(false);
    if (typeof setScatterSettingsOpen === 'function') setScatterSettingsOpen(false);

    const error = document.getElementById('rangeAnalysisError');
    if (error) {
        error.hidden = true;
        error.textContent = '';
    }

    mountRangeWorkspace(content);
    if (!rangeWorkspaceNodes) return;

    // A range is a property of this window only. Reopening starts from the
    // whole run, and closing never leaves the main page filtered.
    activeRange = null;
    invalidateSelection();
    document.body.classList.add('range-window-open');
    dialog.showModal();
    trigger.setAttribute('aria-expanded', 'true');
    updateAllCharts();
    syncRangeAnalysisUI();

    const startInput = document.getElementById('rangeStartInput');
    if (startInput) {
        startInput.focus({ preventScroll: true });
        startInput.select();
    }
}

function finalizeRangeAnalysisClose() {
    if (!rangeWorkspaceNodes) return;
    const dialog = document.getElementById('rangeAnalysisDialog');
    const trigger = document.getElementById('rangeAnalysisOpen');
    if (dialog && dialog.open) dialog.close();
    // A synchronous native close event can have finalized everything already.
    if (!rangeWorkspaceNodes) return;

    activeRange = null;
    invalidateSelection();
    document.body.classList.remove('range-window-open');
    restoreRangeWorkspace();
    if (trigger) trigger.setAttribute('aria-expanded', 'false');

    if (globalOffsets.length > 0) {
        calculateStaticStats();
        updatePageState();
        // Restore the main page synchronously so old range totals/charts are
        // not shown for a frame while the next selection frame is queued.
        CHART_SECTIONS.forEach(entry => {
            if (entry.visible) entry.render();
        });
    } else {
        updatePageState();
    }

    const opener = rangeAnalysisOpener;
    rangeAnalysisOpener = null;
    if (opener && !opener.hidden && typeof opener.focus === 'function') {
        opener.focus({ preventScroll: true });
    }
}

function closeRangeAnalysisWindow() {
    const dialog = document.getElementById('rangeAnalysisDialog');
    if (!dialog) return;
    if (dialog.open) dialog.close();
    finalizeRangeAnalysisClose();
}

(function initRangeAnalysisControls() {
    const form = document.getElementById('rangeAnalysisForm');
    if (!form) return;
    const startInput = document.getElementById('rangeStartInput');
    const endInput = document.getElementById('rangeEndInput');
    const resetButton = document.getElementById('rangeResetButton');
    const error = document.getElementById('rangeAnalysisError');
    const dialog = document.getElementById('rangeAnalysisDialog');
    const openButton = document.getElementById('rangeAnalysisOpen');
    const closeButton = document.getElementById('rangeAnalysisClose');

    function hideError() {
        error.hidden = true;
        error.textContent = '';
    }

    function showInvalidRange(max) {
        error.textContent = t('rangeInvalid').replace('{max}', String(max));
        error.hidden = false;
    }

    form.addEventListener('submit', event => {
        event.preventDefault();
        const total = globalOffsets.length;
        const startRaw = startInput.value.trim();
        const endRaw = endInput.value.trim();

        if (!/^\d+$/.test(startRaw) || !/^\d+$/.test(endRaw)) {
            showInvalidRange(total);
            return;
        }

        let start = Number(startRaw);
        let end = Number(endRaw);
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
            start < 1 || end < 1 || start > total || end > total) {
            showInvalidRange(total);
            return;
        }

        if (start > end) [start, end] = [end, start];
        hideError();

        if (start === 1 && end === total) {
            clearActiveRange();
            syncRangeAnalysisUI();
            return;
        }

        setActiveRange(start - 1, end - 1);
        syncRangeAnalysisUI();
    });

    resetButton.addEventListener('click', () => {
        hideError();
        clearActiveRange();
        syncRangeAnalysisUI();
    });

    startInput.addEventListener('input', hideError);
    endInput.addEventListener('input', hideError);

    if (openButton) openButton.addEventListener('click', openRangeAnalysisWindow);
    if (closeButton) closeButton.addEventListener('click', closeRangeAnalysisWindow);
    if (dialog) {
        dialog.addEventListener('cancel', event => {
            event.preventDefault();
            closeRangeAnalysisWindow();
        });
        dialog.addEventListener('click', event => {
            // The shell fills the dialog; only a click on the backdrop has the
            // dialog itself as its target.
            if (event.target === dialog) closeRangeAnalysisWindow();
        });
        dialog.addEventListener('close', finalizeRangeAnalysisClose);
    }

    syncRangeAnalysisUI();
})();

function syncRangeAnalysisUI() {
    const panel = document.getElementById('rangeAnalysisPanel');
    const form = document.getElementById('rangeAnalysisForm');
    if (!panel || !form) return;
    const startInput = document.getElementById('rangeStartInput');
    const endInput = document.getElementById('rangeEndInput');
    const resetButton = document.getElementById('rangeResetButton');
    const badge = document.getElementById('rangeAnalysisBadge');
    const summary = document.getElementById('rangeAnalysisSummary');
    const error = document.getElementById('rangeAnalysisError');
    const total = globalOffsets.length;

    error.hidden = true;
    error.textContent = '';
    if (total === 0) {
        startInput.removeAttribute('max');
        endInput.removeAttribute('max');
        resetButton.disabled = true;
        panel.classList.remove('is-active');
        return;
    }

    const records = getActiveRecords();
    const active = getActiveRange();
    const max = String(total);
    startInput.max = max;
    endInput.max = max;

    if (active && records.length > 0) {
        const lastIndex = records.length - 1;
        const from = getRecordHitNumber(records[0], active.start);
        const to = getRecordHitNumber(records[lastIndex], active.end);
        const count = records.length;

        startInput.value = String(from);
        endInput.value = String(to);
        resetButton.disabled = false;
        panel.classList.add('is-active');
        badge.textContent = t('rangeActiveBadge');
        summary.textContent = from === to
            ? t('rangeSingleSummary').replace('{hit}', String(from))
            : t('rangeActiveSummary')
                .replace('{from}', String(from))
                .replace('{to}', String(to))
                .replace('{count}', String(count));
    } else {
        startInput.value = '1';
        endInput.value = max;
        resetButton.disabled = true;
        panel.classList.remove('is-active');
        badge.textContent = t('rangeWholeBadge');
        summary.textContent = t('rangeWholeSummary').replace('{count}', max);
    }
}
