// Site-drawn replacements for the blocking browser alert() and confirm() UI.
(function () {
    const dialog = document.getElementById('appDialog');
    const titleEl = document.getElementById('appDialogTitle');
    const messageEl = document.getElementById('appDialogMessage');
    const okButton = document.getElementById('appDialogOk');
    const cancelButton = document.getElementById('appDialogCancel');
    if (!dialog || !titleEl || !messageEl || !okButton || !cancelButton) return;

    const queue = [];
    let activeRequest = null;

    function presentNext() {
        if (activeRequest || queue.length === 0) return;
        activeRequest = queue.shift();
        titleEl.textContent = activeRequest.title;
        messageEl.textContent = activeRequest.message;
        okButton.textContent = t('dialogOk');
        cancelButton.textContent = t('dialogCancel');
        cancelButton.hidden = !activeRequest.confirm;
        dialog.showModal();
        (activeRequest.confirm ? cancelButton : okButton).focus();
    }

    function finish(result) {
        if (!activeRequest) return;
        const completed = activeRequest;
        activeRequest = null;
        if (dialog.open) dialog.close();
        if (completed.resolve) completed.resolve(result);
        if (completed.returnFocus && completed.returnFocus.isConnected) {
            completed.returnFocus.focus();
        }
        window.setTimeout(presentNext, 0);
    }

    function enqueue(message, options) {
        const settings = options || {};
        return new Promise(resolve => {
            queue.push({
                message: String(message ?? ''),
                title: settings.title || t(settings.confirm ? 'dialogConfirmTitle' : 'dialogAlertTitle'),
                confirm: settings.confirm === true,
                returnFocus: document.activeElement,
                resolve
            });
            presentNext();
        });
    }

    okButton.addEventListener('click', () => finish(true));
    cancelButton.addEventListener('click', () => finish(false));
    dialog.addEventListener('cancel', event => {
        event.preventDefault();
        finish(!activeRequest || !activeRequest.confirm);
    });
    dialog.addEventListener('click', event => {
        if (event.target === dialog && activeRequest && activeRequest.confirm) finish(false);
    });

    window.showAppAlert = (message, title) => enqueue(message, { title });
    window.showAppConfirm = (message, title) => enqueue(message, { title, confirm: true });
})();
