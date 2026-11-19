//! Which calling service may do what (#243). Denies by default: a pair left out here is refused.

use crate::contract::Provider;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Service {
    Api,
    Connectors,
    /// #382: the Run Worker, which calls a Tool's MCP server with its token during a run (ADR-0063).
    RunWorker,
}

impl Service {
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "api" => Some(Self::Api),
            "connectors" => Some(Self::Connectors),
            "run-worker" => Some(Self::RunWorker),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Api => "api",
            Self::Connectors => "connectors",
            Self::RunWorker => "run-worker",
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
    /// #621: the start of an authorization at a remote MCP server.
    McpAuthorizationUrl,
    /// #628: the exchange of its code for the Connection's credential.
    McpConnect,
    /// #673: a member's own authorization at a Tool's server.
    McpPersonalAuthorizationUrl,
    /// #1165: the start of a device code for a subscription, and each poll of it.
    DeviceAuthorization,
    DeviceAuthorizationPoll,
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
            Self::McpAuthorizationUrl => "mcp_authorization_url",
            Self::McpConnect => "mcp_connect",
            Self::McpPersonalAuthorizationUrl => "mcp_personal_authorization_url",
            Self::DeviceAuthorization => "device_authorization",
            Self::DeviceAuthorizationPoll => "device_authorization_poll",
        }
    }
}

/// The API runs the OAuth flow, the reconnection included (#255), and manages the credential, and never sees a token;
/// only the Connectors and the Run Worker read an access token, each of the providers `may_read_token_of` gives it.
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
                | Operation::McpAuthorizationUrl
                | Operation::McpConnect
                | Operation::McpPersonalAuthorizationUrl
                | Operation::DeviceAuthorization
                | Operation::DeviceAuthorizationPoll
        ) | (Service::Connectors | Service::RunWorker, Operation::ReadAccessToken)
    )
}

/// #382 (ADR-0063, amending ADR-0043): whose tokens a reader may read. The Connectors read the sources' (Notion,
/// Google Drive), and the Run Worker the Tools' (`mcp`) and, #1165 (ADR-0133), the subscriptions' (`openai_codex`); the
/// API none.
pub fn may_read_token_of(service: Service, provider: Provider) -> bool {
    matches!(
        (service, provider),
        (Service::Connectors, Provider::Notion | Provider::GoogleDrive)
            | (Service::RunWorker, Provider::Mcp | Provider::OpenaiCodex)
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
            (Service::Api, Operation::McpAuthorizationUrl, true),
            (Service::Connectors, Operation::McpAuthorizationUrl, false),
            (Service::RunWorker, Operation::McpAuthorizationUrl, false),
            (Service::Api, Operation::McpConnect, true),
            (Service::Connectors, Operation::McpConnect, false),
            (Service::RunWorker, Operation::McpConnect, false),
            (Service::Api, Operation::McpPersonalAuthorizationUrl, true),
            (Service::Connectors, Operation::McpPersonalAuthorizationUrl, false),
            (Service::RunWorker, Operation::McpPersonalAuthorizationUrl, false),
            (Service::Connectors, Operation::Reconnect, false),
            (Service::Connectors, Operation::Invalidate, false),
            (Service::Connectors, Operation::AuthorizationUrl, false),
            (Service::Connectors, Operation::Connect, false),
            (Service::Connectors, Operation::ReadAccessToken, true),
            (Service::Connectors, Operation::Store, false),
            (Service::Connectors, Operation::ReadMetadata, false),
            (Service::Connectors, Operation::ReplaceTokens, false),
            (Service::Connectors, Operation::Retire, false),
            (Service::RunWorker, Operation::ReadAccessToken, true),
            (Service::RunWorker, Operation::Store, false),
            (Service::RunWorker, Operation::ReadMetadata, false),
            (Service::RunWorker, Operation::ReplaceTokens, false),
            (Service::RunWorker, Operation::Retire, false),
            (Service::RunWorker, Operation::AuthorizationUrl, false),
            (Service::RunWorker, Operation::Connect, false),
            (Service::RunWorker, Operation::Reconnect, false),
            (Service::RunWorker, Operation::Invalidate, false),
            (Service::Api, Operation::DeviceAuthorization, true),
            (Service::Api, Operation::DeviceAuthorizationPoll, true),
            (Service::Connectors, Operation::DeviceAuthorization, false),
            (Service::Connectors, Operation::DeviceAuthorizationPoll, false),
            (Service::RunWorker, Operation::DeviceAuthorization, false),
            (Service::RunWorker, Operation::DeviceAuthorizationPoll, false),
        ];
        for (service, operation, allowed) in cases {
            assert_eq!(can(service, operation), allowed, "{service:?} {operation:?}");
        }
    }

    // fails if: the Run Worker reads a source's token, the Connectors a Tool's, or the API any (#382)
    #[test]
    fn each_reader_reads_only_the_tokens_of_its_providers() {
        let cases = [
            (Service::RunWorker, Provider::Mcp, true),
            (Service::RunWorker, Provider::Notion, false),
            (Service::RunWorker, Provider::GoogleDrive, false),
            (Service::Connectors, Provider::Notion, true),
            (Service::Connectors, Provider::GoogleDrive, true),
            (Service::Connectors, Provider::Mcp, false),
            (Service::Api, Provider::Mcp, false),
            (Service::Api, Provider::Notion, false),
            (Service::RunWorker, Provider::OpenaiCodex, true),
            (Service::Connectors, Provider::OpenaiCodex, false),
            (Service::Api, Provider::OpenaiCodex, false),
        ];
        for (service, provider, allowed) in cases {
            assert_eq!(
                may_read_token_of(service, provider),
                allowed,
                "{service:?} {provider:?}"
            );
        }
    }
}
