use rusqlite::Connection;

pub const CURRENT_SCHEMA_VERSION: u32 = 3;
const V1_INITIAL_SQL: &str = include_str!("v1_initial.sql");
const V2_SYNC_CONFLICTS_SQL: &str = include_str!("v2_sync_conflicts.sql");
const V3_WORKSPACE_LAYOUTS_SQL: &str = include_str!("v3_workspace_layouts.sql");

fn read_user_version(connection: &Connection) -> Result<u32, String> {
    let version: i64 = connection
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(|error| format!("Failed to read SQLite user_version: {error}"))?;
    Ok(version.max(0) as u32)
}

/// Run versioned migrations inside one transaction. Idempotent at current version.
pub fn run(connection: &mut Connection) -> Result<(), String> {
    let version = read_user_version(connection)?;
    if version >= CURRENT_SCHEMA_VERSION {
        return Ok(());
    }

    let transaction = connection
        .transaction()
        .map_err(|error| format!("Failed to begin migration transaction: {error}"))?;
    if version < 1 {
        transaction
            .execute_batch(V1_INITIAL_SQL)
            .map_err(|error| format!("Failed to apply v1 initial schema: {error}"))?;
    }
    if version < 2 {
        transaction
            .execute_batch(V2_SYNC_CONFLICTS_SQL)
            .map_err(|error| format!("Failed to apply v2 sync schema: {error}"))?;
    }
    if version < 3 {
        transaction
            .execute_batch(V3_WORKSPACE_LAYOUTS_SQL)
            .map_err(|error| format!("Failed to apply v3 workspace layout schema: {error}"))?;
    }
    transaction
        .execute_batch(&format!("PRAGMA user_version = {CURRENT_SCHEMA_VERSION};"))
        .map_err(|error| format!("Failed to record schema version: {error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("Failed to commit migration transaction: {error}"))?;
    Ok(())
}

pub fn schema_version(connection: &Connection) -> Result<u32, String> {
    read_user_version(connection)
}
