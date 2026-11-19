//! Configuration, read from the environment once at startup and validated before anything else runs. Every problem
//! is reported at once, by variable name and never with its value.

use std::fmt;

use crate::cipher::KEY_LENGTH;
use crate::policy::Service;

/// A caller's token is a secret shared between two services; a short one could be guessed.
const MIN_TOKEN_LENGTH: usize = 32;

#[derive(Clone)]
pub struct Caller {
    pub service: Service,
    pub token: String,
}

impl fmt::Debug for Caller {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Caller")
            .field("service", &self.service)
            .finish_non_exhaustive()
    }
}

#[derive(Clone)]
pub struct Config {
    pub port: u16,
    pub database_url: String,
    pub encryption_key: [u8; KEY_LENGTH],
    pub callers: Vec<Caller>,
    pub providers: Providers,
    /// #621: the hosts (`host:port`) of MCP servers the vault may reach over plain HTTP on this machine, for development
    /// and the tests, as the API's `TOOL_SERVER_ALLOWED_HOSTS` (ADR-0063). Empty, every one is `https` at a public address.
    pub mcp_allowed_hosts: Vec<String>,
}

/// Without the database address, the key and the tokens.
impl fmt::Debug for Config {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Config")
            .field("port", &self.port)
            .field("callers", &self.callers)
            .field("providers", &self.providers)
            .field("mcp_allowed_hosts", &self.mcp_allowed_hosts)
            .finish_non_exhaustive()
    }
}

/// The OAuth clients of the vault (#247). A provider left out is not offered: its operations answer
/// `provider_not_configured`, so the vault starts where the apps of #239 do not exist yet.
#[derive(Clone, Debug, Default)]
pub struct Providers {
    pub notion: Option<OAuthClient>,
    pub google: Option<OAuthClient>,
    /// #1165 (ADR-0133): the ChatGPT sign-in a subscription connects through, by device code.
    pub openai_codex: Option<CodexClient>,
}

/// #1165 (ADR-0133): the public client a ChatGPT subscription is signed in with, and where the sign-in is: the real one
/// by default, a fake one in tests. A public client has no secret.
#[derive(Clone, Debug)]
pub struct CodexClient {
    pub client_id: String,
    pub base_url: String,
}

const CODEX_BASE_URL: &str = "https://auth.openai.com";

/// `CREDENTIALS_OPENAI_CODEX_CLIENT_ID` turns the provider on; the base address can be another for a fake provider.
fn read_codex(read: &impl Fn(&str) -> Option<String>, problems: &mut Vec<String>) -> Option<CodexClient> {
    let client_id = read("CREDENTIALS_OPENAI_CODEX_CLIENT_ID")?;
    let base_url = read("CREDENTIALS_OPENAI_CODEX_BASE_URL").unwrap_or_else(|| CODEX_BASE_URL.to_string());
    if !(base_url.starts_with("https://") || base_url.starts_with("http://")) {
        problems.push("CREDENTIALS_OPENAI_CODEX_BASE_URL is not an http or https address".to_string());
    }
    Some(CodexClient {
        client_id,
        base_url: base_url.trim_end_matches('/').to_string(),
    })
}

/// One provider's client, and where its endpoints are: the real ones by default, a fake one in tests.
#[derive(Clone)]
pub struct OAuthClient {
    pub client_id: String,
    pub client_secret: String,
    pub authorize_url: String,
    pub token_url: String,
    /// Where the connected account is read, when the token's answer does not say it (Google's Drive `about`).
    pub account_url: Option<String>,
}

/// Without the client secret.
impl fmt::Debug for OAuthClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OAuthClient")
            .field("client_id", &self.client_id)
            .field("authorize_url", &self.authorize_url)
            .field("token_url", &self.token_url)
            .field("account_url", &self.account_url)
            .finish_non_exhaustive()
    }
}

/// The variables of one provider: `<PREFIX>_CLIENT_ID` and `<PREFIX>_CLIENT_SECRET` together, and each endpoint
/// overridable, for a fake provider.
struct ProviderVariables {
    prefix: &'static str,
    authorize_url: &'static str,
    token_url: &'static str,
    account_url: Option<&'static str>,
}

const NOTION: ProviderVariables = ProviderVariables {
    prefix: "CREDENTIALS_NOTION",
    authorize_url: "https://api.notion.com/v1/oauth/authorize",
    token_url: "https://api.notion.com/v1/oauth/token",
    account_url: None,
};

const GOOGLE: ProviderVariables = ProviderVariables {
    prefix: "CREDENTIALS_GOOGLE",
    authorize_url: "https://accounts.google.com/o/oauth2/v2/auth",
    token_url: "https://oauth2.googleapis.com/token",
    account_url: Some("https://www.googleapis.com/drive/v3/about?fields=user"),
};

