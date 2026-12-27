//! Following other computers, for the screens in `mobile/src` (ADR-0031).
//!
//! The phone app shows those screens, and so does a window of the desktop
//! app. What they call is here once, because it includes the wall between an
//! agent's page and the app (ADR-0030), which must not differ between them.

pub mod commands;
pub mod pages;

use std::io;
use std::path::Path;

use remote_link::{Following, LinkState, Memory, Screen};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Builder, Emitter, Manager, Wry};

/// The computers this app follows.
pub type Computers = Following<Window>;

/// Tells every window, of which only the one with the screens listens.
#[derive(Clone)]
pub struct Window(AppHandle);

#[derive(Clone, Serialize)]
struct News<T> {
    id: String,
    news: T,
}

impl Screen for Window {
    fn link_changed(&self, computer_id: &str, state: LinkState) {
        self.tell("computer-link", computer_id, state);
    }

    fn message(&self, computer_id: &str, message: Value) {
        self.tell("computer-message", computer_id, message);
    }
}

impl Window {
    fn tell<T: Serialize + Clone>(&self, event: &str, id: &str, news: T) {
        let id = id.to_owned();
        let _ = self.0.emit(event, News { id, news });
    }
}

/// Has to come before the app is built: an address cannot be added later.
pub fn with_pages(builder: Builder<Wry>) -> Builder<Wry> {
    let builder = builder.manage(pages::Pages::default());
    if pages::MAY_BE_SHOWN {
        builder.register_asynchronous_uri_scheme_protocol(pages::SCHEME, pages::serve)
    } else {
        builder
    }
}

/// Has to come before the screens open. Again does nothing.
pub fn prepare(app: &AppHandle, folder: &Path, own_name: String) -> io::Result<()> {
    if app.try_state::<Computers>().is_none() {
        let memory = Memory::in_folder(folder)?;
        app.manage(Computers::new(memory, own_name, Window(app.clone())));
    }
    Ok(())
}
