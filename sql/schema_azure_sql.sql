-- ============================================================================
-- Azure SQL Database T-SQL Schema (Target Cloud DB — Azure for Students)
-- Project: Biological Sample Freezer IoT Monitoring System — Zespol_KIB
-- Security Note: In production, Azure Functions / App Service authenticate via
-- Managed Identity (CREATE USER [<app-identity>] FROM EXTERNAL PROVIDER).
-- ============================================================================

IF OBJECT_ID('dbo.measurements', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.measurements (
        id BIGINT IDENTITY(1,1) PRIMARY KEY,
        message_id NVARCHAR(128) NOT NULL UNIQUE,
        device_id NVARCHAR(64) NOT NULL,
        source_time DATETIME2 NOT NULL,
        receive_time DATETIME2 NOT NULL,
        temperature_c FLOAT NOT NULL CHECK (temperature_c >= -90.0 AND temperature_c <= 50.0),
        door_state NVARCHAR(16) NOT NULL CHECK (door_state IN ('OPEN', 'CLOSED')),
        is_valid BIT NOT NULL DEFAULT 1 CHECK (is_valid = 1),
        is_backfill BIT NOT NULL DEFAULT 0,
        seq_no INT NULL
    );

    CREATE INDEX idx_measurements_device_time
        ON dbo.measurements (device_id, source_time DESC);
END;

IF OBJECT_ID('dbo.device_state', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.device_state (
        device_id NVARCHAR(64) PRIMARY KEY,
        status NVARCHAR(48) NOT NULL CHECK (status IN (
            'WAITING_FOR_EVALUATION',
            'NORMAL',
            'HIGH_TEMPERATURE',
            'DOOR_OPEN',
            'NO_DATA'
        )),
        last_temp_c FLOAT NULL,
        door_state NVARCHAR(16) NULL CHECK (door_state IS NULL OR door_state IN ('OPEN', 'CLOSED')),
        door_opened_at DATETIME2 NULL,
        last_valid_at DATETIME2 NULL,
        last_receive_at DATETIME2 NULL,
        valid_readings_count INT NOT NULL DEFAULT 0,
        high_temp_streak INT NOT NULL DEFAULT 0,
        last_high_temp_at DATETIME2 NULL,
        recovery_streak INT NOT NULL DEFAULT 0,
        same_temp_streak INT NOT NULL DEFAULT 0,
        outage_active BIT NOT NULL DEFAULT 0,
        updated_at DATETIME2 NOT NULL
    );
END;

IF OBJECT_ID('dbo.state_transitions', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.state_transitions (
        id BIGINT IDENTITY(1,1) PRIMARY KEY,
        device_id NVARCHAR(64) NOT NULL,
        previous_status NVARCHAR(48) NOT NULL,
        new_status NVARCHAR(48) NOT NULL,
        reason NVARCHAR(255) NOT NULL,
        changed_at DATETIME2 NOT NULL
    );

    CREATE INDEX idx_state_transitions_device_time
        ON dbo.state_transitions (device_id, changed_at DESC);
END;

IF OBJECT_ID('dbo.alerts', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.alerts (
        id BIGINT IDENTITY(1,1) PRIMARY KEY,
        device_id NVARCHAR(64) NOT NULL,
        alert_type NVARCHAR(48) NOT NULL CHECK (alert_type IN (
            'HIGH_TEMPERATURE',
            'DOOR_OPEN',
            'NO_DATA',
            'SENSOR_STUCK'
        )),
        severity NVARCHAR(16) NOT NULL CHECK (severity IN ('CRITICAL', 'WARNING')),
        status NVARCHAR(16) NOT NULL CHECK (status IN ('ACTIVE', 'CLOSED')),
        started_at DATETIME2 NOT NULL,
        ended_at DATETIME2 NULL,
        trigger_value NVARCHAR(128) NOT NULL,
        message NVARCHAR(512) NOT NULL,
        updated_at DATETIME2 NOT NULL
    );

    -- Filtered unique index: prevents duplicate ACTIVE alerts per (device_id, alert_type)
    CREATE UNIQUE INDEX idx_alerts_one_active
        ON dbo.alerts (device_id, alert_type)
        WHERE status = 'ACTIVE';

    CREATE INDEX idx_alerts_device_started
        ON dbo.alerts (device_id, started_at DESC);
END;

IF OBJECT_ID('dbo.rejected_messages', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.rejected_messages (
        id BIGINT IDENTITY(1,1) PRIMARY KEY,
        device_id NVARCHAR(64) NULL,
        message_id NVARCHAR(128) NULL,
        reason_code NVARCHAR(64) NOT NULL,
        reason_detail NVARCHAR(512) NOT NULL,
        raw_payload NVARCHAR(MAX) NOT NULL,
        received_at DATETIME2 NOT NULL
    );

    CREATE INDEX idx_rejected_received
        ON dbo.rejected_messages (received_at DESC);
END;