fn read_provider(
    read: &impl Fn(&str) -> Option<String>,
    variables: &ProviderVariables,
    problems: &mut Vec<String>,
) -> Option<OAuthClient> {
    let prefix = variables.prefix;
    let client_id = read(&format!("{prefix}_CLIENT_ID"));
    let client_secret = read(&format!("{prefix}_CLIENT_SECRET"));
    let (client_id, client_secret) = match (client_id, client_secret) {
        (None, None) => return None,
        (Some(id), Some(secret)) => (id, secret),
        (Some(_), None) => {
            problems.push(format!(
                "{prefix}_CLIENT_SECRET is missing while {prefix}_CLIENT_ID is set"
            ));
            return None;
        }
        (None, Some(_)) => {
            problems.push(format!(
                "{prefix}_CLIENT_ID is missing while {prefix}_CLIENT_SECRET is set"
            ));
            return None;
        }
    };
    let mut url = |suffix: &str, default: &str| {
        let name = format!("{prefix}_{suffix}");
        let value = read(&name).unwrap_or_else(|| default.to_string());
        if !(value.starts_with("https://") || value.starts_with("http://")) {
            problems.push(format!("{name} is not an http or https address"));
        }
        value
    };
    let authorize_url = url("AUTHORIZE_URL", variables.authorize_url);
    let token_url = url("TOKEN_URL", variables.token_url);
    let account_url = variables.account_url.map(|default| url("ACCOUNT_URL", default));
    Some(OAuthClient {
        client_id,
        client_secret,
        authorize_url,
        token_url,
        account_url,
    })
}

#[derive(Debug)]
pub struct ConfigError(pub Vec<String>);

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "invalid configuration: {}", self.0.join("; "))
    }
}

impl std::error::Error for ConfigError {}

impl Config {
    /// Reads the configuration through `var`, which returns the value of an environment variable.
    pub fn from_env(var: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let mut problems = Vec::new();
        let read = |name: &str| var(name).filter(|value| !value.trim().is_empty());

        let database_url = read("CREDENTIALS_DATABASE_URL").unwrap_or_else(|| {
            problems.push("CREDENTIALS_DATABASE_URL is missing".to_string());
            String::new()
        });
        // Without the key the vault could neither seal nor open a token: it does not start.
        let encryption_key = match read("CREDENTIALS_ENCRYPTION_KEY") {
            None => {
                problems.push("CREDENTIALS_ENCRYPTION_KEY is missing".to_string());
                [0; KEY_LENGTH]
            }
            Some(value) => decode_key(value.trim()).unwrap_or_else(|| {
                problems.push(format!(
                    "CREDENTIALS_ENCRYPTION_KEY is not {KEY_LENGTH} bytes written as {} hexadecimal characters",
                    KEY_LENGTH * 2
                ));
                [0; KEY_LENGTH]
            }),
        };
        let port = match read("CREDENTIALS_PORT") {
            None => 3200,
            Some(value) => value.parse().unwrap_or_else(|_| {
                problems.push("CREDENTIALS_PORT is not a port number".to_string());
                0
            }),
        };
        let callers = match read("CREDENTIALS_CALLER_TOKENS") {
            None => {
                problems.push("CREDENTIALS_CALLER_TOKENS is missing".to_string());
                Vec::new()
            }
            Some(value) => parse_callers(&value, &mut problems),
        };

        let providers = Providers {
            notion: read_provider(&read, &NOTION, &mut problems),
            google: read_provider(&read, &GOOGLE, &mut problems),
            openai_codex: read_codex(&read, &mut problems),
        };

        let mcp_allowed_hosts: Vec<String> = read("CREDENTIALS_MCP_ALLOWED_HOSTS")
            .unwrap_or_default()
            .split(',')
            .map(str::trim)
            .filter(|host| !host.is_empty())
            .map(str::to_string)
            .collect();
        // ADR-0077: the vault has no environment name to refuse the list in production with, so it refuses any host of
        // another machine: plain HTTP to a fake server is for development and the tests only.
        if !mcp_allowed_hosts.iter().all(|host| is_local_host(host)) {
            problems.push(
                "CREDENTIALS_MCP_ALLOWED_HOSTS names a host other than this machine's (127.0.0.1, [::1] or localhost, with a port)"
                    .to_string(),
            );
        }

        if !problems.is_empty() {
            return Err(ConfigError(problems));
        }
        Ok(Self {
            port,
            database_url,
            encryption_key,
            callers,
            providers,
            mcp_allowed_hosts,
        })
    }
}

/// `127.0.0.1:<port>`, `[::1]:<port>` or `localhost:<port>`, as a URL's `host:port` writes them.
fn is_local_host(host: &str) -> bool {
    host.rsplit_once(':')
        .is_some_and(|(name, port)| matches!(name, "127.0.0.1" | "[::1]" | "localhost") && port.parse::<u16>().is_ok())
}

