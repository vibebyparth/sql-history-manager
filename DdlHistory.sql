/* =====================================================================
   DDL HISTORY TOOL - SQL Server (2017+)
   Run in EACH database you want tracked. Safe to re-run.
   Tracks: procedures, functions, views, triggers, tables, indexes
   ===================================================================== */

-- 1. SCHEMA ----------------------------------------------------------
IF SCHEMA_ID('audit') IS NULL EXEC('CREATE SCHEMA audit');
GO

-- 2. HISTORY TABLE ---------------------------------------------------
IF OBJECT_ID('audit.DdlHistory') IS NULL
BEGIN
    CREATE TABLE audit.DdlHistory (
        HistoryId        BIGINT IDENTITY(1,1) CONSTRAINT PK_DdlHistory PRIMARY KEY,
        EventTime        DATETIME2(3)   NOT NULL CONSTRAINT DF_DdlHistory_Time DEFAULT SYSDATETIME(),
        EventType        NVARCHAR(128)  NOT NULL,
        DatabaseName     SYSNAME        NULL,
        SchemaName       SYSNAME        NULL,
        ObjectName       SYSNAME        NULL,
        ObjectType       NVARCHAR(60)   NULL,
        VersionNo        INT            NOT NULL,
        LoginName        SYSNAME        NULL,
        HostName         NVARCHAR(128)  NULL,
        AppName          NVARCHAR(256)  NULL,
        CommandText      NVARCHAR(MAX)  NULL,   -- exact T-SQL that was executed
        ObjectDefinition NVARCHAR(MAX)  NULL,   -- proc/view/func text OR table column snapshot
        EventXml         XML            NULL
    );
    CREATE INDEX IX_DdlHistory_Object ON audit.DdlHistory (SchemaName, ObjectName, VersionNo);
    CREATE INDEX IX_DdlHistory_Time   ON audit.DdlHistory (EventTime DESC);
END
GO

-- 2b. IGNORED SOURCES (skip DDL & DML history by AppName, LoginName, or HostName) --
IF OBJECT_ID('audit.IgnoredSources') IS NULL
BEGIN
    CREATE TABLE audit.IgnoredSources (
        RuleType  NVARCHAR(20)  NOT NULL,
        Pattern   NVARCHAR(128) NOT NULL,
        CreatedAt DATETIME2(3)  NOT NULL CONSTRAINT DF_IgnoredSources_Time DEFAULT SYSDATETIME(),
        CONSTRAINT PK_IgnoredSources PRIMARY KEY (RuleType, Pattern),
        CONSTRAINT CK_IgnoredSources_Type CHECK (RuleType IN (N'APP', N'LOGIN', N'HOST'))
    );
    IF OBJECT_ID('audit.IgnoredLogins', 'U') IS NOT NULL
    BEGIN
        INSERT INTO audit.IgnoredSources (RuleType, Pattern)
        SELECT N'LOGIN', LoginName FROM audit.IgnoredLogins;
    END
END
GO

-- 3. TABLE COLUMN SNAPSHOT FUNCTION ----------------------------------
CREATE OR ALTER FUNCTION audit.fn_TableDef (@SchemaName SYSNAME, @TableName SYSNAME)
RETURNS NVARCHAR(MAX)
AS
BEGIN
    DECLARE @def NVARCHAR(MAX);
    DECLARE @oid INT = OBJECT_ID(QUOTENAME(@SchemaName) + '.' + QUOTENAME(@TableName));
    IF @oid IS NULL RETURN NULL;

    SELECT @def = STRING_AGG(CAST(
            QUOTENAME(c.name) + ' ' + TYPE_NAME(c.user_type_id)
          + CASE
                WHEN TYPE_NAME(c.user_type_id) IN ('varchar','nvarchar','char','nchar','varbinary','binary')
                    THEN '(' + CASE WHEN c.max_length = -1 THEN 'MAX'
                                    ELSE CAST(CASE WHEN TYPE_NAME(c.user_type_id) IN ('nvarchar','nchar')
                                                   THEN c.max_length / 2 ELSE c.max_length END AS VARCHAR(10)) END + ')'
                WHEN TYPE_NAME(c.user_type_id) IN ('decimal','numeric')
                    THEN '(' + CAST(c.precision AS VARCHAR(5)) + ',' + CAST(c.scale AS VARCHAR(5)) + ')'
                ELSE ''
            END
          + CASE WHEN c.is_identity = 1 THEN ' IDENTITY' ELSE '' END
          + CASE WHEN c.is_nullable = 1 THEN ' NULL' ELSE ' NOT NULL' END
          + ISNULL(' DEFAULT ' + dc.definition, '')
        AS NVARCHAR(MAX)), CHAR(13) + CHAR(10)) WITHIN GROUP (ORDER BY c.column_id)
    FROM sys.columns c
    LEFT JOIN sys.default_constraints dc ON dc.object_id = c.default_object_id
    WHERE c.object_id = @oid;

    RETURN @def;
