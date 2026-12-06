// "Ostatnie odczyty" table — also the text equivalent of the chart (every plotted value is here).
import { DOOR_LABELS, formatDuration, formatTemp, formatTime } from './labels.js';

const ROWS = 20;

/** @param readings oldest first, as the chart uses them */
export function renderReadings(readings) {
  const rows = readings.slice(-ROWS).reverse().map((r) => {
    const row = document.createElement('tr');
    const delay = Date.parse(r.receive_time) - Date.parse(r.source_time);
    for (const [text, className] of [
      [formatTime(r.source_time)],
      [formatTemp(r.temperature_c), r.temperature_c > -15 ? 'num high' : 'num'],
      [DOOR_LABELS[r.door_state] ?? r.door_state],
      [r.is_backfill ? 'z bufora' : 'na żywo'],
      [formatDuration(delay), 'num'],
    ]) {
      const cell = document.createElement('td');
      cell.textContent = text;
      if (className) cell.className = className;
      row.append(cell);
    }
    return row;
  });
  document.getElementById('readings').replaceChildren(...rows);
  document.getElementById('no-readings').hidden = readings.length > 0;
}
