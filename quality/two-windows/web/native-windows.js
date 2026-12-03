import host from 'acde:window'
import {open} from 'acde:open'

let requestedAsPeer = false
host.on('request', packet => { if (packet.kind === 'peer') requestedAsPeer = true })
const check = async () => {
  const data = await (await fetch('/api/window-id?id=' + encodeURIComponent(host.id))).json()
  const status = {window:host.id, ...data}
  document.querySelector('#status').textContent = JSON.stringify(status)
  console.log('WINDOW_BACKEND ' + JSON.stringify(status))
  if (data.windows.length >= 2) console.log('MULTIPLE_WINDOWS_SHARE_BACKEND ' + data.startup)
}
await check()
if (host.id === 1) {
  setTimeout(async () => {
    if (requestedAsPeer) return
    try {
      const child = await open('cryptpad-window-check', {kind:'peer'}, {newWindow:true})
      console.log('OPENED_NATIVE_PEER ' + JSON.stringify(child))
    } catch (error) {
      console.log('NATIVE_PEER_UNAVAILABLE ' + JSON.stringify({code:error.code, status:error.status, message:String(error)}))
    }
  }, 600)
}
setTimeout(check, 3500)
setTimeout(check, 8500)
