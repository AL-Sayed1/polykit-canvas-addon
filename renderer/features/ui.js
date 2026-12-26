// Small helpers the Canvas pages share: escaping, dates, an error box with Try again, and rich text wiring.
(function attachCanvasUi(pkRoot) {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  const asDate = (v) => {
    const d = new Date(typeof v === 'number' ? v * 1000 : v);
    return v && !Number.isNaN(d.getTime()) ? d : null;
  };

  /** "Today", "Tomorrow", "Yesterday", or "Tue 29 Dec" (with the year when it is another one). */
  function day(value, now = new Date()) {
    const d = asDate(value);
    if (!d) return '';
    const midnight = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate());
    const away = Math.round((midnight(d) - midnight(now)) / 86400000);
    if (away === 0) return 'Today';
    if (away === 1) return 'Tomorrow';
    if (away === -1) return 'Yesterday';
    return d.toLocaleDateString(undefined, {
      weekday: 'short', month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
    });
  }

  /** The same with the time of day after it. */
  function dayTime(value, now = new Date()) {
    const d = asDate(value);
    return d ? `${day(value, now)}, ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : '';
  }

  /** For narrow places: the time only while it is close enough to matter. */
  function soon(value, now = new Date()) {
    const d = asDate(value);
    return d && Math.abs(d - now) < 2 * 86400000 ? dayTime(value, now) : day(value, now);
  }

  /** The end of a picked day in the person's own time zone, as Canvas wants it. */
  function endOfDay(dateKey) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ''));
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59).toISOString() : '';
  }

  function plural(n, one, many = `${one}s`) {
    return `${n} ${Number(n) === 1 ? one : many}`;
  }

  /** Says what went wrong, with a button that asks Canvas again. */
  function showError(container, message, retry) {
    container.innerHTML = `<div class="canvas-inline-alert canvas-error" role="alert"><span>${esc(message || 'Canvas did not answer.')}</span>${retry ? '<button type="button" class="btn btn-sm" data-canvas-retry>Try Again</button>' : ''}</div>`;
    container.querySelector('[data-canvas-retry]')?.addEventListener('click', retry);
  }

  function openWeb(url) {
    if (url) pkRoot.polykit?.window?.openExternal?.(url);
  }

  pkRoot.CanvasUi = { esc, day, dayTime, soon, endOfDay, plural, showError, openWeb };
})(typeof window !== 'undefined' ? window : globalThis);
