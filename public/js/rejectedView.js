// "Odrzucone wiadomości" table: packets the backend refused, newest first.
// The reason is translated; the English detail from the API is kept as a tooltip.
import { REJECTION_LABELS, formatTime } from './labels.js';

export function renderRejected(rows) {
  const items = rows.map((r) => {
    const row = document.createElement('tr');
    const reason = REJECTION_LABELS[r.reason] ?? r.reason;
    for (const [text, title] of [
      [formatTime(r.received_at)],
      [reason, r.detail ?? ''],
      [r.message_id ?? '—', r.raw_payload ?? ''],
    ]) {
      const cell = document.createElement('td');
      cell.textContent = text;
      if (title) cell.title = title;
      row.append(cell);
    }
    row.lastChild.className = 'mono';
    return row;
  });
  document.getElementById('rejected').replaceChildren(...items);
  document.getElementById('no-rejected').hidden = rows.length > 0;
}
