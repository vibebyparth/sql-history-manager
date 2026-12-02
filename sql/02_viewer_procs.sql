/* Run AFTER DdlHistory.sql, in the same database. Safe to re-run. */

-- normalise ObjectType written by the baseline step so filters work
UPDATE audit.DdlHistory SET ObjectType = CASE
    WHEN ObjectType = 'SQL_STORED_PROCEDURE' THEN 'PROCEDURE'
    WHEN ObjectType = 'USER_TABLE'           THEN 'TABLE'
    WHEN ObjectType IN ('SQL_SCALAR_FUNCTION','SQL_INLINE_TABLE_VALUED_FUNCTION','SQL_TABLE_VALUED_FUNCTION') THEN 'FUNCTION'
    WHEN ObjectType = 'SQL_TRIGGER'          THEN 'TRIGGER'
    ELSE ObjectType END
WHERE ObjectType LIKE 'SQL[_]%' OR ObjectType = 'USER_TABLE';
GO

-- One row per object (latest state)
CREATE OR ALTER PROCEDURE audit.usp_ListObjects
    @Search        NVARCHAR(200) = NULL,
    @ObjectType    NVARCHAR(60)  = NULL,
    @Top           INT           = 300,
    @SearchContent BIT           = 0
AS
BEGIN
    SET NOCOUNT ON;
    ;WITH l AS (
        SELECT h.HistoryId, h.SchemaName, h.ObjectName, h.ObjectType,
               h.VersionNo, h.EventTime, h.LoginName, h.EventType,
               ROW_NUMBER() OVER (PARTITION BY h.SchemaName, h.ObjectName ORDER BY h.VersionNo DESC) AS rn,
               COUNT(*)     OVER (PARTITION BY h.SchemaName, h.ObjectName)                           AS ChangeCount
        FROM audit.DdlHistory h
        WHERE h.ObjectName IS NOT NULL
    )
    SELECT TOP (@Top)
           l.SchemaName, l.ObjectName, l.ObjectType,
           l.VersionNo   AS LatestVersion,
           l.ChangeCount,
           l.EventTime   AS LastChanged,
           l.LoginName   AS LastLogin,
           CAST(CASE WHEN l.EventType LIKE 'DROP[_]%' THEN 1 ELSE 0 END AS BIT) AS IsDropped
    FROM l
    WHERE l.rn = 1
      AND (
            @Search IS NULL
            OR l.ObjectName LIKE '%' + @Search + '%'
            OR l.SchemaName LIKE '%' + @Search + '%'
            OR (@SearchContent = 1 AND EXISTS (
                SELECT 1 FROM audit.DdlHistory h2
                WHERE h2.HistoryId = l.HistoryId
                  AND (h2.ObjectDefinition LIKE '%' + @Search + '%' OR h2.CommandText LIKE '%' + @Search + '%')
            ))
          )
      AND (@ObjectType IS NULL OR l.ObjectType = @ObjectType)
    ORDER BY l.EventTime DESC;
END
GO

-- Commit-log style timeline of one object (no big text columns)
CREATE OR ALTER PROCEDURE audit.usp_GetTimeline
    @SchemaName SYSNAME = NULL,
    @ObjectName SYSNAME
AS
BEGIN
    SET NOCOUNT ON;
    SELECT HistoryId, VersionNo, EventTime, EventType, SchemaName, ObjectName, ObjectType,
           LoginName, HostName, AppName
    FROM audit.DdlHistory
    WHERE ObjectName = @ObjectName
      AND (
            ((@SchemaName IS NULL OR @SchemaName = N'') AND (SchemaName IS NULL OR SchemaName = N''))
            OR SchemaName = @SchemaName
          )
    ORDER BY VersionNo DESC;
END
GO

-- Global activity feed for the whole DB
CREATE OR ALTER PROCEDURE audit.usp_GetActivity
    @Top           INT           = 100,
    @LoginName     SYSNAME       = NULL,
    @ObjectType    NVARCHAR(60)  = NULL,
    @Search        NVARCHAR(200) = NULL,
    @From          DATETIME2     = NULL,
    @To            DATETIME2     = NULL,
    @SearchContent BIT           = 0
