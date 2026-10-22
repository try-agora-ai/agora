//! Which calling service may do what (#243). Denies by default: a pair left out here is refused.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Service {
    Api,
    Connectors,
}

impl Service {
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "api" => Some(Self::Api),
            "connectors" => Some(Self::Connectors),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Api => "api",
            Self::Connectors => "connectors",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Operation {
    Store,
    ReadMetadata,
    ReadAccessToken,
    ReplaceTokens,
    Retire,
    AuthorizationUrl,
    Connect,
    Reconnect,
    Invalidate,
}

impl Operation {
    pub fn name(self) -> &'static str {
        match self {
            Self::Store => "store",
            Self::ReadMetadata => "read_metadata",
            Self::ReadAccessToken => "read_access_token",
            Self::ReplaceTokens => "replace_tokens",
            Self::Retire => "retire",
            Self::AuthorizationUrl => "authorization_url",
            Self::Connect => "connect",
            Self::Reconnect => "reconnect",
            Self::Invalidate => "invalidate",
        }
    }
}

/// The API runs the OAuth flow, the reconnection included (#255), and manages the credential, and never sees a token;
/// only the Connectors read the access token.
pub fn can(service: Service, operation: Operation) -> bool {
    matches!(
        (service, operation),
        (
            Service::Api,
            Operation::Store
                | Operation::ReadMetadata
                | Operation::ReplaceTokens
                | Operation::Retire
                | Operation::AuthorizationUrl
                | Operation::Connect
                | Operation::Reconnect
                | Operation::Invalidate
        ) | (Service::Connectors, Operation::ReadAccessToken)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    // fails if: the API can read a token, or the Connectors can change a credential
    #[test]
    fn each_service_may_do_only_its_operations() {
        let cases = [
            (Service::Api, Operation::Store, true),
            (Service::Api, Operation::ReadMetadata, true),
            (Service::Api, Operation::ReplaceTokens, true),
            (Service::Api, Operation::Retire, true),
            (Service::Api, Operation::ReadAccessToken, false),
            (Service::Api, Operation::AuthorizationUrl, true),
            (Service::Api, Operation::Connect, true),
            (Service::Api, Operation::Reconnect, true),
            (Service::Api, Operation::Invalidate, true),
            (Service::Connectors, Operation::Reconnect, false),
            (Service::Connectors, Operation::Invalidate, false),
            (Service::Connectors, Operation::AuthorizationUrl, false),
            (Service::Connectors, Operation::Connect, false),
            (Service::Connectors, Operation::ReadAccessToken, true),
            (Service::Connectors, Operation::Store, false),
            (Service::Connectors, Operation::ReadMetadata, false),
            (Service::Connectors, Operation::ReplaceTokens, false),
            (Service::Connectors, Operation::Retire, false),
        ];
        for (service, operation, allowed) in cases {
            assert_eq!(can(service, operation), allowed, "{service:?} {operation:?}");
        }
    }
}
