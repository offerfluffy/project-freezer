// "Stan urządzenia" card. Text only (textContent), never HTML built from API data.
import { DOOR_LABELS, STATUS_LABELS, formatAgo, formatDuration, formatTemp, formatTime } from './labels.js';

const $ = (id) => document.getElementById(id);

export function renderStatus({ state }, now = Date.now()) {
  $('device-id').textContent = state.device_id;
  $('status-card').dataset.status = state.status;
  $('status-label').textContent = STATUS_LABELS[state.status] ?? state.status;
  const temperature = $('temperature');
  temperature.textContent = formatTemp(state.last_temp_c);
  // During an outage the value is old: grey it out so nobody reads it as the current temperature
  temperature.classList.toggle('outdated', state.status === 'NO_DATA');
  temperature.title = state.status === 'NO_DATA' ? 'Ostatnia znana wartość' : '';

  const door = $('door');
  if (state.door_state === 'OPEN' && state.door_opened_at) {
    door.textContent = `Otwarte od ${formatDuration(now - Date.parse(state.door_opened_at))}`;
  } else {
    door.textContent = DOOR_LABELS[state.door_state] ?? '—';
  }

  const last = $('last-reading');
  last.textContent = state.last_valid_at
    ? `${formatTime(state.last_valid_at)} (${formatAgo(state.last_valid_at, now)})`
    : 'jeszcze brak';
  last.classList.toggle('stale', state.status === 'NO_DATA');

  $('valid-count').textContent = String(state.valid_count);
}