AS
BEGIN
    SET NOCOUNT ON;
    SELECT TOP (@Top)
           HistoryId, VersionNo, EventTime, EventType, SchemaName, ObjectName, ObjectType,
           LoginName, HostName, AppName
    FROM audit.DdlHistory
    WHERE (@LoginName  IS NULL OR LoginName  = @LoginName)
      AND (@ObjectType IS NULL OR ObjectType = @ObjectType)
      AND (
            @Search IS NULL
            OR ObjectName LIKE '%' + @Search + '%'
            OR (@SearchContent = 1 AND (SchemaName LIKE '%' + @Search + '%' OR ObjectDefinition LIKE '%' + @Search + '%' OR CommandText LIKE '%' + @Search + '%'))
          )
      AND (@From       IS NULL OR EventTime >= @From)
      AND (@To         IS NULL OR EventTime <  @To)
    ORDER BY HistoryId DESC;
END
GO

-- Full entry + pointer to previous version (for diff vs previous)
CREATE OR ALTER PROCEDURE audit.usp_GetEntry
    @HistoryId BIGINT
AS
BEGIN
    SET NOCOUNT ON;
    SELECT h.HistoryId, h.EventTime, h.EventType, h.DatabaseName, h.SchemaName, h.ObjectName,
           h.ObjectType, h.VersionNo, h.LoginName, h.HostName, h.AppName,
           h.CommandText, h.ObjectDefinition,
           p.HistoryId AS PrevHistoryId
    FROM audit.DdlHistory h
    OUTER APPLY (SELECT TOP (1) x.HistoryId
                 FROM audit.DdlHistory x
                 WHERE x.SchemaName = h.SchemaName AND x.ObjectName = h.ObjectName
                   AND x.VersionNo < h.VersionNo
                 ORDER BY x.VersionNo DESC) p
    WHERE h.HistoryId = @HistoryId;
END
GO

-- Distinct authors for the filter dropdown
CREATE OR ALTER PROCEDURE audit.usp_GetLogins
AS
BEGIN
    SET NOCOUNT ON;
    SELECT DISTINCT LoginName FROM audit.DdlHistory WHERE LoginName IS NOT NULL ORDER BY LoginName;
END
GO

-- Enable DML (UPDATE/DELETE) tracking trigger on a user table
CREATE OR ALTER PROCEDURE audit.usp_EnableDataTracking
    @SchemaName SYSNAME,
    @TableName  SYSNAME
AS
BEGIN
    SET NOCOUNT ON;
    IF @SchemaName = N'audit'
        RAISERROR('Cannot track tables in audit schema.', 16, 1);

    DECLARE @oid INT = OBJECT_ID(QUOTENAME(@SchemaName) + N'.' + QUOTENAME(@TableName), N'U');
    IF @oid IS NULL
        RAISERROR('Table %s.%s not found.', 16, 1, @SchemaName, @TableName);

    DECLARE @trigName SYSNAME = N'trg_AuditData_' + CAST(@oid AS NVARCHAR(20));
    DECLARE @dCols NVARCHAR(MAX);
    DECLARE @iCols NVARCHAR(MAX);

    SELECT
        @dCols = STRING_AGG(CAST(N'd.' + QUOTENAME(c.name) AS NVARCHAR(MAX)), N', ') WITHIN GROUP (ORDER BY c.column_id),
        @iCols = STRING_AGG(CAST(N'i.' + QUOTENAME(c.name) AS NVARCHAR(MAX)), N', ') WITHIN GROUP (ORDER BY c.column_id)
    FROM sys.columns c
    JOIN sys.types t ON t.user_type_id = c.user_type_id
    WHERE c.object_id = @oid
      AND t.name NOT IN (N'text', N'ntext', N'image');

    IF @dCols IS NULL
        RAISERROR('No supported columns found on %s.%s.', 16, 1, @SchemaName, @TableName);

    DECLARE @pkCols NVARCHAR(MAX);
    DECLARE @pkJoin NVARCHAR(MAX);

    SELECT
        @pkCols = STRING_AGG(CAST(N'd.' + QUOTENAME(c.name) AS NVARCHAR(MAX)), N', ') WITHIN GROUP (ORDER BY ic.key_ordinal),
        @pkJoin = STRING_AGG(CAST(N'i.' + QUOTENAME(c.name) + N' = d.' + QUOTENAME(c.name) AS NVARCHAR(MAX)), N' AND ') WITHIN GROUP (ORDER BY ic.key_ordinal)
    FROM sys.indexes ix
    JOIN sys.index_columns ic ON ic.object_id = ix.object_id AND ic.index_id = ix.index_id
    JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
    WHERE ix.object_id = @oid AND ix.is_primary_key = 1;

    DECLARE @pkExpr NVARCHAR(MAX) = CASE
        WHEN @pkCols IS NOT NULL THEN N'(SELECT ' + @pkCols + N' FOR JSON PATH, INCLUDE_NULL_VALUES, WITHOUT_ARRAY_WRAPPER)'
        ELSE N'NULL'
    END;

    DECLARE @ctePart NVARCHAR(MAX);
    DECLARE @joinPart NVARCHAR(MAX);
    IF @pkJoin IS NOT NULL
    BEGIN
        SET @ctePart = N'';
        SET @joinPart = N'FROM deleted d LEFT JOIN inserted i ON ' + @pkJoin;
    END
    ELSE
    BEGIN
        SET @ctePart = N';WITH d AS (SELECT *, ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS __audit_rn_9f3a FROM deleted), i AS (SELECT *, ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS __audit_rn_9f3a FROM inserted) ';
        SET @joinPart = N'FROM d LEFT JOIN i ON i.__audit_rn_9f3a = d.__audit_rn_9f3a';
    END

    DECLARE @sql NVARCHAR(MAX) = N'
