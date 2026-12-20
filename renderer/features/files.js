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

  function render({ container, courseId, courseCode, courseTitle, folders = [], files = [], error = '', api }) {
    if (error) {
      container.innerHTML = `<div class="canvas-inline-alert">${esc(error)}</div>`;
      return;
    }
    let activeFolderId = '';

    const draw = () => {
      const shown = activeFolderId
        ? files.filter((f) => String(f.folder_id) === String(activeFolderId))
        : files;
      container.innerHTML = `<div class="canvas-stack">
        <div class="canvas-topbar" style="padding:8px 12px;">
          <strong>Course Files (${files.length})</strong>
          <button type="button" class="btn btn-primary btn-sm" id="canvas-keep-offline">Keep Course Offline</button>
        </div>
        <div class="canvas-files-grid">
          <div class="canvas-course-nav">
            <button type="button" class="canvas-cnav-btn${!activeFolderId ? ' active' : ''}" data-folder="">All files (${files.length})</button>
            ${folders.map((fo) => `<button type="button" class="canvas-cnav-btn${String(fo.id) === String(activeFolderId) ? ' active' : ''}" data-folder="${esc(fo.id)}">${esc(fo.full_name || fo.name)} (${fo.files_count || 0})</button>`).join('')}
          </div>
          <div class="canvas-stack">
            ${shown.length ? shown.map((f) => `<div class="canvas-row">
              <div style="min-width:0;">
                <div style="font-weight:600;">${f.locked_for_user ? '&#128274; ' : ''}${esc(f.display_name || f.filename)}</div>
                <div class="canvas-course-meta mono">${esc(f['content-type'] || '')} ${fmtSize(f.size) ? `· ${fmtSize(f.size)}` : ''}</div>
              </div>
              <div class="wrap-flex">
                <button type="button" class="btn btn-sm" data-file-dl="${esc(f.id)}">Download / Open</button>
              </div>
            </div>`).join('') : '<div class="card"><p class="pk-muted-text">No files in this folder.</p></div>'}
          </div>
        </div>
      </div>`;

      container.querySelectorAll('[data-folder]').forEach((btn) => {
        btn.addEventListener('click', () => { activeFolderId = btn.dataset.folder; draw(); });
      });
      container.querySelector('#canvas-keep-offline')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Syncing…';
        const res = await pkRoot.polykit?.vault?.syncCourse?.(`canvas:${courseId}`, courseCode, true, courseTitle, 'canvas');
        btn.disabled = false;
        btn.textContent = res?.success ? '✓ Kept Offline' : 'Keep Course Offline';
        api.toast(res?.success ? `Synced ${res.indexedFiles || 0} file(s) offline.` : (res?.message || 'Offline sync failed.'));
      });
      container.querySelectorAll('[data-file-dl]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const r = await api.invoke('filePublicUrl', { fileId: btn.dataset.fileDl });
          if (r?.success && r.data) pkRoot.polykit?.window?.openExternal?.(r.data);
          else api.toast(r?.message || 'Could not open file.');
        });
      });
    };

    draw();
  }

  pkRoot.CanvasFilesView = { render };
})(typeof window !== 'undefined' ? window : globalThis);
