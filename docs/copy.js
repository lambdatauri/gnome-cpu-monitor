const status = document.getElementById('copy-status');

if (navigator.clipboard) {
    for (const button of document.querySelectorAll('[data-copy]')) {
        const code = document.getElementById(button.dataset.copy);
        let resetTimer;
        button.hidden = false;
        button.addEventListener('click', async () => {
            try {
                await navigator.clipboard.writeText(code.textContent);
                button.textContent = 'Copied';
                status.textContent = 'Copied to clipboard.';
            } catch {
                button.textContent = 'Copy failed';
                status.textContent = 'Copy failed. Select the code to copy it manually.';
            }
            clearTimeout(resetTimer);
            resetTimer = setTimeout(() => {
                button.textContent = 'Copy';
                status.textContent = '';
            }, 2500);
        });
    }
}
