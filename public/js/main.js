// Dashboard entry point: initial load, live updates, and a 1 s clock for "… temu" texts.
import { renderActiveAlerts, renderAlertHistory } from './alertsView.js';
import { connectStream, getJson } from './api.js';
import { renderStatus } from './statusView.js';

const CONNECTION_LABELS = { open: 'Na żywo', connecting: 'Łączenie…', closed: 'Rozłączono' };

const view = { snapshot: null, history: [], activeKey: '' };

/** Ids of the active alerts: when this changes, an alert opened or closed and the history is stale. */
const activeKeyOf = (snapshot) => snapshot.active_alerts.map((a) => a.id).join(',');

function render() {
  const now = Date.now();
  if (view.snapshot) {
    renderStatus(view.snapshot, now);
    renderActiveAlerts(view.snapshot.active_alerts, now);
  }
  renderAlertHistory(view.history, now);
}

async function refreshHistory() {
  view.history = await getJson('/alerts?limit=50');
  render();
}

function onStatus(snapshot) {
  const key = activeKeyOf(snapshot);
  const changed = key !== view.activeKey;
  view.snapshot = snapshot;
  view.activeKey = key;
  render();
  if (changed) refreshHistory().catch(console.error);
}

function showConnection(state) {
  const pill = document.getElementById('connection');
  pill.dataset.state = state;
  pill.textContent = CONNECTION_LABELS[state];
  if (state === 'open') refreshHistory().catch(console.error); // catch up on anything missed while away
}

async function start() {
  const [snapshot, history] = await Promise.all([getJson('/status'), getJson('/alerts?limit=50')]);
  view.history = history;
  onStatus(snapshot);
  connectStream({ status: onStatus }, showConnection);
  setInterval(render, 1000);
}

start().catch((err) => {
  console.error(err);
  showConnection('closed');
});
