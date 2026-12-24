// Floating help button: opens the how-to dialog and keeps keyboard focus inside it.
(function () {
    const modal = document.getElementById('helpModal');
    const backdrop = document.getElementById('helpBackdrop');
    const body = document.getElementById('helpBody');
    const toggle = document.getElementById('helpToggle');
    if (!modal || !backdrop || !toggle) return;

    let returnFocus = null;

    // Step 1: the loader choice only swaps the asset name the link carries.
    // GitHub resolves /releases/latest/download/<asset> to the newest
    // published release, so the page never has to pin a version number.
    const releaseAssets = {
        umm: 'TimingShow.UMM.zip',
        melon: 'TimingShow.Melon.zip'
    };
    const releaseDownloadBase = 'https://github.com/SleepingCui/TimingShow/releases/latest/download/';
    const loaderSelect = document.getElementById('helpLoaderSelect');
    const downloadLink = document.getElementById('helpDownloadBtn');
    const assetLabel = document.getElementById('helpInstallAsset');
    const loaderNotes = modal.querySelectorAll('[data-install-loader]');

    function syncDownloadTarget() {
        const loader = releaseAssets[loaderSelect.value] ? loaderSelect.value : 'umm';
        const asset = releaseAssets[loader];
        downloadLink.href = releaseDownloadBase + asset;
        if (assetLabel) assetLabel.textContent = asset;
        loaderNotes.forEach(function (note) {
            note.hidden = note.getAttribute('data-install-loader') !== loader;
        });
    }

    if (loaderSelect && downloadLink) {
        loaderSelect.addEventListener('change', syncDownloadTarget);
        syncDownloadTarget();
    }

    function isOpen() {
        return !modal.hidden;
    }

    function focusable() {
        const selector = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
        return Array.prototype.filter.call(modal.querySelectorAll(selector), function (el) {
            return el.getClientRects().length > 0;
        });
    }

    function openHelp() {
        if (isOpen()) return;
        returnFocus = document.activeElement;
        backdrop.hidden = false;
        modal.hidden = false;
        if (body) body.scrollTop = 0;
        document.body.classList.add('help-open');
        const close = document.getElementById('helpClose');
        if (close) close.focus();
    }

    function closeHelp() {
        if (!isOpen()) return;
        modal.hidden = true;
        backdrop.hidden = true;
        document.body.classList.remove('help-open');
        if (returnFocus && typeof returnFocus.focus === 'function') returnFocus.focus();
        returnFocus = null;
    }

    toggle.addEventListener('click', openHelp);
    backdrop.addEventListener('click', closeHelp);

    const closeBtn = document.getElementById('helpClose');
    if (closeBtn) closeBtn.addEventListener('click', closeHelp);
    const doneBtn = document.getElementById('helpDone');
    if (doneBtn) doneBtn.addEventListener('click', closeHelp);

    // Capture on window so Escape closes this dialog before settings or the
    // chart panels get a chance to handle it.
    window.addEventListener('keydown', function (event) {
        if (!isOpen()) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            closeHelp();
            return;
        }
        if (event.key !== 'Tab') return;
        const items = focusable();
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    }, true);
})();
