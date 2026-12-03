export const mainOrigin = 'http://acde.local';
export const editorOrigin = 'cryptpad://editor';

// acde dispatches backend requests as HTTP on a loopback port. Its custom
// scheme router preserves the requested authority in Host and acde-scheme.
export function requestOrigin(request) {
  const url = new URL(request.url);
  const host = request.headers.get('host') || url.host;
  const scheme = request.headers.get('acde-scheme');
  if (scheme) return scheme === 'cryptpad' && host === 'editor' ? editorOrigin : undefined;
  if (url.protocol !== 'http:') return;
  if (host === 'acde.local' || /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/.test(host)) {
    return mainOrigin;
  }
}
