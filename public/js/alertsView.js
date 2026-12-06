// "Aktywne alarmy" list and "Historia alarmów" table.
// The backend's English message is kept as a tooltip (title) for technicians who need the details.
import { ALERT_LABELS, SEVERITY_LABELS, formatDuration, formatTime } from './labels.js';

const $ = (id) => document.getElementById(id);

export function renderActiveAlerts(alerts, now = Date.now()) {
  const list = $('active-alerts');
  const template = $('active-alert-template');
  list.replaceChildren(
    ...alerts.map((alert) => {
      const item = template.content.firstElementChild.cloneNode(true);
      const badge = item.querySelector('.badge');
      badge.dataset.severity = alert.severity;
      badge.textContent = SEVERITY_LABELS[alert.severity] ?? alert.severity;
      item.querySelector('.alert-title').textContent = ALERT_LABELS[alert.alert_type] ?? alert.alert_type;
      item.querySelector('.alert-meta').textContent =
        `od ${formatTime(alert.started_at)} · trwa ${formatDuration(now - Date.parse(alert.started_at))}`;
      item.title = alert.message;
      return item;
    })
  );
  $('no-active-alerts').hidden = alerts.length > 0;
}

export function renderAlertHistory(alerts, now = Date.now()) {
  const rows = alerts.map((alert) => {
    const active = alert.status === 'ACTIVE';
    const end = active ? now : Date.parse(alert.ended_at);
    const row = document.createElement('tr');
    row.title = alert.message;
    for (const [text, className] of [
      [ALERT_LABELS[alert.alert_type] ?? alert.alert_type],
      [SEVERITY_LABELS[alert.severity] ?? alert.severity],
      [formatTime(alert.started_at)],
      [active ? 'trwa' : formatTime(alert.ended_at), active ? 'active' : ''],
      [formatDuration(end - Date.parse(alert.started_at))],
    ]) {
      const cell = document.createElement('td');
      cell.textContent = text;
      if (className) cell.className = className;
      row.append(cell);
    }
    return row;
  });
  $('alert-history').replaceChildren(...rows);
  $('no-history').hidden = alerts.length > 0;
}
