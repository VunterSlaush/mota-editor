//! The two ends against each other, on this machine only.

use remote_link::{
    connect, within_this_machine, Arrival, Arrivals, ComputerEnd, ConnectError, Endpoint,
    EndpointAddr, EndpointId, Introduction, Link, PairingOffer, PairingRequest, Refusal, RouteKind,
    SecretKey,
};
use serde_json::json;

async fn an_endpoint() -> Endpoint {
    within_this_machine(SecretKey::generate()).await.unwrap()
}

/// A computer and whoever comes to its door.
struct Desk {
    computer: ComputerEnd,
    door: Arrivals,
}

async fn a_desk(paired: impl IntoIterator<Item = EndpointId>) -> (Desk, EndpointAddr) {
    let endpoint = an_endpoint().await;
    let address = endpoint.addr();
    let (computer, door) = ComputerEnd::listen(endpoint, "Desk".into(), paired);
    (Desk { computer, door }, address)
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

async fn next_phone(desk: &mut Desk) -> Link {
    match desk.door.next().await {
        Some(Arrival::Phone(link)) => link,
        Some(Arrival::WantsToPair(_)) => panic!("expected a phone, got a question"),
        None => panic!("expected a phone, got nobody"),
    }
}

async fn next_question(desk: &mut Desk) -> PairingRequest {
    match desk.door.next().await {
        Some(Arrival::WantsToPair(request)) => request,
        Some(Arrival::Phone(_)) => panic!("expected a question, got a phone"),
        None => panic!("expected a question, got nobody"),
    }
}

/// Scans the code on one side and says yes on the other.
async fn pair(desk: &mut Desk, phone: &Endpoint, offer: &PairingOffer) -> (Link, Link) {
    let introduction = with_code(offer);
    let scanning = connect(phone, offer.computer.clone(), &introduction);
    let accepting = async {
        next_question(desk).await.accept();
        next_phone(desk).await
    };
    let (at_phone, at_computer) = tokio::join!(scanning, accepting);
    (at_phone.unwrap(), at_computer)
}

fn refusal(result: Result<Link, ConnectError>) -> Refusal {
    match result {
        Err(ConnectError::Refused(refusal)) => refusal,
        Err(other) => panic!("expected a refusal, got: {other}"),
        Ok(_) => panic!("expected a refusal, got a link"),
    }
}

#[tokio::test]
async fn a_phone_that_scanned_the_code_can_talk_both_ways() {
    let (mut desk, _) = a_desk([]).await;
    let offer = PairingOffer::from_code(&desk.computer.offer_pairing().to_code()).unwrap();
    let phone = an_endpoint().await;

    let (mut at_phone, mut at_computer) = pair(&mut desk, &phone, &offer).await;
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
    let (mut desk, address) = a_desk([]).await;
    let offer = desk.computer.offer_pairing();
    let phone = an_endpoint().await;
    let (at_phone, _) = pair(&mut desk, &phone, &offer).await;
    at_phone.monitor.close();

    connect(&phone, address, &without_code()).await.unwrap();
    assert_eq!(next_phone(&mut desk).await.peer.id, phone.id());
}

#[tokio::test]
async fn a_computer_that_restarted_elsewhere_still_knows_its_phone() {
    let key = SecretKey::generate();
    let phone = an_endpoint().await;
    let before = within_this_machine(key.clone()).await.unwrap();
    let first_address = before.addr();
    let (computer, _) = ComputerEnd::listen(before, "Desk".into(), [phone.id()]);
    computer.stop().await;

    let after = within_this_machine(key).await.unwrap();
    let address = after.addr();
    assert_ne!(address, first_address);
    let _desk = ComputerEnd::listen(after, "Desk".into(), [phone.id()]);
    let link = connect(&phone, address, &without_code()).await.unwrap();
    assert_eq!(link.peer.id, first_address.id);
}

#[tokio::test]
async fn a_stranger_is_told_it_is_not_paired() {
    let (_desk, address) = a_desk([]).await;
    let result = connect(&an_endpoint().await, address, &without_code()).await;
    assert_eq!(refusal(result), Refusal::NotPaired);
}

#[tokio::test]
async fn a_code_that_was_used_does_not_admit_a_second_phone() {
    let (mut desk, address) = a_desk([]).await;
    let offer = desk.computer.offer_pairing();
    pair(&mut desk, &an_endpoint().await, &offer).await;
    let second = connect(&an_endpoint().await, address, &with_code(&offer)).await;
    assert_eq!(refusal(second), Refusal::NotPaired);
}

#[tokio::test]
async fn a_forgotten_phone_is_refused() {
    let phone = an_endpoint().await;
    let (desk, address) = a_desk([phone.id()]).await;
    desk.computer.forget_phone(phone.id());
    let result = connect(&phone, address, &without_code()).await;
    assert_eq!(refusal(result), Refusal::NotPaired);
}

#[tokio::test]
async fn a_caller_that_never_speaks_does_not_hold_up_the_next_one() {
    let phone = an_endpoint().await;
    let (mut desk, address) = a_desk([phone.id()]).await;
    let silent = an_endpoint().await;
    let _held_open = silent
        .connect(address.clone(), b"mota/remote/1")
        .await
        .unwrap();

    connect(&phone, address, &without_code()).await.unwrap();
    assert_eq!(next_phone(&mut desk).await.peer.id, phone.id());
}

#[tokio::test]
async fn losing_the_phone_ends_the_link() {
    let phone = an_endpoint().await;
    let (mut desk, address) = a_desk([phone.id()]).await;
    let at_phone = connect(&phone, address, &without_code()).await.unwrap();
    let mut at_computer = next_phone(&mut desk).await;
    at_phone.monitor.close();
    assert!(at_computer.inbox.receive().await.is_err());
}

#[tokio::test]
async fn a_phone_the_user_does_not_accept_is_told_so_and_stays_out() {
    let (mut desk, address) = a_desk([]).await;
    let offer = desk.computer.offer_pairing();
    let phone = an_endpoint().await;
    let introduction = with_code(&offer);
    let (result, ()) = tokio::join!(connect(&phone, address, &introduction), async {
        let request = next_question(&mut desk).await;
        assert_eq!(
            (request.phone.name.as_str(), request.phone.id),
            ("Pocket", phone.id())
        );
        drop(request);
    });
    assert_eq!(refusal(result), Refusal::Declined);
    assert!(desk.computer.paired_phones().is_empty());
}

#[tokio::test]
async fn a_code_works_for_nobody_else_while_the_user_is_being_asked() {
    let (mut desk, address) = a_desk([]).await;
    let offer = desk.computer.offer_pairing();
    let introduction = with_code(&offer);
    let first = an_endpoint().await;
    let (_, second) = tokio::join!(connect(&first, address.clone(), &introduction), async {
        let request = next_question(&mut desk).await;
        let second = connect(&an_endpoint().await, address.clone(), &introduction).await;
        drop(request);
        second
    });
    assert_eq!(refusal(second), Refusal::NotPaired);
}

#[tokio::test]
async fn a_phone_that_gives_up_takes_its_question_with_it() {
    let (mut desk, address) = a_desk([]).await;
    let offer = desk.computer.offer_pairing();
    let phone = an_endpoint().await;
    let scanning = tokio::spawn({
        let phone = phone.clone();
        async move { connect(&phone, address, &with_code(&offer)).await }
    });
    let mut request = next_question(&mut desk).await;
    scanning.abort();
    phone.close().await;
    request.withdrawn().await;
    assert!(desk.computer.paired_phones().is_empty());
}
