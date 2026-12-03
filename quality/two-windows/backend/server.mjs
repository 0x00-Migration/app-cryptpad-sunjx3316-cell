const startup = Math.random().toString(36).slice(2)
const windows = new Set()
export default {
  fetch(request) {
    const url = new URL(request.url)
    if (url.pathname !== '/api/window-id') return new Response('Missing', {status:404})
    const windowId = url.searchParams.get('id')
    if (windowId) windows.add(windowId)
    return Response.json({startup, windows: [...windows]})
  }
}
