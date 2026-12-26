// Canvas Modules accordion view (primary Course Home): prerequisites, lock explanations, completion & nesting.
(function attachCanvasModules(pkRoot) {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const TYPE_BADGE = {
    Page: 'Page',
    Assignment: 'Assignment',
    Quiz: 'Quiz',
    Discussion: 'Discussion',
    File: 'File',
    ExternalUrl: 'Link',
    ExternalTool: 'LTI Tool',
    SubHeader: '',
  };

  /** `canRead(item)`: whether a file item opens in PolyKit's reader, which gets it a Read button. */
  function render({ container, modules = [], onOpenItem, canRead = () => false }) {
    if (!modules.length) {
      container.innerHTML = '<div class="card"><p class="pk-muted-text">No published modules in this course yet.</p></div>';
      return;
    }
    const nameOf = new Map(modules.map((m) => [String(m.id), m.name]));
    container.innerHTML = `<div class="canvas-stack">${modules.map((mod) => {
      const locked = mod.state === 'locked' || Boolean(mod.lock_explanation);
      const first = locked ? (mod.prerequisite_module_ids || []).map((id) => nameOf.get(String(id))).filter(Boolean) : [];
      const prereqNote = first.length
        ? `<div class="canvas-inline-alert">Finish ${esc(first.join(', '))} first to open this module.</div>`
        : '';
      const lockNote = mod.lock_explanation
        ? `<div class="canvas-inline-alert">&#128274; ${esc(mod.lock_explanation)}</div>`
        : '';
      const itemsHtml = (mod.items || []).map((it) => {
        const indent = Math.min(3, Math.max(0, Number(it.indent) || 0));
        if (it.type === 'SubHeader') {
          return `<div class="canvas-mod-row is-subheader canvas-mod-indent-${indent}">${esc(it.title)}</div>`;
        }
        const itemLocked = Boolean(it.content_details?.locked_for_user);
        const badge = it.quiz_lti ? 'New Quiz' : (TYPE_BADGE[it.type] || it.type);
        const done = it.completion_requirement?.completed ? '✓ ' : '';
        return `<div class="canvas-mod-row canvas-mod-indent-${indent}">
          <div style="min-width:0;display:flex;align-items:center;gap:8px;">
            <span class="pill pill-neutral">${esc(badge)}</span>
            <button type="button" class="canvas-mod-title" data-mod-item="${esc(it.id)}">${done}${itemLocked ? '&#128274; ' : ''}${esc(it.title)}</button>
          </div>
          ${it.content_details?.due_at ? `<span class="mono" style="font-size:11px;color:var(--text-tertiary)">Due ${esc(pkRoot.CanvasUi.soon(it.content_details.due_at))}</span>` : ''}
          ${it.type === 'File' && !itemLocked && canRead(it) ? `<button type="button" class="btn btn-sm" data-mod-item="${esc(it.id)}" aria-label="Read ${esc(it.title)}">Read</button>` : ''}
        </div>`;
      }).join('');
      return `<details class="canvas-module-card" open>
        <summary>
          <span>${locked ? '&#128274; ' : ''}${esc(mod.name)}</span>
          <span class="pill pill-neutral mono">${(mod.items || []).length} ${(mod.items || []).length === 1 ? 'item' : 'items'}</span>
        </summary>
        ${prereqNote}${lockNote}
        <div class="canvas-module-items">${itemsHtml || '<div class="canvas-mod-row"><span class="pk-muted-text">Empty module</span></div>'}</div>
      </details>`;
    }).join('')}</div>`;

    const allItems = modules.flatMap((m) => m.items || []);
    container.querySelectorAll('[data-mod-item]').forEach((el) => {
      el.addEventListener('click', () => {
        const item = allItems.find((x) => String(x.id) === el.dataset.modItem);
        if (item) onOpenItem?.(item);
      });
    });
  }

  pkRoot.CanvasModulesView = { render };
})(typeof window !== 'undefined' ? window : globalThis);
