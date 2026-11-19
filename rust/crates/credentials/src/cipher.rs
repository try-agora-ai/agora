// Derived from the Dust core: core/src/oauth/encryption.rs, commit 97790b47b2b9f71777e04b97e5bc8e2aa5a32963.
// Copyright (c) 2022 Stanislas Polu. MIT License: see LICENSE-DUST next to Cargo.toml.

//! ChaCha20-Poly1305 with a random nonce per value, as in Dust, and unlike Dust with the workspace, the Connection
//! and the field as associated data: a sealed value copied to another row does not open. The key comes from the
//! environment until #99 puts it behind a KMS; each sealed value records the version of the key that sealed it.

use std::fmt;

use chacha20poly1305::aead::{Aead, AeadCore, KeyInit, OsRng, Payload};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};

use crate::ids::{ConnectionId, UserId, WorkspaceId};

/// The version of the one key read from the environment. #99 adds the versions of the KMS's keys.
pub const ENVIRONMENT_KEY_VERSION: i16 = 1;
pub const KEY_LENGTH: usize = 32;
const NONCE_LENGTH: usize = 12;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Field {
    AccessToken,
    RefreshToken,
    /// #621: the PKCE verifier of an authorization, in the context of its Connection.
    CodeVerifier,
    /// #621: an OAuth client's secret, in the context of the client's row (see `Context`).
    ClientSecret,
    /// #1165: the provider's id of a device code, the code the screen shows, and the authorization code the provider
    /// gave on approval, each in the context of its Connection.
    DeviceCode,
    UserCode,
    AuthorizationCode,
}

impl Field {
    fn name(self) -> &'static str {
        match self {
            Self::AccessToken => "access_token",
            Self::RefreshToken => "refresh_token",
            Self::CodeVerifier => "code_verifier",
            Self::ClientSecret => "client_secret",
            Self::DeviceCode => "device_code",
            Self::UserCode => "user_code",
            Self::AuthorizationCode => "authorization_code",
        }
    }
}

/// Where a sealed value belongs; it opens only in the same place. An OAuth client's secret belongs to no Connection: its
/// `connection` is the id of the client's row (#621), which no Connection shares, and its field is its own. `person` is
/// the member a personal credential belongs to (#673, ADR-0078); `None` for the workspace's own values.
#[derive(Clone, Copy, Debug)]
pub struct Context {
    pub workspace: WorkspaceId,
    pub connection: ConnectionId,
    pub person: Option<UserId>,
    pub field: Field,
}

impl Context {
    fn associated_data(&self) -> Vec<u8> {
        // Without a person, the data stays as it was before #673, so the values sealed then still open.
        match self.person {
            None => format!(
                "agora-credentials|{}|{}|{}",
                self.workspace,
                self.connection,
                self.field.name()
            ),
            Some(person) => format!(
                "agora-credentials|{}|{}|{}|{}",
                self.workspace,
                self.connection,
                person,
                self.field.name()
            ),
        }
        .into_bytes()
    }
}

/// Never says why: the reason would help someone forging a value, and the value itself is never printed.
#[derive(Debug, PartialEq, Eq)]
pub enum CipherError {
    Seal,
    Open,
    UnknownKeyVersion,
}

impl fmt::Display for CipherError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Seal => write!(f, "a value could not be sealed"),
            Self::Open => write!(f, "a sealed value could not be opened"),
            Self::UnknownKeyVersion => write!(f, "a sealed value names a key version this vault does not have"),
        }
    }
}

pub struct Cipher {
    key: ChaCha20Poly1305,
    version: i16,
}

/// Without the key.
impl fmt::Debug for Cipher {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Cipher")
            .field("version", &self.version)
            .finish_non_exhaustive()
    }
}

impl Cipher {
    pub fn from_environment_key(key: &[u8; KEY_LENGTH]) -> Self {
        Self {
            key: ChaCha20Poly1305::new(Key::from_slice(key)),
            version: ENVIRONMENT_KEY_VERSION,
        }
    }

    /// The version to store next to what `seal` returns.
    pub fn version(&self) -> i16 {
        self.version
    }

    /// The nonce, then the ciphertext and its tag.
    pub fn seal(&self, plaintext: &str, context: &Context) -> Result<Vec<u8>, CipherError> {
        let nonce = ChaCha20Poly1305::generate_nonce(&mut OsRng);
        let sealed = self
            .key
            .encrypt(
                &nonce,
                Payload {
                    msg: plaintext.as_bytes(),
                    aad: &context.associated_data(),
                },
            )
            .map_err(|_| CipherError::Seal)?;
        let mut combined = nonce.to_vec();
        combined.extend_from_slice(&sealed);
        Ok(combined)
    }

