// Talks to the backend: JSON reads and the live event stream.

const API = '/api/v1';

export async function getJson(path) {
  const res = await fetch(`${API}${path}`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

/** POST a JSON body; returns { status, body } without throwing on 4xx, so the caller can show the reason. */
export async function postJson(path, body = {}) {
  const res = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

/**
 * Opens the Server-Sent Events stream. The browser reconnects by itself after a drop;
 * onConnection reports 'connecting' | 'open' | 'closed' for the indicator in the top bar.
 * handlers: { status(snapshot), measurement(row), rejected(info) } — any may be omitted.
 */
export function connectStream(handlers, onConnection) {
  const source = new EventSource(`${API}/stream`);
  onConnection('connecting');

  source.addEventListener('open', () => onConnection('open'));
  source.addEventListener('error', () => {
    onConnection(source.readyState === EventSource.CLOSED ? 'closed' : 'connecting');
  });

  for (const [type, handle] of Object.entries(handlers)) {
    source.addEventListener(type, (event) => {
      try {
        handle(JSON.parse(event.data));
      } catch (err) {
        console.error(`[stream] bad "${type}" event`, err);
      }
    });
  }
  return () => source.close();
}
