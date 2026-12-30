//! Reaches a phone whose app is closed, through ntfy (ADR-0032).
//!
//! What is sent passes a server that is not the user's, so all of it is in
//! this file: four sentences, and none about whom or what.

use std::process::{Output, Stdio};

use serde::Deserialize;
use serde_json::json;
use tokio::io::AsyncWriteExt;

use crate::runner;

const SERVICE: &str = "https://ntfy.sh/";

/// What a tap on the alert opens: the phone app.
const PHONE_APP: &str = "mota-remote://";

const CHANNEL_PREFIX: &str = "mota-";

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Alert {
    Waiting,
    Finished,
    Failed,
    Test,
}

impl Alert {
    fn words(self) -> &'static str {
        match self {
            Self::Waiting => "An agent is waiting for you.",
            Self::Finished => "An agent finished.",
            Self::Failed => "An agent stopped because something went wrong.",
            Self::Test => "Notifications work.",
        }
    }
}

/// `curl`, because macOS and Windows bring it along, and a client of our own
/// would be a dependency for one request.
pub async fn send(channel: &str, alert: Alert) -> Result<(), String> {
    if !is_ours(channel) {
        return Err("That is not a channel of Mota's.".to_owned());
    }
    let answer = post(&message(channel, alert))
        .await
        .map_err(|_| "This computer has no curl, which sends the notifications.".to_owned())?;
    verdict(&answer)
}

fn is_ours(channel: &str) -> bool {
    channel
        .strip_prefix(CHANNEL_PREFIX)
        .is_some_and(|key| key.len() == 32 && key.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// With a title, because ntfy shows the channel where there is none, and that
/// would be on the lock screen.
fn message(channel: &str, alert: Alert) -> String {
    json!({
        "topic": channel,
        "title": "Mota",
        "message": alert.words(),
        "click": PHONE_APP,
    })
    .to_string()
}

/// The message goes in over stdin: any program can read another's arguments,
/// and the channel is a secret.
async fn post(message: &str) -> std::io::Result<Output> {
    let args = [
        "-q", // not the user's own .curlrc
        "--silent",
        "--proto",
        "=https",
        "--max-time",
        "20",
        "--retry",
        "2",
        "--retry-max-time",
        "40",
        "--write-out",
        "\n%{http_code}",
        "--data-binary",
        "@-",
        SERVICE,
    ]
    .map(str::to_owned);
    let mut curl = runner::os_command("curl", &args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    if let Some(mut stdin) = curl.stdin.take() {
        stdin.write_all(message.as_bytes()).await?;
    }
    curl.wait_with_output().await
}

fn verdict(answer: &Output) -> Result<(), String> {
    let said = String::from_utf8_lossy(&answer.stdout);
    match said.lines().last().unwrap_or_default() {
        "200" => Ok(()),
        "429" => Err(
            "ntfy takes no more for now. It allows 250 notifications a day, for all \
             computers on your network together."
                .to_owned(),
        ),
        "" | "000" => Err("ntfy could not be reached from your computer.".to_owned()),
        code => Err(format!("ntfy did not take it (error {code}).")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CHANNEL: &str = "mota-0123456789abcdef0123456789abcdef";

    #[test]
    fn an_alert_says_nothing_but_its_sentence() {
        let sent: serde_json::Value =
            serde_json::from_str(&message(CHANNEL, Alert::Waiting)).unwrap();
        assert_eq!(
            sent,
            json!({
                "topic": CHANNEL,
                "title": "Mota",
                "message": "An agent is waiting for you.",
                "click": "mota-remote://",
            })
        );
    }

    #[test]
    fn only_channels_that_cannot_be_guessed_are_used() {
        assert!(is_ours(CHANNEL));
        for channel in ["", "mota-", "mota-1234", "alerts", &CHANNEL[5..]] {
            assert!(!is_ours(channel), "{channel}");
        }
        assert!(!is_ours(&CHANNEL.replace('f', "/")));
    }

    #[cfg(unix)]
    #[test]
    fn what_ntfy_answers_is_put_into_words() {
        use std::os::unix::process::ExitStatusExt;
        let answered = |stdout: &str| {
            verdict(&Output {
                status: std::process::ExitStatus::from_raw(0),
                stdout: stdout.as_bytes().to_vec(),
                stderr: Vec::new(),
            })
        };
        assert_eq!(answered("{\"id\":\"a\"}\n\n200"), Ok(()));
        assert!(answered("{}\n429").unwrap_err().contains("250"));
        assert!(answered("\n000").unwrap_err().contains("reached"));
        assert!(answered("").unwrap_err().contains("reached"));
        assert!(answered("oops\n503").unwrap_err().contains("503"));
    }
}