    pub fn open(&self, version: i16, sealed: &[u8], context: &Context) -> Result<String, CipherError> {
        if version != self.version {
            return Err(CipherError::UnknownKeyVersion);
        }
        if sealed.len() < NONCE_LENGTH {
            return Err(CipherError::Open);
        }
        let (nonce, ciphertext) = sealed.split_at(NONCE_LENGTH);
        let plaintext = self
            .key
            .decrypt(
                Nonce::from_slice(nonce),
                Payload {
                    msg: ciphertext,
                    aad: &context.associated_data(),
                },
            )
            .map_err(|_| CipherError::Open)?;
        String::from_utf8(plaintext).map_err(|_| CipherError::Open)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: [u8; KEY_LENGTH] = [7; KEY_LENGTH];
    const TAG_LENGTH: usize = 16;

    fn context(field: Field) -> Context {
        Context {
            workspace: WorkspaceId::new_v7(),
            connection: ConnectionId::new_v7(),
            person: None,
            field,
        }
    }

    // fails if: a value does not come back, or the sealed form is not nonce + ciphertext + tag
    #[test]
    fn a_sealed_value_opens_in_its_own_context() {
        let cipher = Cipher::from_environment_key(&KEY);
        let here = context(Field::AccessToken);

        let sealed = cipher.seal("Hello, world!", &here).unwrap();

        assert_eq!(sealed.len(), 12 + 13 + TAG_LENGTH);
        assert_eq!(cipher.open(1, &sealed, &here).unwrap(), "Hello, world!");
    }

    // fails if: a value sealed for one workspace, Connection or field opens for another (the associated data)
    #[test]
    fn a_sealed_value_does_not_open_in_another_workspace_connection_or_field() {
        let cipher = Cipher::from_environment_key(&KEY);
        let here = context(Field::AccessToken);
        let sealed = cipher.seal("token", &here).unwrap();

        let other_workspace = Context {
            workspace: WorkspaceId::new_v7(),
            ..here
        };
        let other_connection = Context {
            connection: ConnectionId::new_v7(),
            ..here
        };
        let other_field = Context {
            field: Field::RefreshToken,
            ..here
        };

        assert_eq!(cipher.open(1, &sealed, &other_workspace), Err(CipherError::Open));
        assert_eq!(cipher.open(1, &sealed, &other_connection), Err(CipherError::Open));
        assert_eq!(cipher.open(1, &sealed, &other_field), Err(CipherError::Open));
    }

    // fails if: a person's value opens as another person's, as the workspace's, or a workspace's value opens as a
    // person's (#673): the person is in the associated data
    #[test]
    fn a_personal_value_opens_only_for_its_person() {
        let cipher = Cipher::from_environment_key(&KEY);
        let alice = UserId::new_v7();
        let workspace_value = context(Field::AccessToken);
        let alices = Context {
            person: Some(alice),
            ..workspace_value
        };
        let sealed = cipher.seal("alice-token", &alices).unwrap();
        let workspace_sealed = cipher.seal("workspace-token", &workspace_value).unwrap();

        let bobs = Context {
            person: Some(UserId::new_v7()),
            ..alices
        };

        assert_eq!(cipher.open(1, &sealed, &alices).unwrap(), "alice-token");
        assert_eq!(cipher.open(1, &sealed, &bobs), Err(CipherError::Open));
        assert_eq!(cipher.open(1, &sealed, &workspace_value), Err(CipherError::Open));
        assert_eq!(cipher.open(1, &workspace_sealed, &alices), Err(CipherError::Open));
    }

    // fails if: the nonce repeats, so two seals of the same value are equal, or another key or version opens it
    #[test]
    fn each_seal_takes_a_fresh_nonce_and_only_its_key_opens_it() {
        let cipher = Cipher::from_environment_key(&KEY);
        let here = context(Field::RefreshToken);

        let first = cipher.seal("token", &here).unwrap();
        let second = cipher.seal("token", &here).unwrap();

        assert_ne!(first[..12], second[..12]);
        let other_key = Cipher::from_environment_key(&[8; KEY_LENGTH]);
        assert_eq!(other_key.open(1, &first, &here), Err(CipherError::Open));
        assert_eq!(cipher.open(2, &first, &here), Err(CipherError::UnknownKeyVersion));
        assert_eq!(cipher.open(1, &first[..8], &here), Err(CipherError::Open));
    }
}
