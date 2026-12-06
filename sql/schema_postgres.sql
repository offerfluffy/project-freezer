-- ============================================================================
-- PostgreSQL 16 Schema (local runtime database in Docker Compose)
-- Project: Biological Sample Freezer IoT Monitoring System — Zespol_KIB
-- ============================================================================

CREATE TABLE IF NOT EXISTS measurements (
    id BIGSERIAL PRIMARY KEY,
    message_id VARCHAR(128) NOT NULL UNIQUE,
    device_id VARCHAR(64) NOT NULL,
    source_time TIMESTAMPTZ NOT NULL,
    receive_time TIMESTAMPTZ NOT NULL,
    temperature_c DOUBLE PRECISION NOT NULL CHECK (temperature_c >= -90.0 AND temperature_c <= 50.0),
    door_state VARCHAR(16) NOT NULL CHECK (door_state IN ('OPEN', 'CLOSED')),
    is_valid BOOLEAN NOT NULL DEFAULT TRUE CHECK (is_valid = TRUE),
    is_backfill BOOLEAN NOT NULL DEFAULT FALSE,
    seq_no INTEGER NULL
);

CREATE INDEX IF NOT EXISTS idx_measurements_device_time
    ON measurements (device_id, source_time DESC);

CREATE TABLE IF NOT EXISTS device_state (
    device_id VARCHAR(64) PRIMARY KEY,
    status VARCHAR(48) NOT NULL CHECK (status IN (
        'WAITING_FOR_EVALUATION',
        'NORMAL',
        'HIGH_TEMPERATURE',
        'DOOR_OPEN',
        'NO_DATA'
    )),
    last_temp_c DOUBLE PRECISION NULL,
    door_state VARCHAR(16) NULL CHECK (door_state IS NULL OR door_state IN ('OPEN', 'CLOSED')),
    door_opened_at TIMESTAMPTZ NULL,
    last_valid_at TIMESTAMPTZ NULL,
    last_receive_at TIMESTAMPTZ NULL,
    valid_readings_count INTEGER NOT NULL DEFAULT 0,
    high_temp_streak INTEGER NOT NULL DEFAULT 0,
    last_high_temp_at TIMESTAMPTZ NULL,
    recovery_streak INTEGER NOT NULL DEFAULT 0,
    same_temp_streak INTEGER NOT NULL DEFAULT 0,
    outage_active BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS state_transitions (
    id BIGSERIAL PRIMARY KEY,
    device_id VARCHAR(64) NOT NULL,
    previous_status VARCHAR(48) NOT NULL,
    new_status VARCHAR(48) NOT NULL,
    reason VARCHAR(255) NOT NULL,
    changed_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_state_transitions_device_time
    ON state_transitions (device_id, changed_at DESC);

CREATE TABLE IF NOT EXISTS alerts (
    id BIGSERIAL PRIMARY KEY,
    device_id VARCHAR(64) NOT NULL,
    alert_type VARCHAR(48) NOT NULL CHECK (alert_type IN (
        'HIGH_TEMPERATURE',
        'DOOR_OPEN',
        'NO_DATA',
        'SENSOR_STUCK'
    )),
    severity VARCHAR(16) NOT NULL CHECK (severity IN ('CRITICAL', 'WARNING')),
    status VARCHAR(16) NOT NULL CHECK (status IN ('ACTIVE', 'CLOSED')),
    started_at TIMESTAMPTZ NOT NULL,
    ended_at TIMESTAMPTZ NULL,
    trigger_value VARCHAR(128) NOT NULL,
    message VARCHAR(512) NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);

-- Database-level guarantee: at most 1 ACTIVE alert per (device_id, alert_type)
CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_one_active
    ON alerts (device_id, alert_type)
    WHERE status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_alerts_device_started
    ON alerts (device_id, started_at DESC);

CREATE TABLE IF NOT EXISTS rejected_messages (
    id BIGSERIAL PRIMARY KEY,
    device_id VARCHAR(64) NULL,
    message_id VARCHAR(128) NULL,
    reason_code VARCHAR(64) NOT NULL,
    reason_detail VARCHAR(512) NOT NULL,
    raw_payload TEXT NOT NULL,
    received_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rejected_received
    ON rejected_messages (received_at DESC);
