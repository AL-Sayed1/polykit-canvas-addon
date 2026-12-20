// Canvas LMS account setup / connect sheet with inline token instructions
// and a "How to get a token" button opening the illustrated in-app Docs guide.
(function attachCanvasConnectSheet(pkRoot) {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  function open({ api, auth, onConnected }) {
    const expiredNote = auth?.tokenExpired
      ? `<div class="canvas-inline-alert is-warn">Your Canvas access token expired or was revoked. Generate a new token and reconnect below. Your offline files are kept safe.</div>`
      : '';

    const connected = Boolean(auth?.authenticated);
    const user = auth?.userInfo || {};
    const details = connected
      ? `<dl class="canvas-account">
          <dt>Signed in as</dt><dd>${esc(user.name || user.short_name || 'Canvas user')}${user.login_id ? ` (${esc(user.login_id)})` : ''}</dd>
          <dt>Site</dt><dd>${esc(auth.baseUrl)}</dd>
          <dt>Access token</dt><dd>Saved, encrypted, on this computer</dd>
        </dl>`
      : '';

    const sheetPromise = api.ui.sheet({
      title: connected ? 'Canvas account' : 'Connect Canvas LMS',
      text: connected
        ? 'Paste a new token to replace the saved one. You stay signed in while you do.'
        : 'Enter your Canvas site address and paste a personal access token.',
      html: `
        ${expiredNote}
        ${details}
        <form class="canvas-login-form" id="pk-canvas-login-form">
          <label class="canvas-field">
            <span class="field-label">Canvas Site URL</span>
            <input class="input" name="baseUrl" type="url" placeholder="https://canvas.youruniversity.edu" value="${esc(auth?.baseUrl || '')}" required />
          </label>
          <label class="canvas-field">
            <div class="canvas-field-head">
              <span class="field-label">${connected ? 'New access token' : 'Access Token'}</span>
              <button type="button" class="btn btn-ghost btn-xs" id="pk-canvas-toggle-token">Show</button>
            </div>
            <input class="input" id="pk-canvas-token-input" name="token" type="password" placeholder="${connected ? 'Leave blank to keep the saved token' : 'Paste your Canvas access token'}" autocomplete="off"${connected ? '' : ' required'} />
            <p class="canvas-field-hint">
              In Canvas, open <strong>Account → Settings → Approved Integrations → + New Access Token</strong>, set <strong>Purpose</strong> to <code>PolyKit</code>, fill in the required <strong>Expiration date *</strong> and <strong>Expiration time *</strong> (max 120 days), and paste the generated token here.
            </p>
            <div class="canvas-field-actions">
              <button type="button" class="btn btn-sm" id="pk-canvas-how-token">How to get a token</button>
            </div>
          </label>
        </form>`,
      buttons: [
        { label: 'Cancel', value: null },
        {
          label: connected ? 'Save changes' : 'Connect Canvas',
          primary: true,
          value: async () => {
            const form = pkRoot.document?.getElementById('pk-canvas-login-form');
            if (!form) return null;
            const fd = new FormData(form);
            const res = await api.invoke('saveLogin', {
              baseUrl: fd.get('baseUrl'),
              token: fd.get('token'),
            });
            if (!res?.success) {
              api.toast(res?.message || 'Could not connect to Canvas.');
              return undefined;
            }
            api.toast(connected ? 'Canvas account updated.' : 'Connected to Canvas.');
            await onConnected?.(res);
            return true;
          },
        },
      ],
    });

    // Wire inline Show/Hide token & "How to get a token" once sheet mounts.
    pkRoot.setTimeout(() => {
      const toggleBtn = pkRoot.document?.getElementById('pk-canvas-toggle-token');
      const tokenInput = pkRoot.document?.getElementById('pk-canvas-token-input');
      if (toggleBtn && tokenInput) {
        toggleBtn.addEventListener('click', () => {
          const showing = tokenInput.type === 'text';
          tokenInput.type = showing ? 'password' : 'text';
          toggleBtn.textContent = showing ? 'Show' : 'Hide';
        });
      }
      const guideBtn = pkRoot.document?.getElementById('pk-canvas-how-token');
      if (guideBtn) {
        guideBtn.addEventListener('click', () => {
          // Close the modal backdrop explicitly (avoid matching #pk-canvas-toggle-token!).
          const backdrop = guideBtn.closest('.sheet-backdrop');
          const footerBtns = [...(backdrop?.querySelectorAll('.sheet-actions button, .sheet-footer button, .pk-sheet-actions button') || [])];
          const cancelBtn = footerBtns.find((b) => /^cancel$/i.test((b.textContent || '').trim()))
            || footerBtns.find((b) => !b.classList.contains('btn-primary'));
          if (cancelBtn) cancelBtn.click();
          else if (backdrop) backdrop.click();
          api.help?.open?.('canvas-token-guide');
        });
      }
    }, 30);

    return sheetPromise;
  }

  pkRoot.CanvasConnectSheet = { open };
})(typeof window !== 'undefined' ? window : globalThis);