CREATE OR ALTER TRIGGER ' + QUOTENAME(@SchemaName) + N'.' + QUOTENAME(@trigName) + N'
ON ' + QUOTENAME(@SchemaName) + N'.' + QUOTENAME(@TableName) + N'
AFTER UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM deleted) RETURN;
    IF OBJECT_ID(''audit.IgnoredSources'', ''U'') IS NOT NULL
       AND EXISTS (
           SELECT 1 FROM audit.IgnoredSources
           WHERE (RuleType = N''LOGIN'' AND ORIGINAL_LOGIN() LIKE Pattern)
              OR (RuleType = N''APP''   AND APP_NAME()       LIKE Pattern)
              OR (RuleType = N''HOST''  AND HOST_NAME()      LIKE Pattern)
       )
        RETURN;
    BEGIN TRY
        DECLARE @BatchId UNIQUEIDENTIFIER = NEWID();
        DECLARE @Op NVARCHAR(10) = CASE WHEN EXISTS (SELECT 1 FROM inserted) THEN N''UPDATE'' ELSE N''DELETE'' END;
        ' + @ctePart + N'
        INSERT INTO audit.DataHistory
            (BatchId, Operation, SchemaName, TableName, PrimaryKeyJson, OldRowJson, NewRowJson, LoginName, HostName, AppName)
        SELECT
            @BatchId,
            @Op,
            N''' + REPLACE(@SchemaName, N'''', N'''''') + N''',
            N''' + REPLACE(@TableName, N'''', N'''''') + N''',
            ' + @pkExpr + N',
            (SELECT ' + @dCols + N' FOR JSON PATH, INCLUDE_NULL_VALUES, WITHOUT_ARRAY_WRAPPER),
            CASE WHEN @Op = N''UPDATE'' THEN (SELECT ' + @iCols + N' FOR JSON PATH, INCLUDE_NULL_VALUES, WITHOUT_ARRAY_WRAPPER) ELSE NULL END,
            ORIGINAL_LOGIN(),
            HOST_NAME(),
            APP_NAME()
        ' + @joinPart + N';
    END TRY
    BEGIN CATCH
        -- never block user DML if audit logging fails
    END CATCH
END';

    EXEC sp_executesql @sql;
END
GO

-- Disable DML tracking trigger on a user table
CREATE OR ALTER PROCEDURE audit.usp_DisableDataTracking
    @SchemaName SYSNAME,
    @TableName  SYSNAME
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @oid INT = OBJECT_ID(QUOTENAME(@SchemaName) + N'.' + QUOTENAME(@TableName), N'U');
    IF @oid IS NULL RETURN;
    DECLARE @trigName SYSNAME = N'trg_AuditData_' + CAST(@oid AS NVARCHAR(20));
    DECLARE @fullTrig NVARCHAR(512) = QUOTENAME(@SchemaName) + N'.' + QUOTENAME(@trigName);
    IF OBJECT_ID(@fullTrig, N'TR') IS NOT NULL
    BEGIN
        DECLARE @sql NVARCHAR(MAX) = N'DROP TRIGGER ' + @fullTrig + N';';
        EXEC sp_executesql @sql;
    END
END
GO

