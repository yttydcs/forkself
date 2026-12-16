type AuthTransition = { version: 1; origin: string; sender: string; transaction: string; type: 'begin' | 'settled' }
export function authTransactionId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('')
}
export function openAuthSync(origin: string, receive: (message: AuthTransition) => void) {
  const sender = authTransactionId()
  let channel: BroadcastChannel | undefined
  try { if (typeof BroadcastChannel !== 'undefined') channel = new BroadcastChannel(`aibuilder:account-transitions:v1:${origin}`) } catch { channel = undefined }
  if (channel) channel.onmessage = event => {
    const message = event.data
    if (!message || message.version !== 1 || message.origin !== origin || message.sender === sender || !['begin', 'settled'].includes(message.type) || !/^[a-f0-9]{32}$/.test(message.sender) || !/^[a-f0-9]{32}$/.test(message.transaction)) return
    receive(message)
  }
  return {
    send(type: AuthTransition['type'], transaction: string) {
      try { channel?.postMessage({ version: 1, origin, sender, transaction, type } satisfies AuthTransition) } catch { /* Response actor verification also works when cross-window transport is unavailable. */ }
    },
    close() { if (channel) { channel.onmessage = null; channel.close(); channel = undefined } },
  }
}
