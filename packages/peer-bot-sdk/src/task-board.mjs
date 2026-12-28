// Optional SDK integration. A missing management service or a pre-24 Node
// host must not prevent the normal three communication methods from working.
export async function attachTaskBoard(client, profile, registration, directory) {
  const fallback = { registration, begin: null }
  const runtime = String(profile.runtime || '').trim()
  if (Number(process.versions.node.split('.')[0]) < 24 || !client?.info?.serverId ||
      !registration?.peerId || registration.peerId !== client.id ||
      (registration.runtime && registration.runtime !== runtime)) return fallback

  try {
    const { registerLocalBoard, boardForTurn } = await import('../../peer-node/adapters/bot-adapter/board.mjs')
    // Each SDK instance has a separate registration even when two adapters
    // share one client. Read its current identity again on every call.
    const transport = {
      get id() { return client.id },
      get info() { return client.info },
      call: (...args) => client.call(...args),
    }
    const names = await registerLocalBoard(transport, {
      kind: 'bot', peerId: registration.peerId, runtime,
    }, directory)
    const capabilities = registration.capabilities ?? {}
    const tools = [...new Set([...(capabilities.tools ?? []), ...names])]
    return {
      registration: names.length ? { ...registration, capabilities: { ...capabilities, tools } } : registration,
      begin: boardForTurn.bind(null, transport),
    }
  } catch {
    return fallback
  }
}
