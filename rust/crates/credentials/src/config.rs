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
}

/// Without the database address, the key and the tokens.
impl fmt::Debug for Config {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Config")
            .field("port", &self.port)
            .field("callers", &self.callers)
            .finish_non_exhaustive()
    }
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

        if !problems.is_empty() {
            return Err(ConfigError(problems));
        }
        Ok(Self {
            port,
            database_url,
            encryption_key,
            callers,
        })
    }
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

/// `api=<token>,connectors=<token>`: one token per calling service, so a leaked token names its service, and only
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
                "CREDENTIALS_CALLER_TOKENS entry {} names a service other than api or connectors",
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
            vec!["CREDENTIALS_CALLER_TOKENS entry 1 names a service other than api or connectors"]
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
}
