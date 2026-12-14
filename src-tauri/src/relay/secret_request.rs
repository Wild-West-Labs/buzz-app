use super::{hex_key, origin, send, Result};
use crate::{federated_identity::FederatedIdentity, identity::IdentityHost};
use nostr::{
    event::{Event, EventBuilder, FinalizeEvent, Kind, Tag},
    key::{Keys, PublicKey, SecretKey},
    nips::nip44,
    types::Timestamp,
};
use secp256k1::{schnorr::Signature, Secp256k1, XOnlyPublicKey};
use serde_json::json;
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

const SUBMISSION_KIND: u16 = 24970;
const RETENTION_SECONDS: u64 = 600;
const MAX_SECRET_BYTES: usize = 4096;
const UNAVAILABLE: &str = "Private request unavailable";

#[tauri::command]
pub(crate) async fn relay_seal_secret(
    host: tauri::State<'_, IdentityHost>,
    fi: tauri::State<'_, FederatedIdentity>,
    community: String,
    channel: String,
    request_id: String,
    agent: String,
    value: String,
) -> Result<Event> {
    let value = Zeroizing::new(value);
    if value.is_empty()
        || value.len() > MAX_SECRET_BYTES
        || !hex_key(&request_id)
        || !hex_key(&agent)
        || !uuid::Uuid::parse_str(&channel).is_ok_and(|id| id.to_string() == channel)
    {
        return Err(UNAVAILABLE.into());
    }
    let url = origin(&community)?
        .join("/query")
        .map_err(|_| UNAVAILABLE)?;
    // Read the exact original message as the human. The renderer cannot
    // substitute a recipient or submit based on a forwarded/edited card.
    let filters = json!([{"ids": [request_id], "authors": [agent], "kinds": [9], "#h": [channel], "limit": 1}]);
    let response = send(
        host.inner(),
        Some(fi.inner()),
        url,
        "POST",
        Some(filters.to_string()),
        true,
        16 * 1024,
    )
    .await
    .map_err(|_| UNAVAILABLE)?;
    if response.status != 200 {
        return Err(UNAVAILABLE.into());
    }
    let [event]: [Event; 1] = serde_json::from_str(&response.body).map_err(|_| UNAVAILABLE)?;
    if event.id.to_hex() != request_id || event.pubkey.to_hex() != agent {
        return Err(UNAVAILABLE.into());
    }
    host.with_key(move |secret, viewer| {
        let key = SecretKey::from_slice(secret).map_err(|_| UNAVAILABLE)?;
        seal(
            &event,
            &channel,
            viewer,
            key,
            value.as_bytes(),
            Timestamp::now().as_secs(),
        )
    })
    .await
}

fn seal(
    request: &Event,
    channel: &str,
    viewer: &str,
    key: SecretKey,
    value: &[u8],
    now: u64,
) -> Result<Event> {
    let author = request.pubkey.to_hex();
    if request.kind.as_u16() != 9
        || request.content.len() > 512
        || request.verify().is_err()
        || author == viewer
        || value.is_empty()
        || value.len() > MAX_SECRET_BYTES
    {
        return Err(UNAVAILABLE.into());
    }
    let mut homes = request
        .tags
        .iter()
        .map(Tag::as_slice)
        .filter(|tag| tag[0] == "h");
    let mut attestations = request
        .tags
        .iter()
        .map(Tag::as_slice)
        .filter(|tag| tag[0] == "auth");
    if !homes
        .next()
        .is_some_and(|tag| tag.len() == 2 && tag[1] == channel)
        || homes.next().is_some()
        || !attestations
            .next()
            .is_some_and(|tag| owner_attested(&author, viewer, tag))
        || attestations.next().is_some()
    {
        return Err(UNAVAILABLE.into());
    }
    let (text, footer) = request
        .content
        .split_once("\n\n<!-- buzz:secret-request:v1 ")
        .ok_or(UNAVAILABLE)?;
    let mut fields = footer.strip_suffix(" -->").ok_or(UNAVAILABLE)?.split(' ');
    let (Some(name), Some(submitter), Some(delivery), Some(expires), None) = (
        fields.next(),
        fields.next(),
        fields.next(),
        fields.next(),
        fields.next(),
    ) else {
        return Err(UNAVAILABLE.into());
    };
    let expires = expires
        .parse::<u64>()
        .ok()
        .filter(|_| expires.len() == 10 && expires.bytes().all(|b| b.is_ascii_digit()))
        .ok_or(UNAVAILABLE)?;
    let created = request.created_at.as_secs();
    if name.is_empty()
        || name.len() > 64
        || !name.as_bytes()[0].is_ascii_uppercase()
        || !name
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
        || text
            != format!("Private request for {name}. Open this message in Buzz Desktop to enter it.")
        || submitter != viewer
        || !hex_key(delivery)
        || delivery == author
        || delivery == viewer
        || expires <= now
        || expires <= created
        || expires - created > RETENTION_SECONDS
        || created > now.saturating_add(5)
    {
        return Err(UNAVAILABLE.into());
    }
    let delivery_key = PublicKey::from_hex(delivery).map_err(|_| UNAVAILABLE)?;
    let request_id = request.id.to_hex();
    // The fixed-width channel (36 bytes) and request id (64 bytes) bind a
    // value to the original card without routing through channel history.
    let mut payload = Zeroizing::new(Vec::with_capacity(100 + value.len()));
    payload.extend_from_slice(channel.as_bytes());
    payload.extend_from_slice(request_id.as_bytes());
    payload.extend_from_slice(value);
    let content = nip44::encrypt(&key, &delivery_key, payload.as_slice(), nip44::Version::V2)
        .map_err(|_| UNAVAILABLE)?;
    let recipient = Tag::parse(["p", delivery]).map_err(|_| UNAVAILABLE)?;
    EventBuilder::new(Kind::Custom(SUBMISSION_KIND), content)
        .tag(recipient)
        .custom_created_at(now.into())
        .finalize(&Keys::new(key))
        .map_err(|_| UNAVAILABLE.into())
}

