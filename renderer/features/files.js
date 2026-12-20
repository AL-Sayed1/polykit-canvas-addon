// Canvas Folder Tree + File Browser wired to PolyKit's OfflineVault & DownloadManager.
(function attachCanvasFiles(pkRoot) {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const fmtSize = (b) => {
    const n = Number(b || 0);
    if (!n) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  };

  /** "DOCX" rather than the long content type Canvas sends. */
  function fileKind(f) {
    const ext = /\.([a-z0-9]{1,8})$/i.exec(String(f.display_name || f.filename || ''));
    return ext ? ext[1].toUpperCase() : String(f['content-type'] || 'File');
  }

  function render({ container, courseId, courseCode, courseTitle, folders = [], files = [], error = '', vaultEntry = null, vaultFiles = [], api }) {
    if (error) {
      container.innerHTML = `<div class="canvas-inline-alert">${esc(error)}</div>`;
      return;
    }
    let activeFolderId = '';

    const localByName = new Map();
    for (const vf of vaultFiles || []) {
      if (vf.localPath && vf.filename) localByName.set(String(vf.filename).toLowerCase(), vf.localPath);
    }

    const draw = () => {
      const shown = activeFolderId
        ? files.filter((f) => String(f.folder_id) === String(activeFolderId))
        : files;
      const syncedCount = vaultEntry?.fileCount || 0;
      container.innerHTML = `<div class="canvas-stack">
        <div class="canvas-section-head">
          <div class="wrap-flex" style="gap:8px;align-items:center;">
            <strong>Course Files (${files.length})</strong>
            ${syncedCount ? `<span class="pill pill-submitted mono">${syncedCount} offline</span>` : ''}
          </div>
          <div class="wrap-flex" style="gap:6px;">
            <button type="button" class="btn ${syncedCount ? 'btn-sm' : 'btn-primary btn-sm'}" id="canvas-keep-offline" data-offline-sync="canvas:${esc(courseId)}">${syncedCount ? 'Sync Offline Files' : 'Keep Course Offline'}</button>
          </div>
        </div>
        <div class="canvas-files-grid">
          <div class="canvas-course-nav">
            <button type="button" class="canvas-cnav-btn${!activeFolderId ? ' active' : ''}" data-folder="">All files (${files.length})</button>
            ${folders.map((fo) => `<button type="button" class="canvas-cnav-btn${String(fo.id) === String(activeFolderId) ? ' active' : ''}" data-folder="${esc(fo.id)}">${esc(fo.full_name || fo.name)} (${fo.files_count || 0})</button>`).join('')}
          </div>
          <div class="canvas-stack">
            ${shown.length ? shown.map((f) => {
              const nameKey = String(f.filename || f.display_name || '').toLowerCase();
              const localPath = localByName.get(nameKey) || '';
              return `<div class="canvas-row">
                <div style="min-width:0;">
                  <div class="wrap-flex" style="gap:6px;align-items:center;">
                    <span style="font-weight:600;">${f.locked_for_user ? '&#128274; ' : ''}${esc(f.display_name || f.filename)}</span>
                    ${localPath ? '<span class="pill pill-submitted" style="font-size:10px;padding:1px 6px;">Offline</span>' : ''}
                  </div>
                  <div class="canvas-course-meta mono">${esc(fileKind(f))} ${fmtSize(f.size) ? `· ${fmtSize(f.size)}` : ''}</div>
                </div>
                <div class="wrap-flex" style="gap:6px;flex-shrink:0;">
                  ${localPath ? `<button type="button" class="btn btn-primary btn-sm" data-file-local="${esc(localPath)}">Open Offline</button>` : ''}
                  <button type="button" class="btn btn-sm" data-file-dl="${esc(f.id)}" data-file-name="${esc(f.display_name || f.filename || 'download')}">${localPath ? 'Save As' : 'Download'}</button>
                </div>
              </div>`;
            }).join('') : '<div class="card"><p class="pk-muted-text">No files in this folder.</p></div>'}
          </div>
        </div>
      </div>`;

      container.querySelectorAll('[data-folder]').forEach((btn) => {
        btn.addEventListener('click', () => { activeFolderId = btn.dataset.folder; draw(); });
      });
      container.querySelector('#canvas-keep-offline')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        // PolyKit shows the progress on the button; vault.onUpdated draws the page again when it is done.
        const res = await pkRoot.polykit.vault.syncCourse(`canvas:${courseId}`, courseCode, true, courseTitle, 'canvas');
        btn.disabled = false;
        api.toast(res?.success ? `Synced ${res.indexedFiles || 0} file(s) offline.` : (res?.message || 'Offline sync failed.'));
      });
      container.querySelectorAll('[data-file-local]').forEach((btn) => {
        btn.addEventListener('click', () => {
          pkRoot.polykit?.files?.openLocal?.(btn.dataset.fileLocal);
        });
      });
      container.querySelectorAll('[data-file-dl]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const r = await api.invoke('downloadFile', { fileId: btn.dataset.fileDl, filename: btn.dataset.fileName });
          if (r?.canceled) return;
          if (r?.success && r.fallbackUrl) {
            pkRoot.polykit?.window?.openExternal?.(r.fallbackUrl);
          } else if (r?.success) {
            api.toast(`Saved ${btn.dataset.fileName}`);
          } else {
            api.toast(r?.message || 'Could not download file.');
          }
        });
      });
    };

    draw();
  }

  pkRoot.CanvasFilesView = { render };
})(typeof window !== 'undefined' ? window : globalThis);
