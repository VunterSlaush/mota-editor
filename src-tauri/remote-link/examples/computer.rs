//! Step 1 of ADR-0029: a stand-in for Mota on the computer's side.
//!
//!     cargo run --release -p remote-link --example computer -- <folder>
//!
//! Shows a pairing code (also in `<folder>/pairing.html`, which keeps up with
//! new ones), counts out loud once a second so a gap in the connection can be
//! seen, and answers what it is told. The folder keeps its key and its phones between runs.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use std::{env, fs, io};

use qrcode::render::{svg, unicode};
use qrcode::QrCode;
use remote_link::{
    over_the_internet, Arrival, ComputerEnd, EndpointId, Link, SecretKey, OFFER_LIFETIME,
};
use serde_json::{json, Value};

type Failure = Box<dyn std::error::Error>;

/// Reads the picture again every few seconds, so an open page never shows a
/// code that has been replaced.
const PAGE: &str = r#"<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="5">
<title>Pair your phone</title>
<body style="margin:0;height:100vh;display:grid;place-content:center;justify-items:center;background:#fff;color:#111;font:18px system-ui">
<img src="pairing.svg" width="480" height="480" alt="Pairing code"><p>Scan this with Mota Remote</p>"#;

/// Ids already answered. A phone that lost the answer asks again, and must
/// not have its prompt run twice.
type Answered = Arc<Mutex<HashSet<String>>>;

#[tokio::main]
async fn main() -> Result<(), Failure> {
    let folder = PathBuf::from(
        env::args()
            .nth(1)
            .ok_or("Give a folder to keep the key in.")?,
    );
    fs::create_dir_all(&folder)?;
    let endpoint = over_the_internet(own_key(&folder.join("key"))?).await?;
    endpoint.online().await;

    let phones = folder.join("phones");
    let (computer, mut arrivals) =
        ComputerEnd::listen(endpoint, computer_name(), known_phones(&phones));
    fs::write(folder.join("pairing.html"), PAGE)?;

    let answered = Answered::default();
    let mut code_runs_out = tokio::time::interval(OFFER_LIFETIME - Duration::from_secs(30));
    loop {
        tokio::select! {
            _ = code_runs_out.tick() => show_code(
                &computer.offer_pairing().to_code(),
                &folder.join("pairing.svg"),
            )?,
            arrival = arrivals.next() => match arrival {
                None => return Ok(()),
                // Mota asks its user here.
                Some(Arrival::WantsToPair(request)) => request.accept(),
                Some(Arrival::Phone(link)) => {
                    println!("+ {} connected", link.peer.name);
                    remember_phones(&phones, &computer.paired_phones())?;
                    tokio::spawn(talk(link, answered.clone()));
                }
            },
        }
    }
}

async fn talk(link: Link, answered: Answered) {
    let Link {
        peer,
        mut outbox,
        mut inbox,
        monitor,
    } = link;
    let (answers, mut to_send) = tokio::sync::mpsc::channel::<Value>(16);
    let hearing = tokio::spawn(async move {
        while let Ok(message) = inbox.receive().await {
            if let Some(answer) = answer_to(&message, &answered) {
                let _ = answers.send(answer).await;
            }
        }
    });

    let mut second = tokio::time::interval(Duration::from_secs(1));
    let mut count = 0_u64;
    loop {
        let message = tokio::select! {
            _ = second.tick() => { count += 1; json!({ "type": "tick", "count": count }) }
            Some(answer) = to_send.recv() => answer,
            _ = monitor.closed() => break,
        };
        if count % 15 == 1 && message["type"] == "tick" {
            println!("  {}: {:?}", peer.name, monitor.route());
        }
        if outbox.send(&message).await.is_err() {
            break;
        }
    }
    hearing.abort();
    println!("- {} left after {count} s", peer.name);
}

fn answer_to(message: &Value, answered: &Answered) -> Option<Value> {
    let (id, text) = (message["id"].as_str()?, message["text"].as_str()?);
    let is_new = answered.lock().ok()?.insert(id.to_owned());
    println!("  heard {}: {text}", if is_new { "" } else { "again" });
    let reply = if text.eq_ignore_ascii_case("long") {
        "A long answer, to see how a screenful reads and scrolls. ".repeat(40)
    } else {
        format!("Your computer heard: {text}")
    };
    Some(json!({ "type": "said", "id": id, "reply": reply, "isNew": is_new }))
}

fn show_code(code: &str, picture: &Path) -> Result<(), Failure> {
    let qr = QrCode::new(code).map_err(|why| why.to_string())?;
    fs::write(
        picture,
        qr.render::<svg::Color>().min_dimensions(480, 480).build(),
    )?;
    println!("{}", qr.render::<unicode::Dense1x2>().build());
    println!(
        "{code}\nWorks once, for five minutes. Also in {}",
        picture.display()
    );
    Ok(())
}

fn own_key(file: &Path) -> Result<SecretKey, Failure> {
    if let Ok(saved) = fs::read_to_string(file) {
        return Ok(saved.trim().parse()?);
    }
    let key = SecretKey::generate();
    write_private(
        file,
        &key.to_bytes()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>(),
    )?;
    Ok(key)
}

fn write_private(file: &Path, text: &str) -> io::Result<()> {
    fs::write(file, text)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(file, fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

fn known_phones(file: &Path) -> Vec<EndpointId> {
    let saved = fs::read_to_string(file).unwrap_or_default();
    saved.lines().filter_map(|line| line.parse().ok()).collect()
}

fn remember_phones(file: &Path, phones: &[EndpointId]) -> io::Result<()> {
    write_private(
        file,
        &phones
            .iter()
            .map(|id| format!("{id}\n"))
            .collect::<String>(),
    )
}

fn computer_name() -> String {
    env::var("COMPUTER_NAME").unwrap_or_else(|_| "Test computer".into())
}
