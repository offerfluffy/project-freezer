// Demo controls: shown only when the backend answers GET /demo (DEMO_MODE=true).
// Readings go through the same rule engine as device data; results arrive on the live stream.
import { getJson, postJson } from './api.js';
import { REJECTION_LABELS, STATUS_LABELS } from './labels.js';

const PRESETS = {
  normal: { temperature_c: -20, door_state: 'CLOSED' },
  high: { temperature_c: -14, door_state: 'CLOSED' },
  door: { temperature_c: -19, door_state: 'OPEN' },
};

const result = () => document.getElementById('demo-result');

function describe({ status, body }) {
  if (status === 202) {
    const state = STATUS_LABELS[body.status] ?? body.status;
    return `Przyjęto (202)${body.is_backfill ? ', z bufora' : ''} — stan: ${state}`;
  }
  if (status === 409 || status === 422) return `Odrzucono: ${REJECTION_LABELS[body.reason] ?? body.reason} (${status})`;
  return `Błąd: HTTP ${status}${body?.detail ? ` — ${body.detail}` : ''}`;
}

async function run(label, action) {
  result().textContent = `${label}…`;
  try {
    result().textContent = await action();
  } catch (err) {
    console.error(err);
    result().textContent = 'Błąd połączenia z serwerem';
  }
}

const sendReading = (reading) => run('Wysyłanie', async () => describe(await postJson('/demo/reading', reading)));

function readForm(form) {
  const data = new FormData(form);
  return {
    temperature_c: Number(data.get('temperature_c')),
    door_state: data.get('door_state'),
    is_valid: data.has('is_valid'),
    is_cached: data.has('is_cached'),
    age_sec: Number(data.get('age_sec') || 0),
  };
}

const actions = (onReset) => ({
  watchdog: () => run('Sprawdzanie', async () => {
    const { status, body } = await postJson('/demo/watchdog');
    return status === 200 ? `Watchdog sprawdzony — stan: ${STATUS_LABELS[body.state.status] ?? body.state.status}` : describe({ status, body });
  }),
  reset: () => {
    if (!window.confirm('Usunąć wszystkie odczyty, alarmy i odrzucone wiadomości?')) return;
    run('Czyszczenie', async () => {
      const { status, body } = await postJson('/demo/reset');
      if (status !== 200) return describe({ status, body });
      onReset();
      return 'Wszystkie dane usunięte';
    });
  },
});

/**
 * Shows the panel if demo mode is on; does nothing otherwise (GET /demo is 404).
 * onReset reloads this page's lists (other open dashboards notice the reset from the status event).
 */
export async function setupDemoPanel({ onReset }) {
  try {
    await getJson('/demo');
  } catch {
    return; // demo mode off
  }
  const card = document.getElementById('demo-card');
  card.hidden = false;

  const ACTIONS = actions(onReset);
  const form = document.getElementById('demo-form');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    sendReading(readForm(form));
  });
  card.addEventListener('click', (e) => {
    const button = e.target.closest('button[type="button"]');
    if (!button) return;
    if (button.dataset.preset) sendReading(PRESETS[button.dataset.preset]);
    else ACTIONS[button.dataset.action]?.();
  });
}
