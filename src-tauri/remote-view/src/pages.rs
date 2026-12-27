//! Pages an agent made, shown in a frame inside the app (ADR-0030).
//!
//! The frame loads them from an address of its own, `page://`, because one
//! shown from the app's address would get the app's rules: no scripts of its
//! own, and no way to its pictures. Nothing is kept here. Whatever a page asks
//! for is passed on to the screen, which gets it from the computer.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, PoisonError};

use serde::Serialize;
use tauri::http::{self, header, HeaderValue, Response, StatusCode};
use tauri::ipc::{InvokeBody, Request};
use tauri::{Emitter, Manager, Runtime, State, UriSchemeContext, UriSchemeResponder};

pub(crate) const SCHEME: &str = "page";

/// A page runs in a frame, and Tauri's key to the app's commands has to stay
/// out of it. On Apple's systems it does, which a page that tried to get out
/// has shown. On Windows and Android it is handed to every frame.
pub(crate) const MAY_BE_SHOWN: bool = cfg!(target_vendor = "apple");

/// What a page may use: itself, and the web. Not the app's own addresses.
const RULES: &str = "default-src page: http://page.localhost https: data: blob: \
    'unsafe-inline' 'unsafe-eval'";

/// A page is waiting for one of its parts, or for itself.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
struct Wanted {
    request: u32,
    /// As it stands in the address, so percent-encoded.
    path: String,
}

type Answer = Box<dyn FnOnce(Response<Vec<u8>>) + Send>;

#[derive(Default)]
pub struct Pages {
    asked: AtomicU32,
    waiting: Mutex<HashMap<u32, Answer>>,
}

impl Pages {
    fn ask(&self, path: &str, answer: impl FnOnce(Response<Vec<u8>>) + Send + 'static) -> Wanted {
        let request = self.asked.fetch_add(1, Ordering::Relaxed);
        self.waiting().insert(request, Box::new(answer));
        Wanted {
            request,
            path: path.to_owned(),
        }
    }

    /// Without a kind there is no such file.
    fn give(&self, request: u32, kind: Option<&str>, bytes: Vec<u8>) {
        let Some(answer) = self.waiting().remove(&request) else {
            return;
        };
        let status = if kind.is_some() {
            StatusCode::OK
        } else {
            StatusCode::NOT_FOUND
        };
        let kind = kind.unwrap_or("text/plain");
        let response = Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, kind)
            .header(header::CONTENT_SECURITY_POLICY, RULES)
            .header(header::CACHE_CONTROL, "no-store")
            .body(bytes);
        let Ok(mut response) = response else { return };
        // A page may show its other parts, but not read them: they are the
        // project's files, and it could send them anywhere. Fonts are only
        // shown to those who may read them.
        if kind.starts_with("font/") {
            let anyone = HeaderValue::from_static("*");
            let headers = response.headers_mut();
            headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, anyone);
        }
        answer(response);
    }

    fn waiting(&self) -> std::sync::MutexGuard<'_, HashMap<u32, Answer>> {
        self.waiting.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Passes on what a frame asks for. `give_page_part` brings the answer.
pub(crate) fn serve<R: Runtime>(
    frame: UriSchemeContext<'_, R>,
    request: http::Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let app = frame.app_handle();
    let answer = move |response| responder.respond(response);
    let wanted = app.state::<Pages>().ask(request.uri().path(), answer);
    let _ = app.emit("page-wants", wanted);
}

#[tauri::command]
pub fn can_show_pages() -> bool {
    MAY_BE_SHOWN
}

/// The screen's answer to `Wanted`. The bytes come as they are, and what they
/// belong to in the headers.
#[tauri::command]
pub fn give_page_part(pages: State<'_, Pages>, part: Request<'_>) -> Result<(), String> {
    let header = |name| {
        part.headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
    };
    let request = header("page-request")
        .and_then(|request| request.parse().ok())
        .ok_or("It does not say what it answers.")?;
    let bytes = match part.body() {
        InvokeBody::Raw(bytes) => bytes.clone(),
        // How bytes arrive when the fast way is not there.
        InvokeBody::Json(list) => {
            serde_json::from_value(list.clone()).map_err(|why| why.to_string())?
        }
    };
    pages.give(request, header("page-kind"), bytes);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn a_page_gets_what_it_asked_for_whatever_comes_first() {
        let pages = Pages::default();
        let (page, page_got) = mpsc::channel();
        let (style, style_got) = mpsc::channel();
        let first = pages.ask("/1/a.html", move |answer| page.send(answer).unwrap());
        let second = pages.ask("/1/a.css", move |answer| style.send(answer).unwrap());
        assert_eq!(second.path, "/1/a.css");

        pages.give(second.request, Some("text/css"), b"p{}".to_vec());
        pages.give(first.request, Some("text/html"), b"<p>".to_vec());
        assert_eq!(style_got.recv().unwrap().body(), b"p{}");
        let answer = page_got.recv().unwrap();
        assert_eq!(answer.body(), b"<p>");
        assert_eq!(answer.headers()[header::CONTENT_TYPE], "text/html");
    }

    #[test]
    fn a_page_is_kept_away_from_the_app() {
        let pages = Pages::default();
        let (page, got) = mpsc::channel();
        let wanted = pages.ask("/1/a.html", move |answer| page.send(answer).unwrap());
        pages.give(wanted.request, Some("text/html"), Vec::new());
        let answer = got.recv().unwrap();
        let rules = answer.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap();
        for own in ["ipc:", "tauri:", "http://ipc.localhost", "*"] {
            assert!(!rules.contains(own), "{own}");
        }
    }

    #[test]
    fn a_page_can_read_fonts_and_nothing_else() {
        for (kind, is_readable) in [
            ("font/woff2", true),
            ("text/javascript; charset=utf-8", false),
            ("application/json; charset=utf-8", false),
            ("text/html; charset=utf-8", false),
        ] {
            let pages = Pages::default();
            let (part, got) = mpsc::channel();
            let wanted = pages.ask("/1/a", move |answer| part.send(answer).unwrap());
            pages.give(wanted.request, Some(kind), Vec::new());
            let answer = got.recv().unwrap();
            let allows = answer
                .headers()
                .contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN);
            assert_eq!(allows, is_readable, "{kind}");
        }
    }

    #[test]
    fn what_is_not_there_is_said_not_to_be() {
        let pages = Pages::default();
        let (page, got) = mpsc::channel();
        let wanted = pages.ask("/1/gone.png", move |answer| page.send(answer).unwrap());
        pages.give(wanted.request, None, Vec::new());
        assert_eq!(got.recv().unwrap().status(), StatusCode::NOT_FOUND);
        pages.give(wanted.request, None, Vec::new()); // twice does no harm
    }
}
