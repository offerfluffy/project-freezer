-- PostgreSQL schema — Freezer IoT Monitor (Zespol_KIB). Safe to run on every start.

CREATE TABLE IF NOT EXISTS measurements (
  id            SERIAL PRIMARY KEY,
  message_id    VARCHAR(128) NOT NULL UNIQUE,          -- LAB 08: deduplication key
  device_id     VARCHAR(64)  NOT NULL,
  source_time   TIMESTAMPTZ  NOT NULL,                 -- when the sensor measured
  receive_time  TIMESTAMPTZ  NOT NULL,                 -- when the backend received it
  temperature_c DOUBLE PRECISION NOT NULL CHECK (temperature_c BETWEEN -90 AND 50),
  door_state    VARCHAR(6)   NOT NULL CHECK (door_state IN ('OPEN', 'CLOSED')),
  is_backfill   BOOLEAN      NOT NULL DEFAULT FALSE    -- LAB 08: delivered late from the buffer
);
CREATE INDEX IF NOT EXISTS idx_measurements_device_time ON measurements (device_id, source_time DESC);

CREATE TABLE IF NOT EXISTS device_state (
  device_id        VARCHAR(64) PRIMARY KEY,
  status           VARCHAR(32) NOT NULL,
  last_temp_c      DOUBLE PRECISION,
  last_valid_at    TIMESTAMPTZ,
  door_state       VARCHAR(6),
  door_opened_at   TIMESTAMPTZ,
  valid_count      INTEGER NOT NULL DEFAULT 0,
  high_streak      INTEGER NOT NULL DEFAULT 0,
  last_high_at     TIMESTAMPTZ,
  recovery_streak  INTEGER NOT NULL DEFAULT 0,
  same_temp_streak INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS alerts (
  id         SERIAL PRIMARY KEY,
  device_id  VARCHAR(64)  NOT NULL,
  alert_type VARCHAR(32)  NOT NULL,
  severity   VARCHAR(8)   NOT NULL,
  status     VARCHAR(6)   NOT NULL CHECK (status IN ('ACTIVE', 'CLOSED')),
  started_at TIMESTAMPTZ  NOT NULL,
  ended_at   TIMESTAMPTZ,
  message    VARCHAR(512) NOT NULL
);
-- Rule 5: at most one ACTIVE alert of each type per device, enforced by the database
CREATE UNIQUE INDEX IF NOT EXISTS uq_alerts_one_active
  ON alerts (device_id, alert_type) WHERE status = 'ACTIVE';

CREATE TABLE IF NOT EXISTS rejected_messages (
  id          SERIAL PRIMARY KEY,
  device_id   VARCHAR(64),
  message_id  VARCHAR(128),
  reason      VARCHAR(32)  NOT NULL,
  detail      VARCHAR(512) NOT NULL,
  raw_payload TEXT         NOT NULL,
  received_at TIMESTAMPTZ  NOT NULL
);