fn owner_attested(agent: &str, viewer: &str, tag: &[String]) -> bool {
    let [name, owner, conditions, signature] = tag else {
        return false;
    };
    if name != "auth" || owner != viewer || !conditions.is_empty() || signature.len() != 128 {
        return false;
    }
    let (Ok(owner), Ok(signature)) = (
        viewer.parse::<XOnlyPublicKey>(),
        signature.parse::<Signature>(),
    ) else {
        return false;
    };
    let digest = Sha256::digest(format!("nostr:agent-auth:{agent}:"));
    Secp256k1::verification_only()
        .verify_schnorr(&signature, &digest, &owner)
        .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use secp256k1::{Keypair, SecretKey as SecpSecretKey};

    const NOW: u64 = 1_790_000_000;
    const CHANNEL: &str = "a4d4bdc5-4d6c-4f39-9d8d-2c65ea0e9b0c";
    const DUMMY: &str = "private fixture β";

    fn request(agent: &Keys, viewer: &Keys, delivery: &Keys) -> Event {
        let agent_id = agent.public_key().to_hex();
        let viewer_id = viewer.public_key().to_hex();
        let delivery_id = delivery.public_key().to_hex();
        let secp = Secp256k1::new();
        let owner_keypair = Keypair::from_secret_key(
            &secp,
            &SecpSecretKey::from_byte_array(
                viewer.secret_key().as_secret_bytes().try_into().unwrap(),
            )
            .unwrap(),
        );
        let digest = Sha256::digest(format!("nostr:agent-auth:{agent_id}:"));
        let proof = secp
            .sign_schnorr_no_aux_rand(&digest, &owner_keypair)
            .to_string();
        let expires = NOW + RETENTION_SECONDS;
        let message = format!(
            "Private request for TEST_SECRET. Open this message in Buzz Desktop to enter it.\n\n<!-- buzz:secret-request:v1 TEST_SECRET {viewer_id} {delivery_id} {expires} -->"
        );
        EventBuilder::new(Kind::Custom(9), message)
            .tag(Tag::parse(["h", CHANNEL]).unwrap())
            .tag(Tag::parse(["auth", &viewer_id, "", &proof]).unwrap())
            .custom_created_at(NOW.into())
            .finalize(agent)
            .unwrap()
    }

    #[test]
    fn only_original_owner_request_can_be_sealed_for_one_runtime() {
        let agent = Keys::generate();
        let viewer = Keys::generate();
        let delivery = Keys::generate();
        let other = Keys::generate();
        let event = request(&agent, &viewer, &delivery);
        let viewer_id = viewer.public_key().to_hex();
        let key = viewer.secret_key();
        let sealed = seal(
            &event,
            CHANNEL,
            &viewer_id,
            key.clone(),
            DUMMY.as_bytes(),
            NOW,
        )
        .unwrap();
        assert!(sealed.verify().is_ok());
        assert_eq!(sealed.pubkey, viewer.public_key());
        assert_eq!(sealed.kind, Kind::Custom(SUBMISSION_KIND));
        assert!(!serde_json::to_string(&sealed).unwrap().contains(DUMMY));
        assert_eq!(
            nip44::decrypt(delivery.secret_key(), &sealed.pubkey, &sealed.content).unwrap(),
            format!("{CHANNEL}{}{DUMMY}", event.id.to_hex())
        );
        assert!(nip44::decrypt(other.secret_key(), &sealed.pubkey, &sealed.content).is_err());
        assert!(seal(
            &event,
            CHANNEL,
            &other.public_key().to_hex(),
            other.secret_key().clone(),
            DUMMY.as_bytes(),
            NOW
        )
        .is_err());
        assert!(seal(
            &event,
            "another channel",
            &viewer_id,
            key.clone(),
            DUMMY.as_bytes(),
            NOW
        )
        .is_err());
        assert!(seal(
            &event,
            CHANNEL,
            &viewer_id,
            key.clone(),
            DUMMY.as_bytes(),
            NOW + RETENTION_SECONDS
        )
        .is_err());
        let mut forged = event;
        forged.content = forged.content.replace("TEST_SECRET", "FORGED_SECRET");
        assert!(seal(
            &forged,
            CHANNEL,
            &viewer_id,
            key.clone(),
            DUMMY.as_bytes(),
            NOW
        )
        .is_err());
    }
}
