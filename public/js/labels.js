// Polish labels and formatting. API values stay in English; only the UI is translated.

export const STATUS_LABELS = {
  WAITING_FOR_EVALUATION: 'Oczekiwanie na ocenę',
  NORMAL: 'Praca normalna',
  HIGH_TEMPERATURE: 'Za wysoka temperatura',
  DOOR_OPEN: 'Otwarte drzwi',
  NO_DATA: 'Brak danych',
};

export const ALERT_LABELS = {
  HIGH_TEMPERATURE: 'Za wysoka temperatura',
  DOOR_OPEN: 'Drzwi otwarte zbyt długo',
  NO_DATA: 'Brak danych z czujnika',
  SENSOR_STUCK: 'Podejrzenie zawieszenia czujnika',
};

export const SEVERITY_LABELS = { CRITICAL: 'KRYTYCZNY', WARNING: 'OSTRZEŻENIE' };

export const DOOR_LABELS = { OPEN: 'Otwarte', CLOSED: 'Zamknięte' };

export const REJECTION_LABELS = {
  MALFORMED_PAYLOAD: 'Niepoprawny format',
  UNKNOWN_DEVICE: 'Nieznane urządzenie',
  INVALID_TIMESTAMP: 'Błędny znacznik czasu',
  FUTURE_TIMESTAMP: 'Czas z przyszłości',
  SENSOR_INVALID_FLAG: 'Czujnik zgłosił błąd',
  CACHED_READING: 'Wartość z pamięci podręcznej',
  OUT_OF_RANGE: 'Poza zakresem czujnika',
  DUPLICATE_MESSAGE_ID: 'Duplikat wiadomości',
};

const number = new Intl.NumberFormat('pl-PL', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const timeOnly = new Intl.DateTimeFormat('pl-PL', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const dateTime = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'short', timeStyle: 'medium' });

/** −20,4 °C (Polish decimal comma, real minus sign). */
export function formatTemp(celsius) {
  if (celsius === null || celsius === undefined) return '— °C';
  return `${number.format(celsius).replace('-', '−')} °C`;
}

/** Time only for today, date and time otherwise. */
export function formatTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  return date.toDateString() === new Date().toDateString() ? timeOnly.format(date) : dateTime.format(date);
}

/** 45 s · 3 min 20 s · 2 h 05 min */
export function formatDuration(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h} h ${String(m).padStart(2, '0')} min`;
  if (m > 0) return `${m} min ${s} s`;
  return `${s} s`;
}

export function formatAgo(iso, now = Date.now()) {
  return iso ? `${formatDuration(now - Date.parse(iso))} temu` : '';
}