END
GO

-- 4. DDL TRIGGER (captures every change) -----------------------------
CREATE OR ALTER TRIGGER trg_DdlHistory
ON DATABASE
FOR  CREATE_PROCEDURE, ALTER_PROCEDURE, DROP_PROCEDURE,
     CREATE_FUNCTION,  ALTER_FUNCTION,  DROP_FUNCTION,
     CREATE_VIEW,      ALTER_VIEW,      DROP_VIEW,
     CREATE_TRIGGER,   ALTER_TRIGGER,   DROP_TRIGGER,
     CREATE_TABLE,     ALTER_TABLE,     DROP_TABLE,
     CREATE_INDEX,     ALTER_INDEX,     DROP_INDEX,
     RENAME
AS
BEGIN
    SET NOCOUNT ON;
    BEGIN TRY
        DECLARE @e XML = EVENTDATA();
        DECLARE @type   NVARCHAR(128) = @e.value('(/EVENT_INSTANCE/EventType)[1]',  'NVARCHAR(128)');
        DECLARE @schema SYSNAME       = @e.value('(/EVENT_INSTANCE/SchemaName)[1]', 'SYSNAME');
        DECLARE @obj    SYSNAME       = @e.value('(/EVENT_INSTANCE/ObjectName)[1]', 'SYSNAME');
        DECLARE @otype  NVARCHAR(60)  = @e.value('(/EVENT_INSTANCE/ObjectType)[1]', 'NVARCHAR(60)');
        DECLARE @cmd    NVARCHAR(MAX) = @e.value('(/EVENT_INSTANCE/TSQLCommand/CommandText)[1]', 'NVARCHAR(MAX)');

        -- index events: track against the parent table
        IF @type LIKE '%_INDEX'
        BEGIN
            SET @obj   = @e.value('(/EVENT_INSTANCE/TargetObjectName)[1]', 'SYSNAME');
            SET @otype = 'TABLE';
        END

        IF @schema = 'audit' RETURN;  -- never log ourselves
        IF @otype = 'TRIGGER' AND @obj LIKE N'trg_AuditData_%' RETURN;  -- never log internal data-tracking triggers
        IF OBJECT_ID('audit.IgnoredSources', 'U') IS NOT NULL
           AND EXISTS (
               SELECT 1 FROM audit.IgnoredSources
               WHERE (RuleType = N'LOGIN' AND ORIGINAL_LOGIN() LIKE Pattern)
                  OR (RuleType = N'APP'   AND APP_NAME()       LIKE Pattern)
                  OR (RuleType = N'HOST'  AND HOST_NAME()      LIKE Pattern)
           )
            RETURN;

        DECLARE @def NVARCHAR(MAX) = NULL;
        IF @otype = 'TABLE'
        BEGIN
            DECLARE @defObj SYSNAME = CASE
                WHEN @type = 'RENAME' THEN COALESCE(NULLIF(@e.value('(/EVENT_INSTANCE/NewObjectName)[1]', 'SYSNAME'), ''), @obj)
                ELSE @obj
            END;
            SET @def = audit.fn_TableDef(@schema, @defObj);
        END
        ELSE IF @type NOT LIKE 'DROP_%'
            SET @def = @cmd;

        DECLARE @ver INT = ISNULL((SELECT MAX(VersionNo) FROM audit.DdlHistory WITH (UPDLOCK, HOLDLOCK)
                                   WHERE SchemaName = @schema AND ObjectName = @obj), 0) + 1;

        INSERT audit.DdlHistory
            (EventType, DatabaseName, SchemaName, ObjectName, ObjectType, VersionNo,
             LoginName, HostName, AppName, CommandText, ObjectDefinition, EventXml)
        VALUES
            (@type, DB_NAME(), @schema, @obj, @otype, @ver,
             ORIGINAL_LOGIN(), HOST_NAME(), APP_NAME(), @cmd, @def, @e);

        -- Keep DML data-history triggers in sync on table create/alter
        IF @otype = 'TABLE' AND OBJECT_ID('audit.usp_EnableDataTracking', 'P') IS NOT NULL
        BEGIN
            IF @type = 'CREATE_TABLE'
            BEGIN
                EXEC audit.usp_EnableDataTracking @SchemaName = @schema, @TableName = @obj;
            END
            ELSE IF @type = 'ALTER_TABLE'
            BEGIN
                DECLARE @tOid INT = OBJECT_ID(QUOTENAME(@schema) + '.' + QUOTENAME(@obj), 'U');
                IF @tOid IS NOT NULL AND EXISTS (
                    SELECT 1 FROM sys.triggers
                    WHERE parent_id = @tOid
                      AND name = N'trg_AuditData_' + CAST(@tOid AS NVARCHAR(20))
                )
                BEGIN
                    EXEC audit.usp_EnableDataTracking @SchemaName = @schema, @TableName = @obj;
                END
            END
        END
    END TRY
    BEGIN CATCH
        -- never block a deploy because logging failed
    END CATCH
