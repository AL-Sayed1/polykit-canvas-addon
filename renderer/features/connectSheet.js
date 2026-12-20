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

    let busy = false;
    let primaryBtn = null;
    const setError = (msg) => {
      const el = pkRoot.document?.getElementById('pk-canvas-login-error');
      if (!el) return;
      if (msg) {
        el.textContent = msg;
        el.classList.remove('hidden');
      } else {
        el.textContent = '';
        el.classList.add('hidden');
      }
    };

    const sheetPromise = api.ui.sheet({
      title: connected ? 'Canvas account' : 'Connect Canvas LMS',
      text: connected
        ? 'Paste a new token to replace the saved one. You stay signed in while you do.'
        : 'Enter your Canvas site address and paste a personal access token.',
      html: `
        ${expiredNote}
        ${details}
        <div id="pk-canvas-login-error" class="canvas-login-error hidden" role="alert"></div>
        <form class="canvas-login-form" id="pk-canvas-login-form" novalidate>
          <label class="canvas-field">
            <span class="field-label">Canvas site</span>
            <input class="input" id="pk-canvas-url-input" name="baseUrl" type="url" placeholder="https://canvas.youruniversity.edu" value="${esc(auth?.baseUrl || '')}" autocomplete="url" required />
          </label>
          <label class="canvas-field">
            <div class="canvas-field-head">
              <span class="field-label">${connected ? 'New access token' : 'Access token'}</span>
              <button type="button" class="btn btn-ghost btn-xs" id="pk-canvas-toggle-token">Show</button>
            </div>
            <input class="input mono" id="pk-canvas-token-input" name="token" type="password" placeholder="${connected ? 'Leave blank to keep the saved token' : 'Paste your Canvas access token'}" autocomplete="off"${connected ? '' : ' required'} />
          </label>
          <details class="canvas-token-help">
            <summary>Where do I get an access token?</summary>
            <ol class="canvas-token-steps">
              <li>In Canvas, open <strong>Account → Settings → Approved Integrations</strong>.</li>
              <li>Click <strong>+ New Access Token</strong> and set Purpose to <code>PolyKit</code>.</li>
              <li>Choose an expiration date (max 120 days), generate, and paste it above.</li>
            </ol>
            <button type="button" class="btn btn-ghost btn-xs canvas-token-guide-btn" id="pk-canvas-how-token">Illustrated guide ↗</button>
          </details>
          <p class="canvas-login-privacy">Your token is encrypted on this computer and only sent to your Canvas site.</p>
        </form>`,
      buttons: [
        { label: 'Cancel', value: null },
        {
          label: connected ? 'Save changes' : 'Connect Canvas',
          primary: true,
          value: async () => {
            if (busy) return undefined;
            const form = pkRoot.document?.getElementById('pk-canvas-login-form');
            if (!form) return null;
            setError('');
            const fd = new FormData(form);
            const baseUrl = String(fd.get('baseUrl') || '').trim();
            const token = String(fd.get('token') || '').trim();
            if (!baseUrl) {
              setError('Enter your Canvas site address.');
              pkRoot.document?.getElementById('pk-canvas-url-input')?.focus();
              return undefined;
            }
            const sameSite = connected && baseUrl.replace(/\/+$/, '').toLowerCase() === String(auth?.baseUrl || '').replace(/\/+$/, '').toLowerCase();
            if (!token && !sameSite) {
              setError('Paste your Canvas access token.');
              pkRoot.document?.getElementById('pk-canvas-token-input')?.focus();
              return undefined;
            }
            busy = true;
            const origLabel = primaryBtn?.textContent || (connected ? 'Save changes' : 'Connect Canvas');
            if (primaryBtn) {
              primaryBtn.disabled = true;
              primaryBtn.textContent = 'Connecting…';
            }
            let res;
            try {
              res = await api.invoke('saveLogin', { baseUrl, token });
            } catch (err) {
              res = { success: false, message: err?.message || 'Could not connect to Canvas.' };
            } finally {
              busy = false;
              if (primaryBtn) {
                primaryBtn.disabled = false;
                primaryBtn.textContent = origLabel;
              }
            }
            if (!res?.success) {
              setError(res?.message || 'Could not connect to Canvas.');
              return undefined;
            }
            api.toast(connected ? 'Canvas account updated.' : 'Connected to Canvas.');
            // Sync in the background so the login sheet closes immediately.
            Promise.resolve(onConnected?.(res)).catch(() => {});
            return true;
          },
        },
      ],
    });

    // Wire form submission, inline Show/Hide token & "Illustrated guide" once sheet mounts.
    pkRoot.setTimeout(() => {
      const form = pkRoot.document?.getElementById('pk-canvas-login-form');
      const sheet = form?.closest('.pk-sheet');
      primaryBtn = sheet?.querySelector('.pk-sheet-actions .btn-primary') || null;
      form?.addEventListener('submit', (e) => {
        e.preventDefault();
        primaryBtn?.click();
      });
      form?.addEventListener('input', () => setError(''));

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
      // Focus token input if site URL is already filled.
      if (auth?.baseUrl && tokenInput) tokenInput.focus();
    }, 20);

    return sheetPromise;
  }

  pkRoot.CanvasConnectSheet = { open };
})(typeof window !== 'undefined' ? window : globalThis);