/// 64 hexadecimal characters, as `openssl rand -hex 32` writes them.
fn decode_key(text: &str) -> Option<[u8; KEY_LENGTH]> {
    if text.len() != KEY_LENGTH * 2 || !text.is_ascii() {
        return None;
    }
    let mut key = [0; KEY_LENGTH];
    for (byte, pair) in key.iter_mut().zip(text.as_bytes().chunks(2)) {
        let pair = std::str::from_utf8(pair).ok()?;
        *byte = u8::from_str_radix(pair, 16).ok()?;
    }
    Some(key)
}

/// `api=<token>,connectors=<token>,run-worker=<token>`: one token per calling service, so a leaked token names its service, and only
/// the services that `policy` knows.
fn parse_callers(value: &str, problems: &mut Vec<String>) -> Vec<Caller> {
    let mut callers: Vec<Caller> = Vec::new();
    for (index, pair) in value.split(',').enumerate() {
        let Some((name, token)) = pair.trim().split_once('=') else {
            problems.push(format!(
                "CREDENTIALS_CALLER_TOKENS entry {} is not name=token",
                index + 1
            ));
            continue;
        };
        let (name, token) = (name.trim(), token.trim());
        let Some(service) = Service::parse(name) else {
            problems.push(format!(
                "CREDENTIALS_CALLER_TOKENS entry {} names a service other than api, connectors or run-worker",
                index + 1
            ));
            continue;
        };
        if token.len() < MIN_TOKEN_LENGTH {
            problems.push(format!(
                "CREDENTIALS_CALLER_TOKENS: the token of {name} is shorter than {MIN_TOKEN_LENGTH}"
            ));
        } else if callers
            .iter()
            .any(|caller| caller.service == service || caller.token == token)
        {
            problems.push(format!(
                "CREDENTIALS_CALLER_TOKENS: {name} repeats a service name or a token"
            ));
        } else {
            callers.push(Caller {
                service,
                token: token.to_string(),
            });
        }
    }
    callers
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn config(vars: &[(&str, &str)]) -> Result<Config, ConfigError> {
        let vars: HashMap<String, String> = vars.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        Config::from_env(|name| vars.get(name).cloned())
    }

    const TOKEN: &str = "a-token-of-at-least-thirty-two-characters";
    const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    // fails if: the vault starts without its database, its key or a way to authenticate callers
    #[test]
    fn every_missing_variable_is_named_at_once() {
        let error = config(&[]).unwrap_err();
        assert_eq!(
            error.0,
            vec![
                "CREDENTIALS_DATABASE_URL is missing",
                "CREDENTIALS_ENCRYPTION_KEY is missing",
                "CREDENTIALS_CALLER_TOKENS is missing"
            ]
        );
    }

    // fails if: a key of the wrong size or not in hexadecimal is accepted, or its value is quoted in the error
    #[test]
    fn a_malformed_key_is_refused_without_quoting_it() {
        let tokens = format!("api={TOKEN}");
        for key in [
            "zz112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
            "0011",
            &KEY[..62],
        ] {
            let error = config(&[
                ("CREDENTIALS_DATABASE_URL", "postgres://x/agora_credentials"),
                ("CREDENTIALS_ENCRYPTION_KEY", key),
                ("CREDENTIALS_CALLER_TOKENS", &tokens),
            ])
            .unwrap_err();
            assert_eq!(
                error.0,
                vec!["CREDENTIALS_ENCRYPTION_KEY is not 32 bytes written as 64 hexadecimal characters"]
            );
            assert!(!error.to_string().contains(key));
        }
    }

    // fails if: a short token, one shared by two services or an unknown service is accepted, or Debug prints a secret
    #[test]
    fn caller_tokens_are_long_one_per_service_and_of_known_services() {
        let base = [
            ("CREDENTIALS_DATABASE_URL", "postgres://x/agora_credentials"),
            ("CREDENTIALS_ENCRYPTION_KEY", KEY),
        ];
        let short = config(&[base[0], base[1], ("CREDENTIALS_CALLER_TOKENS", "api=short")]).unwrap_err();
        assert_eq!(
            short.0,
            vec!["CREDENTIALS_CALLER_TOKENS: the token of api is shorter than 32"]
        );

        let tokens = format!("api={TOKEN},connectors={TOKEN}");
        let shared = config(&[base[0], base[1], ("CREDENTIALS_CALLER_TOKENS", &tokens)]).unwrap_err();
        assert_eq!(
            shared.0,
            vec!["CREDENTIALS_CALLER_TOKENS: connectors repeats a service name or a token"]
        );

        let tokens = format!("web={TOKEN}");
        let unknown = config(&[base[0], base[1], ("CREDENTIALS_CALLER_TOKENS", &tokens)]).unwrap_err();
        assert_eq!(
            unknown.0,
            vec!["CREDENTIALS_CALLER_TOKENS entry 1 names a service other than api, connectors or run-worker"]
        );

        let tokens = format!("api={TOKEN}");
        let ok = config(&[base[0], base[1], ("CREDENTIALS_CALLER_TOKENS", &tokens)]).unwrap();
        assert_eq!(ok.callers.len(), 1);
        assert_eq!(ok.port, 3200);
        assert_eq!(ok.encryption_key[..2], [0x00, 0x11]);
        let printed = format!("{ok:?}");
        assert!(
            !printed.contains(TOKEN) && !printed.contains("agora_credentials"),
            "{printed}"
        );
    }

    // fails if: the vault starts with a host of another machine in the hosts it may reach over plain HTTP, or quotes it
    // (#621, ADR-0077: only development and the tests use the list)
    #[test]
    fn only_hosts_of_this_machine_may_be_reached_over_plain_http() {
        let tokens = format!("api={TOKEN}");
        let base = [
            ("CREDENTIALS_DATABASE_URL", "postgres://x/agora_credentials"),
            ("CREDENTIALS_ENCRYPTION_KEY", KEY),
            ("CREDENTIALS_CALLER_TOKENS", tokens.as_str()),
        ];
        let local = "127.0.0.1:4100, [::1]:4101,localhost:4102";
        let ok = config(&[base[0], base[1], base[2], ("CREDENTIALS_MCP_ALLOWED_HOSTS", local)]).unwrap();
        assert_eq!(
            ok.mcp_allowed_hosts,
            vec!["127.0.0.1:4100", "[::1]:4101", "localhost:4102"]
        );

        for hosts in [
            "mcp.zqhostcanary.example:443",
            "127.0.0.1:4100,10.0.0.5:80",
            "169.254.169.254:80",
            "localhost",
            "127.0.0.1",
            "localhost.zqhostcanary.example:80",
        ] {
            let error = config(&[base[0], base[1], base[2], ("CREDENTIALS_MCP_ALLOWED_HOSTS", hosts)]).unwrap_err();
            assert_eq!(
                error.0,
                vec![
                    "CREDENTIALS_MCP_ALLOWED_HOSTS names a host other than this machine's (127.0.0.1, [::1] or localhost, with a port)"
                ],
                "{hosts}"
            );
            assert!(!error.to_string().contains("zqhostcanary") && !error.to_string().contains("10.0.0.5"));
        }
    }

    // fails if: half a client is accepted, an endpoint is not an address, or Debug prints the client secret
    #[test]
    fn a_provider_is_its_id_and_secret_together_and_debug_hides_the_secret() {
        let tokens = format!("api={TOKEN}");
        let base = [
            ("CREDENTIALS_DATABASE_URL", "postgres://x/agora_credentials"),
            ("CREDENTIALS_ENCRYPTION_KEY", KEY),
            ("CREDENTIALS_CALLER_TOKENS", tokens.as_str()),
        ];
        let without = config(&base).unwrap();
        assert!(without.providers.notion.is_none() && without.providers.google.is_none());

        let half = config(&[base[0], base[1], base[2], ("CREDENTIALS_NOTION_CLIENT_ID", "notion-id")]).unwrap_err();
        assert_eq!(
            half.0,
            vec!["CREDENTIALS_NOTION_CLIENT_SECRET is missing while CREDENTIALS_NOTION_CLIENT_ID is set"]
        );

        let bad_url = config(&[
            base[0],
            base[1],
            base[2],
            ("CREDENTIALS_GOOGLE_CLIENT_ID", "google-id"),
            ("CREDENTIALS_GOOGLE_CLIENT_SECRET", "google-secret-zqcanary"),
            ("CREDENTIALS_GOOGLE_TOKEN_URL", "ftp://token"),
        ])
        .unwrap_err();
        assert_eq!(
            bad_url.0,
            vec!["CREDENTIALS_GOOGLE_TOKEN_URL is not an http or https address"]
        );

        let ok = config(&[
            base[0],
            base[1],
            base[2],
            ("CREDENTIALS_GOOGLE_CLIENT_ID", "google-id"),
            ("CREDENTIALS_GOOGLE_CLIENT_SECRET", "google-secret-zqcanary"),
        ])
        .unwrap();
        let google = ok.providers.google.clone().unwrap();
        assert_eq!(google.token_url, "https://oauth2.googleapis.com/token");
        assert_eq!(
            google.account_url.as_deref(),
            Some("https://www.googleapis.com/drive/v3/about?fields=user")
        );
        let printed = format!("{ok:?}");
        assert!(
            printed.contains("google-id") && !printed.contains("zqcanary"),
            "{printed}"
        );
    }
}