-- List all user tables with data tracking status and history count
CREATE OR ALTER PROCEDURE audit.usp_ListTrackedTables
AS
BEGIN
    SET NOCOUNT ON;
    SELECT
        s.name AS SchemaName,
        t.name AS TableName,
        CAST(CASE WHEN tr.object_id IS NOT NULL AND tr.is_disabled = 0 THEN 1 ELSE 0 END AS BIT) AS IsTracked,
        CAST(CASE WHEN pk.object_id IS NOT NULL THEN 1 ELSE 0 END AS BIT) AS HasPrimaryKey,
        ISNULL(h.HistoryCount, 0) AS HistoryCount
    FROM sys.tables t
    JOIN sys.schemas s ON s.schema_id = t.schema_id
    LEFT JOIN sys.triggers tr
        ON tr.parent_id = t.object_id
       AND tr.name = N'trg_AuditData_' + CAST(t.object_id AS NVARCHAR(20))
    LEFT JOIN sys.indexes pk
        ON pk.object_id = t.object_id
       AND pk.is_primary_key = 1
    OUTER APPLY (
        SELECT COUNT(*) AS HistoryCount
        FROM audit.DataHistory dh
        WHERE dh.SchemaName = s.name AND dh.TableName = t.name
    ) h
    WHERE t.is_ms_shipped = 0
      AND s.name <> N'audit'
    ORDER BY s.name, t.name;
END
GO

-- Query data change history
CREATE OR ALTER PROCEDURE audit.usp_GetDataHistory
    @SchemaName   SYSNAME       = NULL,
    @TableName    SYSNAME       = NULL,
    @Operation    NVARCHAR(10)  = NULL,
    @LoginName    SYSNAME       = NULL,
    @Search       NVARCHAR(200) = NULL,
    @ShowReverted BIT           = 1,
    @Top          INT           = 200
AS
BEGIN
    SET NOCOUNT ON;
    SELECT TOP (@Top)
        DataHistoryId,
        CAST(BatchId AS NVARCHAR(36)) AS BatchId,
        EventTime,
        Operation,
        SchemaName,
        TableName,
        PrimaryKeyJson,
        OldRowJson,
        NewRowJson,
        LoginName,
        HostName,
        AppName,
        IsReverted,
        RevertedAt,
        RevertedBy
    FROM audit.DataHistory
    WHERE (@SchemaName IS NULL OR SchemaName = @SchemaName)
      AND (@TableName  IS NULL OR TableName  = @TableName)
      AND (@Operation  IS NULL OR Operation  = @Operation)
      AND (@LoginName  IS NULL OR LoginName  = @LoginName)
      AND (@ShowReverted = 1 OR IsReverted = 0)
      AND (
            @Search IS NULL
            OR TableName LIKE N'%' + @Search + N'%'
            OR SchemaName LIKE N'%' + @Search + N'%'
            OR OldRowJson LIKE N'%' + @Search + N'%'
            OR NewRowJson LIKE N'%' + @Search + N'%'
            OR PrimaryKeyJson LIKE N'%' + @Search + N'%'
          )
    ORDER BY DataHistoryId DESC;
END
GO

-- Purge old or reverted data history rows
CREATE OR ALTER PROCEDURE audit.usp_PurgeDataHistory
    @OlderThanDays INT = 30,
    @OnlyReverted  BIT = 1
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @Cutoff DATETIME2(3) = DATEADD(DAY, -@OlderThanDays, SYSDATETIME());
    DELETE FROM audit.DataHistory
    WHERE (@OnlyReverted = 0 OR IsReverted = 1)
      AND (@OlderThanDays <= 0 OR EventTime < @Cutoff);
    SELECT @@ROWCOUNT AS DeletedCount;
END
GO

-- Refresh all currently active data-tracking triggers so trigger template updates take effect
CREATE OR ALTER PROCEDURE audit.usp_RefreshDataTracking
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @s SYSNAME, @t SYSNAME;
    DECLARE cur CURSOR LOCAL FAST_FORWARD FOR
        SELECT s.name, t.name
        FROM sys.tables t
        JOIN sys.schemas s ON s.schema_id = t.schema_id
        JOIN sys.triggers tr
            ON tr.parent_id = t.object_id
           AND tr.name = N'trg_AuditData_' + CAST(t.object_id AS NVARCHAR(20))
           AND tr.is_disabled = 0;
    OPEN cur;
    FETCH NEXT FROM cur INTO @s, @t;
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC audit.usp_EnableDataTracking @SchemaName = @s, @TableName = @t;
        FETCH NEXT FROM cur INTO @s, @t;
    END
    CLOSE cur;
    DEALLOCATE cur;
END
GO

EXEC audit.usp_RefreshDataTracking;
GO

DELETE FROM audit.DdlHistory
WHERE ObjectType = N'TRIGGER' AND ObjectName LIKE N'trg_AuditData_%';
GO
