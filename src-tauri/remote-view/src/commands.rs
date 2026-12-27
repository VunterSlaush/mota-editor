//! What the screens can ask for. Thin on purpose: the decisions are in
//! `remote_link`.

use remote_link::KnownComputer;
use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::Computers;

#[derive(Serialize)]
pub struct Named {
    id: String,
    name: String,
}

impl From<KnownComputer> for Named {
    fn from(computer: KnownComputer) -> Self {
        Self {
            id: computer.id(),
            name: computer.name,
        }
    }
}

#[tauri::command]
pub fn computers_known(computers: State<'_, Computers>) -> Vec<Named> {
    computers.known().into_iter().map(Named::from).collect()
}

#[tauri::command]
pub async fn computers_pair(
    computers: State<'_, Computers>,
    code: String,
) -> Result<Named, String> {
    computers.pair(&code).await.map(Named::from)
}

#[tauri::command]
pub async fn computers_follow(computers: State<'_, Computers>, id: String) -> Result<(), String> {
    computers.follow(&id).await
}

#[tauri::command]
pub fn computers_say(computers: State<'_, Computers>, id: String, message: Value) {
    computers.say(&id, message);
}

#[tauri::command]
pub async fn computers_wake(computers: State<'_, Computers>) -> Result<(), String> {
    computers.wake().await;
    Ok(())
}

#[tauri::command]
pub fn computers_forget(computers: State<'_, Computers>, id: String) -> Result<(), String> {
    computers.forget(&id)
}
