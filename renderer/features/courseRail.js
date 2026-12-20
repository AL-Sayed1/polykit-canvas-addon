// Canvas-native Left Course Navigation Rail ordered by /courses/:id/tabs id (locale-independent).
(function attachCanvasCourseRail(pkRoot) {
  'use strict';

  const TAB_LABELS = {
    home: 'Home / Modules',
    modules: 'Modules',
    syllabus: 'Syllabus',
    announcements: 'Announcements',
    assignments: 'Assignments',
    discussions: 'Discussions',
    quizzes: 'Quizzes',
    grades: 'Grades',
    people: 'People',
    pages: 'Pages',
    files: 'Files',
  };
  const DEFAULT_ORDER = ['modules', 'syllabus', 'announcements', 'assignments', 'discussions', 'quizzes', 'grades', 'people', 'pages', 'files'];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  function resolveTabs(apiTabs = []) {
    const out = [];
    const seen = new Set();
    const mapId = (id) => (id === 'home' ? 'modules' : String(id || '').toLowerCase());
    const ordered = Array.isArray(apiTabs) && apiTabs.length
      ? apiTabs.slice().sort((a, b) => (Number(a.position) || 99) - (Number(b.position) || 99))
      : DEFAULT_ORDER.map((id, i) => ({ id, position: i + 1 }));
    for (const t of ordered) {
      const id = mapId(t.id);
      if (!TAB_LABELS[id] || seen.has(id)) continue;
      if (t.hidden) continue;
      seen.add(id);
      out.push({ id, label: TAB_LABELS[id] });
    }
    if (!seen.has('modules')) out.unshift({ id: 'modules', label: TAB_LABELS.modules });
    return out;
  }

  function render({ container, tabs, activeTab, onSelect }) {
    if (!container) return;
    const resolved = resolveTabs(tabs);
    container.innerHTML = `<nav class="canvas-course-nav" aria-label="Course navigation">
      ${resolved.map((t) => `<button type="button" class="canvas-cnav-btn${t.id === activeTab ? ' active' : ''}" data-cnav="${esc(t.id)}">${esc(t.label)}</button>`).join('')}
    </nav>`;
    container.querySelectorAll('[data-cnav]').forEach((btn) => {
      btn.addEventListener('click', () => onSelect(btn.dataset.cnav));
    });
  }

  pkRoot.CanvasCourseRail = { resolveTabs, render, TAB_LABELS };
})(typeof window !== 'undefined' ? window : globalThis);
