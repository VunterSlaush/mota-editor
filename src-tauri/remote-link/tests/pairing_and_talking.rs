//! The two ends against each other, on this machine only.

use remote_link::{
    connect, within_this_machine, ComputerEnd, ConnectError, Endpoint, EndpointAddr, EndpointId,
    Introduction, PairingOffer, Refusal, RouteKind, SecretKey,
};
use serde_json::json;

async fn an_endpoint() -> Endpoint {
    within_this_machine(SecretKey::generate()).await.unwrap()
}

async fn a_computer(paired: impl IntoIterator<Item = EndpointId>) -> (ComputerEnd, EndpointAddr) {
    let endpoint = an_endpoint().await;
    let address = endpoint.addr();
    (
        ComputerEnd::listen(endpoint, "Desk".into(), paired),
        address,
    )
}

fn with_code(offer: &PairingOffer) -> Introduction {
    Introduction {
        name: "Pocket".into(),
        secret: Some(offer.secret.clone()),
    }
}

fn without_code() -> Introduction {
    Introduction {
        name: "Pocket".into(),
        secret: None,
    }
}

fn refusal(result: Result<remote_link::Link, ConnectError>) -> Refusal {
    match result {
        Err(ConnectError::Refused(refusal)) => refusal,
        Err(other) => panic!("expected a refusal, got: {other}"),
        Ok(_) => panic!("expected a refusal, got a link"),
    }
}

#[tokio::test]
async fn a_phone_that_scanned_the_code_can_talk_both_ways() {
    let (mut computer, _) = a_computer([]).await;
    let offer = PairingOffer::from_code(&computer.offer_pairing().to_code()).unwrap();
    let phone = an_endpoint().await;

    let mut at_phone = connect(&phone, offer.computer.clone(), &with_code(&offer))
        .await
        .unwrap();
    let mut at_computer = computer.next_phone().await.unwrap();
    assert_eq!(at_phone.peer.name, "Desk");
    assert_eq!(
        (at_computer.peer.name.as_str(), at_computer.peer.id),
        ("Pocket", phone.id())
    );

    at_phone
        .outbox
        .send(&json!({ "say": "hello" }))
        .await
        .unwrap();
    assert_eq!(
        at_computer.inbox.receive().await.unwrap(),
        json!({ "say": "hello" })
    );
    at_computer
        .outbox
        .send(&json!({ "tick": 1 }))
        .await
        .unwrap();
    assert_eq!(
        at_phone.inbox.receive().await.unwrap(),
        json!({ "tick": 1 })
    );
    assert_eq!(at_phone.monitor.route().unwrap().kind, RouteKind::Direct);
}

#[tokio::test]
async fn a_paired_phone_comes_back_without_scanning_again() {
    let (mut computer, address) = a_computer([]).await;
    let offer = computer.offer_pairing();
    let phone = an_endpoint().await;
    connect(&phone, address.clone(), &with_code(&offer))
        .await
        .unwrap()
        .monitor
        .close();
    computer.next_phone().await.unwrap();

    connect(&phone, address, &without_code()).await.unwrap();
    assert_eq!(computer.next_phone().await.unwrap().peer.id, phone.id());
}

#[tokio::test]
async fn a_computer_that_restarted_elsewhere_still_knows_its_phone() {
    let key = SecretKey::generate();
    let phone = an_endpoint().await;
    let before = within_this_machine(key.clone()).await.unwrap();
    let first_address = before.addr();
    ComputerEnd::listen(before, "Desk".into(), [phone.id()])
        .stop()
        .await;

    let after = within_this_machine(key).await.unwrap();
    let address = after.addr();
    assert_ne!(address, first_address);
    let _computer = ComputerEnd::listen(after, "Desk".into(), [phone.id()]);
    let link = connect(&phone, address, &without_code()).await.unwrap();
    assert_eq!(link.peer.id, first_address.id);
}

#[tokio::test]
async fn a_stranger_is_told_it_is_not_paired() {
    let (_computer, address) = a_computer([]).await;
    let result = connect(&an_endpoint().await, address, &without_code()).await;
    assert_eq!(refusal(result), Refusal::NotPaired);
}

#[tokio::test]
async fn a_code_that_was_used_does_not_admit_a_second_phone() {
    let (computer, address) = a_computer([]).await;
    let offer = computer.offer_pairing();
    connect(&an_endpoint().await, address.clone(), &with_code(&offer))
        .await
        .unwrap();
    let second = connect(&an_endpoint().await, address, &with_code(&offer)).await;
    assert_eq!(refusal(second), Refusal::NotPaired);
}

#[tokio::test]
async fn a_forgotten_phone_is_refused() {
    let phone = an_endpoint().await;
    let (computer, address) = a_computer([phone.id()]).await;
    computer.forget_phone(phone.id());
    let result = connect(&phone, address, &without_code()).await;
    assert_eq!(refusal(result), Refusal::NotPaired);
}

#[tokio::test]
async fn a_caller_that_never_speaks_does_not_hold_up_the_next_one() {
    let phone = an_endpoint().await;
    let (mut computer, address) = a_computer([phone.id()]).await;
    let silent = an_endpoint().await;
    let _held_open = silent
        .connect(address.clone(), b"mota/remote/1")
        .await
        .unwrap();

    connect(&phone, address, &without_code()).await.unwrap();
    assert_eq!(computer.next_phone().await.unwrap().peer.id, phone.id());
}

#[tokio::test]
async fn losing_the_phone_ends_the_link() {
    let phone = an_endpoint().await;
    let (mut computer, address) = a_computer([phone.id()]).await;
    let at_phone = connect(&phone, address, &without_code()).await.unwrap();
    let mut at_computer = computer.next_phone().await.unwrap();
    at_phone.monitor.close();
    assert!(at_computer.inbox.receive().await.is_err());
}
