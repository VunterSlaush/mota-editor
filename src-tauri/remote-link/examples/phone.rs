//! A phone without a phone: pairs with the code it is given, says a few
//! things, and reports how long each answer took and by which way it came.
//!
//!     cargo run --release -p remote-link --example phone -- '<code>'

use std::time::{Duration, Instant};

use remote_link::{connect, over_the_internet, Introduction, PairingOffer, SecretKey};
use serde_json::json;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let offer = PairingOffer::from_code(&std::env::args().nth(1).ok_or("Give the code.")?)?;
    // By key alone, as after the computer has moved to another network.
    let by_key_only = std::env::args().nth(2).as_deref() == Some("by-key");
    let address = if by_key_only {
        offer.computer.id.into()
    } else {
        offer.computer.clone()
    };

    let key = SecretKey::generate();
    let introduction = Introduction {
        name: "Test phone".into(),
        secret: Some(offer.secret),
    };
    let endpoint = over_the_internet(key).await?;
    let started = Instant::now();
    let mut link = connect(&endpoint, address, &introduction).await?;
    println!("connected to {} in {:?}", link.peer.name, started.elapsed());

    for round in 0..4 {
        let asked = Instant::now();
        link.outbox
            .send(&json!({ "id": format!("{round}"), "text": "hello" }))
            .await?;
        while link.inbox.receive().await?["type"] != "said" {}
        println!(
            "answer {round} in {:?}, {:?}",
            asked.elapsed(),
            link.monitor.route()
        );
        tokio::time::sleep(Duration::from_secs(1)).await;
    }

    // The same phone again, without the code.
    link.monitor.close();
    let known = Introduction {
        name: "Test phone".into(),
        secret: None,
    };
    let started = Instant::now();
    let again = connect(&endpoint, offer.computer.id.into(), &known).await?;
    println!("came back by key alone in {:?}", started.elapsed());
    again.monitor.close();
    endpoint.close().await;
    Ok(())
}
