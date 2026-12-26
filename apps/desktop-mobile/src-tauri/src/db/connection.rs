use rusqlite::Connection;
use std::fs;
use std::path::Path;

fn apply_pragmas(connection: &Connection, file_backed: bool) -> Result<(), String> {
    if file_backed {
        connection
            .execute_batch("PRAGMA journal_mode = WAL;")
            .map_err(|error| format!("Failed to enable SQLite WAL mode: {error}"))?;
    }
    connection
        .execute_batch(
            "PRAGMA foreign_keys = ON;
             PRAGMA synchronous = NORMAL;
             PRAGMA busy_timeout = 5000;",
        )
        .map_err(|error| format!("Failed to configure SQLite pragmas: {error}"))?;
    Ok(())
}

/// Open `herta.db` (creating parent directories) with WAL and foreign keys on.
pub fn open_file(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Failed to create database directory {}: {error}", parent.display()))?;
    }
    let connection = Connection::open(path)
        .map_err(|error| format!("Failed to open SQLite database {}: {error}", path.display()))?;
    apply_pragmas(&connection, true)?;
    Ok(connection)
}

/// In-memory connection for unit/integration tests.
#[cfg(test)]
pub fn open_in_memory() -> Result<Connection, String> {
    let connection = Connection::open_in_memory()
        .map_err(|error| format!("Failed to open in-memory SQLite database: {error}"))?;
    apply_pragmas(&connection, false)?;
    Ok(connection)
}
