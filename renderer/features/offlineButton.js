// Canvas course header Keep Offline button (matches Moodle addon offline vault UX with distinct DOM IDs).
(function attachCanvasOfflineButton(pkRoot) {
  'use strict';

  const ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12M7 11l5 5 5-5M5 21h14"/></svg>';

  function fmtBytes(b) {
    const n = Number(b || 0);
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function hint(entry, size) {
    const shortcut = pkRoot.PolyKitShortcutState?.label('nav.spotlight') || pkRoot.PolyKitPlatform?.formatShortcut?.('Mod+K') || 'Ctrl+K';
    return {
      title: entry ? 'Kept Offline' : 'Keep Offline',
      shortcut,
      desc: entry
        ? 'Changes sync automatically, and Spotlight searches inside these Canvas files.'
        : 'Downloads course files, module files and assignment attachments for offline reading and Spotlight search.',
      meta: entry ? `${entry.fileCount || 0} files · ${size} saved` : 'Not saved on this computer yet',
    };
  }

  function html(entry, courseKey) {
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    const size = fmtBytes(entry?.totalBytes || 0);
    const tip = hint(entry, size);
    const label = entry ? '<span>✓ Kept Offline ▾</span>' : `${ICON}<span>Keep Offline</span>`;
    const extra = entry ? ' aria-haspopup="menu" aria-expanded="false"' : '';
    return '<span class="pk-hint-wrap course-offline-wrap">'
      + `<button type="button" class="btn btn-sm course-offline-btn ${entry ? 'is-synced' : 'btn-primary'}" id="btn-canvas-ws-offline" data-offline-sync="${esc(courseKey)}"`
      + ` aria-describedby="canvas-ws-offline-hint"${extra}>${label}</button>`
      + '<span class="toolbar-hover-card" id="canvas-ws-offline-hint" role="tooltip">'
      + `<span class="toolbar-hover-head"><span class="toolbar-hover-title">${esc(tip.title)}</span><kbd class="kbd">${esc(tip.shortcut)}</kbd></span>`
      + `<span class="toolbar-hover-desc">${esc(tip.desc)}</span>`
      + `<span class="toolbar-hover-meta mono">${esc(tip.meta)}</span>`
      + '</span></span>';
  }

  // PolyKit fills the button as the files arrive (data-offline-sync). It is only held here until sync() ends.
  function wire(button, { entry, sync, openFolder, searchFiles, remove }) {
    if (!button) return;
    const run = async () => {
      button.disabled = true;
      try {
        await sync();
      } finally {
        button.disabled = false;
      }
    };
    button.addEventListener('click', () => {
      if (!entry) {
        run();
        return;
      }
      pkRoot.PolyKitMenu?.open?.({
        anchor: button,
        label: 'Canvas offline files',
        items: [
          { label: 'Sync Now', run },
          ...(typeof searchFiles === 'function' ? [{ label: 'Search Course Files…', run: searchFiles }] : []),
          ...(typeof openFolder === 'function' ? [{ label: `Open in ${pkRoot.PolyKitPlatform?.fileManagerName?.() || 'Folder'}`, run: openFolder }] : []),
          { divider: true },
          { label: 'Remove Offline Files', danger: true, run: remove },
        ],
      });
    });
  }

  pkRoot.CanvasOfflineButton = { html, wire, hint, fmtBytes };
})(typeof window !== 'undefined' ? window : globalThis);
