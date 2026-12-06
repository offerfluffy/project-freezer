-- Azure SQL Database schema — Freezer IoT Monitor (Zespol_KIB). Safe to run on every start.
-- Same tables as schema_postgres.sql, written in T-SQL.

IF OBJECT_ID('dbo.measurements', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.measurements (
    id            INT IDENTITY PRIMARY KEY,
    message_id    NVARCHAR(128) NOT NULL UNIQUE,         -- LAB 08: deduplication key
    device_id     NVARCHAR(64)  NOT NULL,
    source_time   DATETIME2     NOT NULL,                -- when the sensor measured (UTC)
    receive_time  DATETIME2     NOT NULL,                -- when the backend received it (UTC)
    temperature_c FLOAT         NOT NULL CHECK (temperature_c BETWEEN -90 AND 50),
    door_state    NVARCHAR(6)   NOT NULL CHECK (door_state IN ('OPEN', 'CLOSED')),
    is_backfill   BIT           NOT NULL DEFAULT 0       -- LAB 08: delivered late from the buffer
  );
  CREATE INDEX idx_measurements_device_time ON dbo.measurements (device_id, source_time DESC);
END;

IF OBJECT_ID('dbo.device_state', 'U') IS NULL
  CREATE TABLE dbo.device_state (
    device_id        NVARCHAR(64) PRIMARY KEY,
    status           NVARCHAR(32) NOT NULL,
    last_temp_c      FLOAT,
    last_valid_at    DATETIME2,
    door_state       NVARCHAR(6),
    door_opened_at   DATETIME2,
    valid_count      INT NOT NULL DEFAULT 0,
    high_streak      INT NOT NULL DEFAULT 0,
    last_high_at     DATETIME2,
    recovery_streak  INT NOT NULL DEFAULT 0,
    same_temp_streak INT NOT NULL DEFAULT 0
  );

IF OBJECT_ID('dbo.alerts', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.alerts (
    id         INT IDENTITY PRIMARY KEY,
    device_id  NVARCHAR(64)  NOT NULL,
    alert_type NVARCHAR(32)  NOT NULL,
    severity   NVARCHAR(8)   NOT NULL,
    status     NVARCHAR(6)   NOT NULL CHECK (status IN ('ACTIVE', 'CLOSED')),
    started_at DATETIME2     NOT NULL,
    ended_at   DATETIME2,
    message    NVARCHAR(512) NOT NULL
  );
  -- Rule 5: at most one ACTIVE alert of each type per device, enforced by the database
  CREATE UNIQUE INDEX uq_alerts_one_active
    ON dbo.alerts (device_id, alert_type) WHERE status = 'ACTIVE';
END;

IF OBJECT_ID('dbo.rejected_messages', 'U') IS NULL
  CREATE TABLE dbo.rejected_messages (
    id          INT IDENTITY PRIMARY KEY,
    device_id   NVARCHAR(64),
    message_id  NVARCHAR(128),
    reason      NVARCHAR(32)  NOT NULL,
    detail      NVARCHAR(512) NOT NULL,
    raw_payload NVARCHAR(MAX) NOT NULL,
    received_at DATETIME2     NOT NULL
  );
