use super::{hex_key, Result};
use crate::identity::IdentityHost;
use nostr::{
    event::{Event, EventBuilder, FinalizeEvent, Kind, Tag},
    key::{Keys, PublicKey, SecretKey},
    nips::nip44,
    types::Timestamp,
};
use serde::Deserialize;
use zeroize::Zeroizing;

const REQUEST: u16 = 24972;
const RECEIPT: u16 = 24973;
const UNAVAILABLE: &str = "Private relay submission unavailable";

#[derive(Deserialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub(crate) enum Submission {
    Challenge,
    Save {
        challenge: Box<Event>,
        name: String,
        value: String,
    },
}

#[tauri::command]
pub(crate) async fn relay_shared_secret_event(
    host: tauri::State<'_, IdentityHost>,
    service: String,
    submission: Submission,
) -> Result<Event> {
    if !hex_key(&service) {
        return Err(UNAVAILABLE.into());
    }
    let recipient = PublicKey::from_hex(&service).map_err(|_| UNAVAILABLE)?;
    host.with_key(move |key, viewer| {
        if service == viewer {
            return Err(UNAVAILABLE.into());
        }
        seal(
            SecretKey::from_slice(key).map_err(|_| UNAVAILABLE)?,
            recipient,
            viewer,
            submission,
            Timestamp::now(),
        )
    })
    .await
}

fn seal(
    key: SecretKey,
    recipient: PublicKey,
    viewer: &str,
    submission: Submission,
    now: Timestamp,
) -> Result<Event> {
    let mut tags = vec![Tag::public_key(recipient)];
    let content = match submission {
        Submission::Challenge => format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        ),
        Submission::Save {
            challenge,
            name,
            value,
        } => {
            let value = Zeroizing::new(value);
            let mut parts = name.bytes();
            let valid_name = name.len() <= 64
                && parts
                    .next()
                    .is_some_and(|b| b.is_ascii_alphabetic() || b == b'_')
                && parts.all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'));
            if !valid_name
                || value.is_empty()
                || value.len() > 4096
                || challenge.pubkey != recipient
                || challenge.kind.as_u16() != RECEIPT
                || challenge.created_at.as_secs().abs_diff(now.as_secs()) > 30
                || challenge.tags.len() != 2
                || challenge.tags.first().map(Tag::as_slice)
                    != Some(&["p".to_owned(), viewer.to_owned()])
                || !challenge
                    .tags
                    .get(1)
                    .map(Tag::as_slice)
                    .is_some_and(|tag| tag.len() == 2 && tag[0] == "e" && hex_key(&tag[1]))
                || !challenge
                    .content
                    .strip_prefix("challenge:")
                    .is_some_and(hex_key)
                || challenge.verify().is_err()
            {
                return Err(UNAVAILABLE.into());
            }
            tags.push(Tag::event(challenge.id));
            let payload = Zeroizing::new(format!("{name}\n{}", value.as_str()));
            nip44::encrypt(&key, &recipient, payload.as_bytes(), nip44::Version::V2)
                .map_err(|_| UNAVAILABLE)?
        }
    };
    EventBuilder::new(Kind::Custom(REQUEST), content)
        .tags(tags)
        .custom_created_at(now)
        .finalize(&Keys::new(key))
        .map_err(|_| UNAVAILABLE.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seals_only_for_a_fresh_signed_store_challenge() {
        let author = Keys::generate();
        let store = Keys::generate();
        let now = Timestamp::now();
        let viewer = author.public_key().to_hex();
        let request = seal(
            author.secret_key().clone(),
            store.public_key(),
            &viewer,
            Submission::Challenge,
            now,
        )
        .unwrap();
        let challenge = EventBuilder::new(
            Kind::Custom(RECEIPT),
            format!("challenge:{}", "a".repeat(64)),
        )
        .tags([Tag::public_key(author.public_key()), Tag::event(request.id)])
        .custom_created_at(now)
        .finalize(&store)
        .unwrap();
        let submit = |challenge| {
            seal(
                author.secret_key().clone(),
                store.public_key(),
                &viewer,
                Submission::Save {
                    challenge: Box::new(challenge),
                    name: "dummy".into(),
                    value: "fixture-value".into(),
                },
                now,
            )
        };
        let saved = submit(challenge.clone()).unwrap();
        assert!(saved.verify().is_ok());
        assert_eq!(saved.kind.as_u16(), REQUEST);
        assert_eq!(saved.pubkey, author.public_key());
        assert!(!saved.content.contains("fixture-value"));
        let plaintext =
            nip44::decrypt(store.secret_key(), &author.public_key(), saved.content).unwrap();
        assert_eq!(plaintext, "dummy\nfixture-value");

        let mut forged = challenge;
        forged.content = format!("challenge:{}", "b".repeat(64));
        assert!(submit(forged).is_err());
    }
}
