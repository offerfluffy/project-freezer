// Dashboard entry point: initial load, live updates, and a 1 s clock for "… temu" texts.
import { renderActiveAlerts, renderAlertHistory } from './alertsView.js';
import { connectStream, getJson } from './api.js';
import { TemperatureChart } from './chart.js';
import { setupDemoPanel } from './demoPanel.js';
import { renderReadings } from './readingsView.js';
import { renderRejected } from './rejectedView.js';
import { renderStatus } from './statusView.js';

const CONNECTION_LABELS = { open: 'Na żywo', connecting: 'Łączenie…', closed: 'Rozłączono' };
const CHART_POINTS = 120; // 2 h at one reading per minute
const REJECTED_ROWS = 20;

const view = { snapshot: null, history: [], activeKey: '', readings: [] };
const chart = new TemperatureChart(document.getElementById('chart'));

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

function showReadings() {
  chart.setReadings(view.readings);
  renderReadings(view.readings);
}

async function refreshHistory() {
  view.history = await getJson('/alerts?limit=50');
  render();
}

async function refreshReadings() {
  view.readings = (await getJson(`/measurements?limit=${CHART_POINTS}`)).reverse(); // API: newest first
  showReadings();
}

async function refreshRejected() {
  renderRejected(await getJson(`/rejected?limit=${REJECTED_ROWS}`));
}

/** A live reading; backfill can be older than what is shown, so keep the list sorted by measuring time. */
function onMeasurement(m) {
  if (view.readings.some((r) => r.message_id === m.message_id)) return;
  view.readings.push(m);
  view.readings.sort((a, b) => Date.parse(a.source_time) - Date.parse(b.source_time));
  view.readings = view.readings.slice(-CHART_POINTS);
  showReadings();
}

function onStatus(snapshot) {
  const key = activeKeyOf(snapshot);
  const changed = key !== view.activeKey;
  const wasReset = Boolean(view.snapshot?.state.last_valid_at) && !snapshot.state.last_valid_at;
  view.snapshot = snapshot;
  view.activeKey = key;
  render();
  if (changed) refreshHistory().catch(console.error);
  if (wasReset) {
    // all data deleted (demo reset): clear the chart and the rejected log
    refreshReadings().catch(console.error);
    refreshRejected().catch(console.error);
  }
}

/** Everything except the status, which arrives on the stream. */
function reloadLists() {
  refreshHistory().catch(console.error);
  refreshReadings().catch(console.error);
  refreshRejected().catch(console.error);
}

function showConnection(state) {
  const pill = document.getElementById('connection');
  pill.dataset.state = state;
  pill.textContent = CONNECTION_LABELS[state];
  if (state === 'open') reloadLists(); // catch up on anything missed while disconnected
}

async function start() {
  const [snapshot, history] = await Promise.all([getJson('/status'), getJson('/alerts?limit=50'), refreshReadings(), refreshRejected()]);
  view.history = history;
  onStatus(snapshot);
  // a "rejected" event carries only the reason, so reload the short list for the full rows
  connectStream({ status: onStatus, measurement: onMeasurement, rejected: () => refreshRejected().catch(console.error) }, showConnection);
  setupDemoPanel({ onReset: reloadLists }).catch(console.error);
  setInterval(render, 1000);
}

start().catch((err) => {
  console.error(err);
  showConnection('closed');
});
