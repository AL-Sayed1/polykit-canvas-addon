// Canvas Pages & Syllabus rich HTML reader with authenticated inline-image proxying & in-app link routing.
(function attachCanvasPages(pkRoot) {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  async function hydrateRichHtml({ host, api, onRoute }) {
    // Proxy same-origin Canvas images through main-process Bearer fetch (fixes 302 login & http CSP).
    const imgs = [...host.querySelectorAll('[data-canvas-img-src]')];
    await Promise.all(imgs.map(async (img) => {
      const url = img.getAttribute('data-canvas-img-src');
      if (!url) return;
      const res = await api.invoke('proxyImage', { url }).catch(() => null);
      if (res?.success && res.data?.dataUrl) {
        img.src = res.data.dataUrl;
      } else {
        img.alt = `${img.alt || 'Canvas image'} (open in Canvas to view)`;
      }
    }));

    host.querySelectorAll('[data-canvas-route]').forEach((link) => {
      link.addEventListener('click', (e) => {
        e.preventDefault();
        try {
          const route = JSON.parse(link.getAttribute('data-canvas-route'));
          onRoute?.(route);
        } catch {}
      });
    });

    host.querySelectorAll('[data-external-link]').forEach((link) => {
      link.addEventListener('click', (e) => {
        e.preventDefault();
        const href = link.getAttribute('href');
        if (href) pkRoot.polykit?.window?.openExternal?.(href);
      });
    });
  }

  function renderList({ container, pages = [], error = '', onOpenPage }) {
    if (error) {
      container.innerHTML = `<div class="canvas-inline-alert">${esc(error)}</div>`;
      return;
    }
    if (!pages.length) {
      container.innerHTML = '<div class="card"><p class="pk-muted-text">No published pages in this course.</p></div>';
      return;
    }
    container.innerHTML = `<div class="canvas-stack">${pages.map((p) => `<div class="canvas-row">
      <div>
        <div class="canvas-mod-title" data-page-slug="${esc(p.url)}">${esc(p.title)}</div>
        <div class="canvas-course-meta">${p.updated_at ? `Updated ${esc(new Date(p.updated_at).toLocaleDateString())}` : ''}</div>
      </div>
      <button type="button" class="btn btn-sm" data-page-slug="${esc(p.url)}">Read</button>
    </div>`).join('')}</div>`;
    container.querySelectorAll('[data-page-slug]').forEach((el) => {
      el.addEventListener('click', () => onOpenPage?.(el.dataset.pageSlug));
    });
  }

  async function renderReader({ container, title, html, htmlUrl, api, onBack, onRoute }) {
    container.innerHTML = `<div class="card canvas-stack">
      <div class="canvas-topbar" style="padding:8px 10px;">
        <div style="display:flex;align-items:center;gap:8px;">
          ${onBack ? '<button type="button" class="btn btn-sm" id="canvas-page-back">&larr; Back</button>' : ''}
          <strong>${esc(title || 'Page')}</strong>
        </div>
        ${htmlUrl ? `<button type="button" class="btn btn-ghost btn-sm" id="canvas-page-ext">Open in Canvas &#8599;</button>` : ''}
      </div>
      <div class="canvas-rich-html" id="canvas-page-html">${html || '<p class="pk-muted-text">No content.</p>'}</div>
    </div>`;
    container.querySelector('#canvas-page-back')?.addEventListener('click', onBack);
    container.querySelector('#canvas-page-ext')?.addEventListener('click', () => pkRoot.polykit?.window?.openExternal?.(htmlUrl));
    const host = container.querySelector('#canvas-page-html');
    if (host) await hydrateRichHtml({ host, api, onRoute });
  }

  pkRoot.CanvasPagesView = { renderList, renderReader, hydrateRichHtml };
})(typeof window !== 'undefined' ? window : globalThis);
