#!/usr/bin/env node
/** Set a local Workbench browser session through a Chrome DevTools connection. */

import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'

const origin = process.env.WORKBENCH_ORIGIN ?? 'http://127.0.0.1:3080'
const cdp = process.env.WORKBENCH_CDP_URL ?? 'http://127.0.0.1:9222'

const input = createInterface({ input: stdin, output: stdout })

try {
  const accessToken = await input.question('Access token: ')
  const refreshToken = await input.question('Refresh token: ')
  const expiryInput = await input.question('Expiry in epoch milliseconds (blank = one hour): ')
  if (accessToken.length === 0 || refreshToken.length === 0) {
    throw new Error('Both tokens are required.')
  }
  const expiresAt = expiryInput.length === 0 ? Date.now() + 60 * 60 * 1000 : Number(expiryInput)
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) {
    throw new Error('Expiry must be a future epoch-millisecond integer.')
  }

  const target = await (await fetch(`${cdp}/json/new?about:blank`, { method: 'PUT' })).json()
  if (target.webSocketDebuggerUrl === undefined) throw new Error('Chrome did not create a DevTools target.')

  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  await new Promise((resolve, reject) => {
    const id = 1
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data))
      if (message.id === id) message.error === undefined ? resolve(message.result) : reject(new Error(message.error.message))
    })
    socket.send(JSON.stringify({
      id,
      method: 'Page.addScriptToEvaluateOnNewDocument',
      params: { source: `localStorage.setItem('access_token', ${JSON.stringify(accessToken)}); localStorage.setItem('refresh_token', ${JSON.stringify(refreshToken)}); localStorage.setItem('token_expires_at', ${JSON.stringify(String(expiresAt))});` },
    }))
  })
  await new Promise((resolve, reject) => {
    const id = 2
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data))
      if (message.id === id) message.error === undefined ? resolve(message.result) : reject(new Error(message.error.message))
    })
    socket.send(JSON.stringify({ id, method: 'Page.navigate', params: { url: origin } }))
  })
  socket.close()
  console.log('Workbench session set in a new localhost tab.')
} finally {
  input.close()
}