END
GO

-- 5. BASELINE (v1 of everything that already exists) -----------------
INSERT audit.DdlHistory
    (EventType, DatabaseName, SchemaName, ObjectName, ObjectType, VersionNo,
     LoginName, CommandText, ObjectDefinition)
SELECT 'BASELINE', DB_NAME(), SCHEMA_NAME(o.schema_id), o.name, o.type_desc, 1,
       ORIGINAL_LOGIN(), m.definition, m.definition
FROM sys.objects o
JOIN sys.sql_modules m ON m.object_id = o.object_id
WHERE o.is_ms_shipped = 0
  AND SCHEMA_NAME(o.schema_id) <> 'audit'
  AND NOT EXISTS (SELECT 1 FROM audit.DdlHistory h
                  WHERE h.SchemaName = SCHEMA_NAME(o.schema_id) AND h.ObjectName = o.name);

INSERT audit.DdlHistory
    (EventType, DatabaseName, SchemaName, ObjectName, ObjectType, VersionNo,
     LoginName, CommandText, ObjectDefinition)
SELECT 'BASELINE', DB_NAME(), SCHEMA_NAME(t.schema_id), t.name, 'TABLE', 1,
       ORIGINAL_LOGIN(), NULL, audit.fn_TableDef(SCHEMA_NAME(t.schema_id), t.name)
FROM sys.tables t
WHERE t.is_ms_shipped = 0
  AND SCHEMA_NAME(t.schema_id) <> 'audit'
  AND NOT EXISTS (SELECT 1 FROM audit.DdlHistory h
                  WHERE h.SchemaName = SCHEMA_NAME(t.schema_id) AND h.ObjectName = t.name);
GO

-- 6. QUERY HELPERS ---------------------------------------------------
-- List all versions of an object
CREATE OR ALTER PROCEDURE audit.usp_GetHistory
    @ObjectName SYSNAME,
    @SchemaName SYSNAME = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SELECT HistoryId, VersionNo, EventTime, EventType, SchemaName, ObjectName,
           ObjectType, LoginName, HostName, AppName
    FROM audit.DdlHistory
    WHERE ObjectName = @ObjectName
      AND (@SchemaName IS NULL OR SchemaName = @SchemaName)
    ORDER BY VersionNo DESC;
END
GO

