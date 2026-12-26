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

  /** What PolyKit's document reader needs to open a Canvas file, or null when it cannot. */
  function readable(api, file, courseId) {
    if (!file?.url || file.locked_for_user || !api.documents) return null;
    const doc = { name: file.display_name || file.filename || '', mimetype: file['content-type'] || '' };
    if (!api.documents.canOpen(doc)) return null;
    return { ...doc, fileurl: file.url, courseId, size: file.size, timemodified: file.updated_at ? Math.floor(Date.parse(file.updated_at) / 1000) : undefined };
  }

  /** Opens a file by its id in the reader. False when it has to be opened another way. */
  async function openById({ api, fileId, courseId }) {
    if (!api.documents) return false;
    const res = await api.invoke('fileInfo', { fileId });
    const doc = res?.success ? readable(api, res.data, courseId) : null;
    if (!doc) return false;
    await api.documents.open(doc);
    return true;
  }

  function render({ container, courseId, folders = [], files = [], vaultEntry = null, vaultFiles = [], api }) {
    let activeFolderId = '';

    const localByName = new Map();
    for (const vf of vaultFiles || []) {
      if (vf.localPath && vf.filename) localByName.set(String(vf.filename).toLowerCase(), vf.localPath);
    }

    const countIn = (fo) => files.filter((f) => String(f.folder_id) === String(fo.id)).length;
    const shownFolders = folders.filter(countIn);
    // Every path starts with Canvas's own root folder, "course files".
    const folderName = (fo) => String(fo.full_name || fo.name || '').replace(/^course files(\/|$)/i, '') || 'Course files';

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
        </div>
        <div class="canvas-files-grid">
          <div class="canvas-course-nav">
            <button type="button" class="canvas-cnav-btn${!activeFolderId ? ' active' : ''}" data-folder="">All files (${files.length})</button>
            ${shownFolders.map((fo) => `<button type="button" class="canvas-cnav-btn${String(fo.id) === String(activeFolderId) ? ' active' : ''}" data-folder="${esc(fo.id)}">${esc(folderName(fo))} (${countIn(fo)})</button>`).join('')}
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
                  ${readable(api, f, courseId) ? `<button type="button" class="btn btn-primary btn-sm" data-file-read="${esc(f.id)}">Read</button>` : ''}
                  ${localPath ? `<button type="button" class="btn ${readable(api, f, courseId) ? '' : 'btn-primary '}btn-sm" data-file-local="${esc(localPath)}">Open Offline</button>` : ''}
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
      container.querySelectorAll('[data-file-read]').forEach((btn) => {
        btn.addEventListener('click', () => {
          api.documents.open(readable(api, files.find((f) => String(f.id) === btn.dataset.fileRead), courseId));
        });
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

  pkRoot.CanvasFilesView = { render, readable, openById };
})(typeof window !== 'undefined' ? window : globalThis);
