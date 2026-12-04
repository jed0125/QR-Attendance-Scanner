// Shared HTML escaping helper used by all client scripts.
// Escapes &, <, >, ", ' so user-supplied text can be safely placed into
// innerHTML. Exposed on window.escapeHtml for pages that load this file
// before the page logic.

window.escapeHtml = function escapeHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
};