-- Get one version's full text (NULL @VersionNo = latest)
CREATE OR ALTER PROCEDURE audit.usp_GetVersion
    @ObjectName SYSNAME,
    @VersionNo  INT = NULL,
    @SchemaName SYSNAME = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SELECT TOP (1) VersionNo, EventTime, EventType, LoginName, CommandText, ObjectDefinition
    FROM audit.DdlHistory
    WHERE ObjectName = @ObjectName
      AND (@SchemaName IS NULL OR SchemaName = @SchemaName)
      AND (@VersionNo  IS NULL OR VersionNo  = @VersionNo)
    ORDER BY VersionNo DESC;
END
GO

-- Side-by-side two versions (paste into any diff tool)
CREATE OR ALTER PROCEDURE audit.usp_Compare
    @ObjectName SYSNAME,
    @VersionA   INT,
    @VersionB   INT,
    @SchemaName SYSNAME = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SELECT a.ObjectName,
           a.VersionNo AS VersionA, a.EventTime AS TimeA, a.LoginName AS LoginA, a.ObjectDefinition AS DefinitionA,
           b.VersionNo AS VersionB, b.EventTime AS TimeB, b.LoginName AS LoginB, b.ObjectDefinition AS DefinitionB
    FROM audit.DdlHistory a
    JOIN audit.DdlHistory b
      ON b.ObjectName = a.ObjectName AND b.SchemaName = a.SchemaName
    WHERE a.ObjectName = @ObjectName AND a.VersionNo = @VersionA AND b.VersionNo = @VersionB
      AND (@SchemaName IS NULL OR a.SchemaName = @SchemaName);
END
GO

-- Recent changes across the DB
CREATE OR ALTER VIEW audit.vw_RecentChanges
AS
SELECT TOP (500) EventTime, EventType, SchemaName, ObjectName, ObjectType,
       VersionNo, LoginName, HostName, AppName
FROM audit.DdlHistory
ORDER BY HistoryId DESC;
GO

-- 7. DATA HISTORY TABLE (DML UPDATE / DELETE) -------------------------
IF OBJECT_ID('audit.DataHistory') IS NULL
BEGIN
    CREATE TABLE audit.DataHistory (
        DataHistoryId  BIGINT IDENTITY(1,1) CONSTRAINT PK_DataHistory PRIMARY KEY,
        BatchId        UNIQUEIDENTIFIER NOT NULL,
        EventTime      DATETIME2(3)   NOT NULL CONSTRAINT DF_DataHistory_Time DEFAULT SYSDATETIME(),
        Operation      NVARCHAR(10)   NOT NULL,
        SchemaName     SYSNAME        NOT NULL,
        TableName      SYSNAME        NOT NULL,
        PrimaryKeyJson NVARCHAR(MAX)  NULL,
        OldRowJson     NVARCHAR(MAX)  NULL,
        NewRowJson     NVARCHAR(MAX)  NULL,
        LoginName      SYSNAME        NULL,
        HostName       NVARCHAR(128)  NULL,
        AppName        NVARCHAR(256)  NULL,
        IsReverted     BIT            NOT NULL CONSTRAINT DF_DataHistory_IsReverted DEFAULT 0,
        RevertedAt     DATETIME2(3)   NULL,
        RevertedBy     SYSNAME        NULL
    );
    CREATE INDEX IX_DataHistory_Table ON audit.DataHistory (SchemaName, TableName, EventTime DESC);
    CREATE INDEX IX_DataHistory_Batch ON audit.DataHistory (BatchId);
    CREATE INDEX IX_DataHistory_Time  ON audit.DataHistory (EventTime DESC);
END
GO

/* USAGE
   EXEC audit.usp_GetHistory  @ObjectName = 'usp_GetOrders';
   EXEC audit.usp_GetVersion  @ObjectName = 'usp_GetOrders', @VersionNo = 3;
   EXEC audit.usp_Compare     @ObjectName = 'usp_GetOrders', @VersionA = 2, @VersionB = 3;
   SELECT * FROM audit.vw_RecentChanges;

   RESTORE old proc: copy CommandText of wanted version, change CREATE -> ALTER (or CREATE OR ALTER), run it.
   (restoring itself creates a new version - history stays linear)

   DISABLE : DISABLE TRIGGER trg_DdlHistory ON DATABASE;
   ENABLE  : ENABLE  TRIGGER trg_DdlHistory ON DATABASE;
*/
