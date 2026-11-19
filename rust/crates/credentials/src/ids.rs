//! ADR-0013: an entity id carries a readable prefix at the edge (`workspace_…`, `connection_…`, `credential_…`) and
//! is a bare UUID in the database. This module is the only place in the vault that converts between the two forms.

use std::borrow::Cow;
use std::fmt;

use schemars::{JsonSchema, Schema, SchemaGenerator, json_schema};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use uuid::Uuid;

/// A UUID as `Display` writes it: lowercase.
const UUID_PATTERN: &str = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

macro_rules! public_id {
    ($name:ident, $prefix:literal) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
        pub struct $name(Uuid);

        impl $name {
            pub fn new_v7() -> Self {
                Self(Uuid::now_v7())
            }

            pub fn from_uuid(uuid: Uuid) -> Self {
                Self(uuid)
            }

            pub fn uuid(&self) -> Uuid {
                self.0
            }

            /// The id written as `<prefix>_<uuid>`, or `None` when it is not an id of this kind.
            pub fn parse(public: &str) -> Option<Self> {
                let rest = public.strip_prefix(concat!($prefix, "_"))?;
                // Lowercase only, as written by `Display`: one entity has one public form.
                if rest.len() != 36 || rest.bytes().any(|b| b.is_ascii_uppercase()) {
                    return None;
                }
                Uuid::parse_str(rest).ok().map(Self)
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(f, "{}_{}", $prefix, self.0)
            }
        }

        impl Serialize for $name {
            fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.collect_str(self)
            }
        }

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                let public = String::deserialize(deserializer)?;
                Self::parse(&public)
                    .ok_or_else(|| serde::de::Error::custom(concat!("expected a ", $prefix, " id (", $prefix, "_…)")))
            }
        }

        impl JsonSchema for $name {
            fn schema_name() -> Cow<'static, str> {
                Cow::Borrowed(stringify!($name))
            }

            fn json_schema(_: &mut SchemaGenerator) -> Schema {
                json_schema!({
                    "type": "string",
                    "pattern": format!("^{}_{}$", $prefix, UUID_PATTERN),
                })
            }
        }
    };
}

public_id!(WorkspaceId, "workspace");
public_id!(ConnectionId, "connection");
// #673: the member a personal credential of a Tool belongs to.
public_id!(UserId, "user");
public_id!(CredentialId, "credential");
// #1165: a device code a workspace started to connect a subscription (ADR-0133).
public_id!(DeviceAuthorizationId, "deviceauth");

#[cfg(test)]
mod tests {
    use super::*;

    // fails if: an id of one kind is accepted where another kind is expected
    #[test]
    fn an_id_round_trips_and_a_wrong_prefix_is_refused() {
        let id = CredentialId::parse("credential_0199f2a4-7f53-7c1e-9a55-2b2c4d6e8f10").unwrap();
        assert_eq!(id.to_string(), "credential_0199f2a4-7f53-7c1e-9a55-2b2c4d6e8f10");
        assert_eq!(
            ConnectionId::parse("credential_0199f2a4-7f53-7c1e-9a55-2b2c4d6e8f10"),
            None
        );
        assert_eq!(
            WorkspaceId::parse("workspace_0199F2A4-7F53-7C1E-9A55-2B2C4D6E8F10"),
            None
        );
    }
}
