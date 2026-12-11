import { WebSocket } from 'ws';

/**
 * WebSocket send helpers (B9).
 *
 * The server used to call `ws.send(...)` with no `readyState` guard. The
 * `ws` library silently drops sends to CLOSING/CLOSED sockets (and throws
 * for CONNECTING), so a dead client was sent to on every broadcast with no
 * signal, and one throwing send could abort a `forEach` broadcast for the
 * clients after it. These helpers make every send explicit and resilient:
 * only OPEN sockets are written to, a failed send never throws, and dead
 * clients are pruned from the client map.
 */

/**
 * Send one message to one client. Returns true if the message was sent.
 * Never throws: a socket that died between the readyState check and the
 * send is reported as unsent instead of breaking the caller.
 */
export function sendToClient(ws: WebSocket, message: string): boolean {
  if (ws.readyState !== WebSocket.OPEN) {
    return false;
  }
  try {
    ws.send(message);
    return true;
  } catch {
    // The socket died between the readyState check and the send, or the
    // send itself failed. Treat it as unsent — never let one client break
    // the caller (e.g. abort a broadcast loop).
    return false;
  }
}

/**
 * Broadcast to every client subscribed to `symbol`. A client the message
 * could not be sent to (socket no longer open, or the send failed) is
 * pruned from the map immediately — the 'close' handler also deletes it,
 * but a socket found dead mid-broadcast is dropped at once so it is never
 * sent to again. One failing client never aborts delivery to the rest.
 *
 * Sockets in the server's client map are always past the opening handshake
 * (they are added in the 'connection' handler), so a non-OPEN socket here
 * is a dead one, not one still connecting.
 */
export function broadcastToSubscribers(
  clients: Map<WebSocket, Set<string>>,
  symbol: string,
  message: string,
): void {
  for (const [ws, subscribedSymbols] of clients) {
    if (!subscribedSymbols.has(symbol)) {
      continue;
    }
    if (!sendToClient(ws, message)) {
      clients.delete(ws);
    }
  }
}
