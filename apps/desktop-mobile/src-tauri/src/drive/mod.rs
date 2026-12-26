//! Google Drive `appDataFolder` cloud sync (Stage 3C-2).
//!
//! BYOK OAuth 2.0 PKCE, encrypted delta/snapshot transport, auto-compaction and
//! device-local sync metadata. All secrets stay on the device.

pub mod backend;
pub mod client;
pub mod config;
pub mod firebase;
pub mod local_folder;
pub mod oauth;
pub mod orchestrator;
pub mod supabase;

use std::sync::atomic::{AtomicBool, Ordering};

/// Prevents overlapping Drive operations (sync, inspect, OAuth, disconnect).
pub struct DriveSyncState {
    running: AtomicBool,
}

impl DriveSyncState {
    pub fn new() -> Self {
        Self {
            running: AtomicBool::new(false),
        }
    }

    pub fn try_begin(&self) -> Option<DriveSyncGuard<'_>> {
        if self
            .running
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
        {
            Some(DriveSyncGuard { state: self })
        } else {
            None
        }
    }
}

impl Default for DriveSyncState {
    fn default() -> Self {
        Self::new()
    }
}

pub struct DriveSyncGuard<'a> {
    state: &'a DriveSyncState,
}

impl Drop for DriveSyncGuard<'_> {
    fn drop(&mut self) {
        self.state.running.store(false, Ordering::SeqCst);
    }
}

pub const DRIVE_BUSY_ERROR: &str = "Another Google Drive operation is already in progress";

#[cfg(test)]
mod stage3d1_tests;
#[cfg(test)]
mod tests;
