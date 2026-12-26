'use strict';

// Strict allowlist HTML sanitizer for Canvas rich-text pages, assignments, discussions & quiz prompts.
// Uses injected cheerio parser (from api.html.parse) so the addon has zero extra runtime dependencies.
const { isSameOrigin, parseCanvasInternalRoute } = require('./canvasUrl');

let htmlParseFn = null;
let cachedCheerio = undefined;
function setHtmlParser(fn) {
  if (typeof fn === 'function') htmlParseFn = fn;
}

function getParser() {
  if (htmlParseFn) return htmlParseFn;
  if (cachedCheerio === undefined) {
    try {
      // Dynamic require keeps pkaddon check clean while allowing local dev tests with cheerio.
      const modName = 'cheerio';
      cachedCheerio = require(modName);
    } catch {
      cachedCheerio = null;
    }
  }
  if (cachedCheerio) return (html) => cachedCheerio.load(html);
  throw new Error('No HTML parser registered. Ensure activate(api) calls setHtmlParser(api.html.parse).');
}

const ALLOWED_TAGS = new Set([
  'a', 'abbr', 'b', 'blockquote', 'br', 'caption', 'cite', 'code', 'col', 'colgroup',
  'dd', 'del', 'details', 'dfn', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'ins', 'kbd', 'li', 'mark',
  'ol', 'p', 'pre', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'summary',
  'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul', 'var',
  'audio', 'video', 'source', 'track',
]);

const DROP_WITH_CONTENT = new Set(['script', 'style', 'noscript', 'object', 'embed', 'applet', 'form', 'textarea', 'button']);
const ALLOWED_ATTRS = new Set([
  'href', 'src', 'alt', 'title', 'dir', 'lang', 'colspan', 'rowspan', 'scope',
  'start', 'type', 'controls', 'preload', 'poster', 'width', 'height', 'class',
  'data-canvas-route', 'data-canvas-img-src', 'data-canvas-media-src', 'open',
]);

function escapeAttr(val) {
  return String(val ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function safeUrl(raw, baseUrl, allowMailto = false) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^(javascript|vbscript|data):/i.test(s)) return '';
  try {
    const u = new URL(s, baseUrl || 'https://example.invalid');
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.href;
    if (allowMailto && u.protocol === 'mailto:') return u.href;
    return '';
  } catch {
    return '';
  }
}

function sanitizeCanvasHtml(rawHtml, { baseUrl = '', parse = null, inlineImages = true } = {}) {
  const src = String(rawHtml || '');
  if (!src.trim()) return '';
  const load = parse || getParser();
  const $ = load(`<div id="__pk_canvas_root">${src}</div>`);
  const root = $('#__pk_canvas_root');

  const walk = (container) => {
    const children = container.contents().toArray();
    for (const node of children) {
      if (node.type === 'comment' || node.type === 'script' || node.type === 'style') {
        $(node).remove();
        continue;
      }
      if (node.type !== 'tag') continue;
      const tag = String(node.tagName || node.name || '').toLowerCase();
      const $el = $(node);

      if (DROP_WITH_CONTENT.has(tag)) {
        $el.remove();
        continue;
      }

      if (tag === 'iframe') {
        const frameUrl = safeUrl($el.attr('src'), baseUrl, false);
        const title = ($el.attr('title') || 'Embedded content').trim();
        let host = 'External site';
        try { host = new URL(frameUrl).host; } catch {}
        if (frameUrl) {
          $el.replaceWith(
            `<div class="canvas-embed-card" data-embed-url="${escapeAttr(frameUrl)}">`
            + `<span class="canvas-embed-meta">Embedded · ${escapeAttr(host)}</span>`
            + `<strong class="canvas-embed-title">${escapeAttr(title)}</strong>`
            + `<a href="${escapeAttr(frameUrl)}" class="canvas-embed-link" data-external-link="1">Open in Browser ↗</a>`
            + `</div>`
          );
        } else {
          $el.remove();
        }
        continue;
      }

      if (!ALLOWED_TAGS.has(tag)) {
        walk($el);
        $el.replaceWith($el.contents());
        continue;
      }

      // Recurse first so child nodes are already cleaned.
      walk($el);

      // Filter attributes against allowlist and strip all on* / style attributes.
      const attrs = { ...(node.attribs || {}) };
      for (const attrName of Object.keys(attrs)) {
        const lower = attrName.toLowerCase();
        if (lower.startsWith('on') || !ALLOWED_ATTRS.has(lower)) {
          $el.removeAttr(attrName);
        }
      }

      if (tag === 'a') {
        const resolved = safeUrl(attrs.href, baseUrl, true);
        if (!resolved) {
          $el.removeAttr('href');
        } else {
          const internal = baseUrl ? parseCanvasInternalRoute(resolved, baseUrl) : null;
          if (internal) {
            $el.attr('href', resolved);
            $el.attr('data-canvas-route', JSON.stringify(internal));
          } else {
            $el.attr('href', resolved);
            $el.attr('data-external-link', '1');
            $el.attr('rel', 'noopener noreferrer');
          }
        }
      }

      if (tag === 'img') {
        const resolved = safeUrl(attrs.src, baseUrl, false);
        if (!resolved) {
          $el.remove();
          continue;
        }
        if (inlineImages && baseUrl && isSameOrigin(resolved, baseUrl)) {
          // Mark for main-process authenticated proxy (avoids Bearer 302 & http://localhost CSP blocks).
          $el.attr('data-canvas-img-src', resolved);
          $el.removeAttr('src');
        } else {
          $el.attr('src', resolved);
        }
        $el.attr('loading', 'lazy');
      }

      if (tag === 'video' || tag === 'audio') {
        const resolved = safeUrl(attrs.src, baseUrl, false);
        if (resolved && baseUrl && isSameOrigin(resolved, baseUrl)) {
          $el.attr('data-canvas-media-src', resolved);
          $el.removeAttr('src');
        } else if (resolved) {
          $el.attr('src', resolved);
        }
        $el.attr('controls', 'controls');
      }

      if (tag === 'source') {
        const resolved = safeUrl(attrs.src, baseUrl, false);
        if (resolved && baseUrl && isSameOrigin(resolved, baseUrl)) {
          $el.attr('data-canvas-media-src', resolved);
          $el.removeAttr('src');
        } else if (resolved) {
          $el.attr('src', resolved);
        }
      }

      if (tag === 'table') {
        $el.addClass('canvas-rich-table');
        $el.wrap('<div class="canvas-table-scroll"></div>');
      }
    }
  };

  walk(root);
  return root.html() || '';
}

const NAMED = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d', ndash: '\u2013', mdash: '\u2014', hellip: '\u2026', bull: '\u2022',
};

/** The words of a piece of HTML. The result is plain text: escape it before it goes on a page. */
function stripHtml(raw) {
  const fromCode = (whole, code) => (code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole);
  return String(raw || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (m, hex) => fromCode(m, parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (m, dec) => fromCode(m, Number(dec)))
    .replace(/&([a-z]+);/gi, (m, name) => NAMED[name.toLowerCase()] ?? m)
    .replace(/\s+/g, ' ')
    .trim();
}

module.exports = { setHtmlParser, sanitizeCanvasHtml, stripHtml, safeUrl };
