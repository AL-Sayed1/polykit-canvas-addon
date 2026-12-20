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

  function render({ container, modules = [], error = '', onOpenItem }) {
    if (error) {
      container.innerHTML = `<div class="canvas-inline-alert">${esc(error)}</div>`;
      return;
    }
    if (!modules.length) {
      container.innerHTML = '<div class="card"><p class="pk-muted-text">No published modules in this course yet.</p></div>';
      return;
    }
    container.innerHTML = `<div class="canvas-stack">${modules.map((mod) => {
      const locked = mod.state === 'locked' || Boolean(mod.lock_explanation);
      const prereqNote = (mod.prerequisite_module_ids || []).length
        ? `<div class="canvas-inline-alert">Prerequisites required: module(s) ${esc(mod.prerequisite_module_ids.join(', '))}</div>`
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
            <span class="canvas-mod-title" data-mod-item="${esc(it.id)}">${done}${itemLocked ? '&#128274; ' : ''}${esc(it.title)}</span>
          </div>
          ${it.content_details?.due_at ? `<span class="mono" style="font-size:11px;color:var(--text-tertiary)">Due ${esc(new Date(it.content_details.due_at).toLocaleDateString())}</span>` : ''}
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
