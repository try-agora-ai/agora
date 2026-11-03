//! Configuration, read from the environment once at startup and validated before anything else runs. Every problem
//! is reported at once, by variable name and never with its value.

use std::fmt;
use std::ops::RangeInclusive;
use std::time::Duration;

/// The text kept per document when `CORE_MAX_DOCUMENT_TEXT_BYTES` is absent: about 2 MB (#2, "Decisões já tomadas").
pub const DEFAULT_MAX_DOCUMENT_TEXT_BYTES: usize = 2_000_000;
/// The rows of a table (a CSV, a sheet) kept when `CORE_MAX_TABLE_ROWS` is absent: 50 thousand (#2, D2), with the
/// ceiling of text applying as well.
pub const DEFAULT_MAX_TABLE_ROWS: usize = 50_000;
/// How long a start waits for a collection or a field index whose creation the client stopped waiting for. Qdrant
/// applies them one at a time and finishes the ones whose caller left (#273): with many Cores starting at once on a
/// loaded machine, a creation waited more than the client's 5 s deadline, and finished later. Measured with two test
/// suites at once and half the cores busy (#367): a collection took up to 7.2 s, a field index up to 3.1 s and a whole
/// start up to 14.8 s, so 60 s holds a machine four times as loaded and still ends a Qdrant that stopped applying.
pub const DEFAULT_QDRANT_CREATION_WAIT: Duration = Duration::from_secs(60);
/// #507: how often the Core sweeps the index for chunks that writes and removals left behind, when
/// `CORE_INDEX_SWEEP_INTERVAL_SECONDS` is absent.
pub const DEFAULT_INDEX_SWEEP_INTERVAL: Duration = Duration::from_secs(600);
/// #507: how old a recorded write or a pending cleanup must be before the sweep takes it, when
/// `CORE_INDEX_SWEEP_GRACE_SECONDS` is absent: far longer than a write takes, so a sweep never races a live one even
/// beyond the lock it checks.
pub const DEFAULT_INDEX_SWEEP_GRACE: Duration = Duration::from_secs(900);
/// #507: what a period of the sweep can be. Shorter is a full round all the time; longer, a sweep nobody would notice.
const INDEX_SWEEP_INTERVAL_SECONDS: RangeInclusive<u64> = 60..=86_400;
/// #507: what a grace of the sweep can be. Shorter comes close to what a write takes; longer, up to where Postgres no
/// longer computes the date, turns the sweep off without a word.
const INDEX_SWEEP_GRACE_SECONDS: RangeInclusive<u64> = 60..=2_592_000;
/// A caller's token is a secret shared between two services; a short one could be guessed.
const MIN_TOKEN_LENGTH: usize = 32;

#[derive(Clone)]
pub struct Caller {
    pub name: String,
    pub token: String,
}

impl fmt::Debug for Caller {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Caller")
            .field("name", &self.name)
            .finish_non_exhaustive()
    }
}

/// The embedder the Core starts with. Chosen by `CORE_EMBEDDER`, never by the absence of the key (#504): the model
/// names the collection, and a forgotten secret would move every document written afterwards to the fake's one.
#[derive(Clone, PartialEq, Eq)]
pub enum EmbedderChoice {
    OpenAi {
        api_key: String,
    },
    /// The deterministic embedder of the tests, for development, the journeys and the smoke test of the image.
    Fake,
}

impl fmt::Debug for EmbedderChoice {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::OpenAi { .. } => f.write_str("OpenAi"),
            Self::Fake => f.write_str("Fake"),
        }
    }
}

#[derive(Clone)]
pub struct Config {
    pub port: u16,
    pub database_url: String,
    pub qdrant_url: String,
    pub qdrant_api_key: Option<String>,
    /// Prefix of the Qdrant collection names; the tests give each run its own.
    pub collection_prefix: String,
    pub callers: Vec<Caller>,
    pub max_document_text_bytes: usize,
    pub max_table_rows: usize,
    /// Not read from the environment; the tests shorten it.
    pub qdrant_creation_wait: Duration,
    pub embedder: EmbedderChoice,
    /// #507: the period of the sweep of the index.
    pub index_sweep_interval: Duration,
    /// #507: the age below which the sweep leaves a recorded write or a pending cleanup alone.
    pub index_sweep_grace: Duration,
}

/// Without the addresses and keys, which carry secrets.
impl fmt::Debug for Config {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Config")
            .field("port", &self.port)
            .field("collection_prefix", &self.collection_prefix)
            .field("callers", &self.callers)
            .field("max_document_text_bytes", &self.max_document_text_bytes)
            .field("max_table_rows", &self.max_table_rows)
            .field("embedder", &self.embedder)
            .field("index_sweep_interval", &self.index_sweep_interval)
            .field("index_sweep_grace", &self.index_sweep_grace)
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
        let required = |name: &str, problems: &mut Vec<String>| {
            read(name).unwrap_or_else(|| {
                problems.push(format!("{name} is missing"));
                String::new()
            })
        };

        let database_url = required("CORE_DATABASE_URL", &mut problems);
        let qdrant_url = required("QDRANT_URL", &mut problems);
        let port = match read("CORE_PORT") {
            None => 3100,
            Some(value) => value.parse().unwrap_or_else(|_| {
                problems.push("CORE_PORT is not a port number".to_string());
                0
            }),
        };
        let max_document_text_bytes = match read("CORE_MAX_DOCUMENT_TEXT_BYTES") {
            None => DEFAULT_MAX_DOCUMENT_TEXT_BYTES,
            Some(value) => match value.parse::<usize>() {
                Ok(bytes) if bytes > 0 => bytes,
                _ => {
                    problems.push("CORE_MAX_DOCUMENT_TEXT_BYTES is not a positive number of bytes".to_string());
                    0
                }
            },
        };
        let max_table_rows = match read("CORE_MAX_TABLE_ROWS") {
            None => DEFAULT_MAX_TABLE_ROWS,
            Some(value) => match value.parse::<usize>() {
                Ok(rows) if rows > 0 => rows,
                _ => {
                    problems.push("CORE_MAX_TABLE_ROWS is not a positive number of rows".to_string());
                    0
                }
            },
        };
        let mut seconds = |name: &str, default: Duration, allowed: RangeInclusive<u64>| match read(name) {
            None => default,
            Some(value) => match value.trim().parse::<u64>() {
                Ok(seconds) if allowed.contains(&seconds) => Duration::from_secs(seconds),
                _ => {
                    problems.push(format!(
                        "{name} must be a number of seconds from {} to {}",
                        allowed.start(),
                        allowed.end()
                    ));
                    default
                }
            },
        };
        let index_sweep_interval = seconds(
            "CORE_INDEX_SWEEP_INTERVAL_SECONDS",
            DEFAULT_INDEX_SWEEP_INTERVAL,
            INDEX_SWEEP_INTERVAL_SECONDS,
        );
        let index_sweep_grace = seconds(
            "CORE_INDEX_SWEEP_GRACE_SECONDS",
            DEFAULT_INDEX_SWEEP_GRACE,
            INDEX_SWEEP_GRACE_SECONDS,
        );
        let callers = match read("CORE_CALLER_TOKENS") {
            None => {
                problems.push("CORE_CALLER_TOKENS is missing".to_string());
                Vec::new()
            }
            Some(value) => parse_callers(&value, &mut problems),
        };
        let embedder = match read("CORE_EMBEDDER").as_deref().map(str::trim) {
            None | Some("openai") => match read("CORE_OPENAI_API_KEY") {
                Some(api_key) => EmbedderChoice::OpenAi { api_key },
                None => {
                    problems.push(
                        "CORE_OPENAI_API_KEY is missing; CORE_EMBEDDER=fake chooses the fake embedder, never in \
                         production"
                            .to_string(),
                    );
                    EmbedderChoice::Fake
                }
            },
            Some("fake") => EmbedderChoice::Fake,
            Some(_) => {
                problems.push("CORE_EMBEDDER is not openai or fake".to_string());
                EmbedderChoice::Fake
            }
        };

        if !problems.is_empty() {
            return Err(ConfigError(problems));
        }
        Ok(Self {
            port,
            database_url,
            qdrant_url,
            qdrant_api_key: read("QDRANT_API_KEY"),
            collection_prefix: "agora".to_string(),
            callers,
            max_document_text_bytes,
            max_table_rows,
            qdrant_creation_wait: DEFAULT_QDRANT_CREATION_WAIT,
            embedder,
            index_sweep_interval,
            index_sweep_grace,
        })
    }
}

/// `api=<token>,connectors=<token>`: one token per calling service, so a leaked token names its service.
fn parse_callers(value: &str, problems: &mut Vec<String>) -> Vec<Caller> {
    let mut callers: Vec<Caller> = Vec::new();
    for (index, pair) in value.split(',').enumerate() {
        let Some((name, token)) = pair.trim().split_once('=') else {
            problems.push(format!("CORE_CALLER_TOKENS entry {} is not name=token", index + 1));
            continue;
        };
        let (name, token) = (name.trim(), token.trim());
        if name.is_empty()
            || !name
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b == b'-' || b.is_ascii_digit())
        {
            problems.push(format!(
                "CORE_CALLER_TOKENS entry {} has an invalid service name",
                index + 1
            ));
        } else if token.len() < MIN_TOKEN_LENGTH {
            problems.push(format!(
                "CORE_CALLER_TOKENS: the token of {name} is shorter than {MIN_TOKEN_LENGTH}"
            ));
        } else if callers
            .iter()
            .any(|caller| caller.name == name || caller.token == token)
        {
            problems.push(format!("CORE_CALLER_TOKENS: {name} repeats a service name or a token"));
        } else {
            callers.push(Caller {
                name: name.to_string(),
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

    // fails if: the Core starts without its database, its index, a way to authenticate callers or the key of its
    // embedder
    #[test]
    fn every_missing_variable_is_named_at_once() {
        let error = config(&[]).unwrap_err();
        assert_eq!(
            error.0,
            vec![
                "CORE_DATABASE_URL is missing",
                "QDRANT_URL is missing",
                "CORE_CALLER_TOKENS is missing",
                "CORE_OPENAI_API_KEY is missing; CORE_EMBEDDER=fake chooses the fake embedder, never in production"
            ]
        );
    }

    // fails if: a missing key switches the Core to the fake embedder, which moves the documents to its collection
    // (#504)
    #[test]
    fn without_the_key_the_openai_embedder_is_refused() {
        let tokens = format!("api={TOKEN}");
        let base = [
            ("CORE_DATABASE_URL", "postgres://x/agora_core"),
            ("QDRANT_URL", "http://localhost:6334"),
            ("CORE_CALLER_TOKENS", tokens.as_str()),
        ];
        for chosen in [None, Some("openai"), Some(" ")] {
            let mut vars = base.to_vec();
            vars.extend(chosen.map(|value| ("CORE_EMBEDDER", value)));
            assert_eq!(
                config(&vars).err().map(|error| error.0),
                Some(vec![
                    "CORE_OPENAI_API_KEY is missing; CORE_EMBEDDER=fake chooses the fake embedder, never in production"
                        .to_string()
                ]),
                "CORE_EMBEDDER={chosen:?}"
            );
        }
    }

    // fails if: the fake embedder chosen on purpose still asks for the key, or the key turns it back into OpenAI
    #[test]
    fn the_fake_embedder_is_taken_only_when_chosen() {
        let tokens = format!("api={TOKEN}");
        let base = [
            ("CORE_DATABASE_URL", "postgres://x/agora_core"),
            ("QDRANT_URL", "http://localhost:6334"),
            ("CORE_CALLER_TOKENS", tokens.as_str()),
        ];
        let chosen = config(&[base[0], base[1], base[2], ("CORE_EMBEDDER", "fake")]).unwrap();
        assert_eq!(chosen.embedder, EmbedderChoice::Fake);
        let with_a_key = config(&[
            base[0],
            base[1],
            base[2],
            ("CORE_EMBEDDER", "fake"),
            ("CORE_OPENAI_API_KEY", "sk-zqsecretxv"),
        ])
        .unwrap();
        assert_eq!(with_a_key.embedder, EmbedderChoice::Fake);
    }

    // fails if: the key, with OpenAI chosen or by default, does not reach the OpenAI embedder, or shows in the Debug
    #[test]
    fn with_the_key_openai_is_the_default_embedder() {
        let tokens = format!("api={TOKEN}");
        let base = [
            ("CORE_DATABASE_URL", "postgres://x/agora_core"),
            ("QDRANT_URL", "http://localhost:6334"),
            ("CORE_CALLER_TOKENS", tokens.as_str()),
            ("CORE_OPENAI_API_KEY", "sk-zqsecretxv"),
        ];
        for chosen in [None, Some("openai")] {
            let mut vars = base.to_vec();
            vars.extend(chosen.map(|value| ("CORE_EMBEDDER", value)));
            let set = config(&vars).unwrap();
            assert_eq!(
                set.embedder,
                EmbedderChoice::OpenAi {
                    api_key: "sk-zqsecretxv".to_string()
                },
                "CORE_EMBEDDER={chosen:?}"
            );
            assert!(!format!("{set:?}").contains("zqsecretxv"));
        }
    }

    // fails if: a mistyped choice of embedder is taken as one of them, or reported apart from the other problems
    #[test]
    fn an_unknown_embedder_is_refused_with_the_other_problems() {
        assert_eq!(
            config(&[("CORE_EMBEDDER", "voyage"), ("CORE_OPENAI_API_KEY", "sk-zqsecretxv")])
                .err()
                .map(|error| error.0),
            Some(vec![
                "CORE_DATABASE_URL is missing".to_string(),
                "QDRANT_URL is missing".to_string(),
                "CORE_CALLER_TOKENS is missing".to_string(),
                "CORE_EMBEDDER is not openai or fake".to_string(),
            ])
        );
    }

    // fails if: a limit of rows that is not a positive number is taken
    #[test]
    fn the_limit_of_rows_is_a_positive_number() {
        let tokens = format!("api={TOKEN}");
        let base = [
            ("CORE_DATABASE_URL", "postgres://x/agora_core"),
            ("QDRANT_URL", "http://localhost:6334"),
            ("CORE_CALLER_TOKENS", tokens.as_str()),
            ("CORE_EMBEDDER", "fake"),
        ];
        for value in ["0", "-1", "many"] {
            let error = config(&[base[0], base[1], base[2], base[3], ("CORE_MAX_TABLE_ROWS", value)]).unwrap_err();
            assert_eq!(error.0, vec!["CORE_MAX_TABLE_ROWS is not a positive number of rows"]);
        }
        let set = config(&[base[0], base[1], base[2], base[3], ("CORE_MAX_TABLE_ROWS", "10")]).unwrap();
        assert_eq!(set.max_table_rows, 10);
    }

    // fails if: a short token, or one shared by two services, is accepted
    #[test]
    fn caller_tokens_are_long_and_one_per_service() {
        let base = [
            ("CORE_DATABASE_URL", "postgres://x/agora_core"),
            ("QDRANT_URL", "http://localhost:6334"),
            ("CORE_EMBEDDER", "fake"),
        ];
        let short = config(&[base[0], base[1], base[2], ("CORE_CALLER_TOKENS", "api=short")]).unwrap_err();
        assert_eq!(short.0, vec!["CORE_CALLER_TOKENS: the token of api is shorter than 32"]);

        let tokens = format!("api={TOKEN},connectors={TOKEN}");
        let shared = config(&[base[0], base[1], base[2], ("CORE_CALLER_TOKENS", &tokens)]).unwrap_err();
        assert_eq!(
            shared.0,
            vec!["CORE_CALLER_TOKENS: connectors repeats a service name or a token"]
        );

        let tokens = format!("api={TOKEN}");
        let ok = config(&[base[0], base[1], base[2], ("CORE_CALLER_TOKENS", &tokens)]).unwrap();
        assert_eq!(ok.callers.len(), 1);
        assert_eq!(ok.max_document_text_bytes, 2_000_000);
        assert_eq!(ok.max_table_rows, 50_000);
        assert!(!format!("{ok:?}").contains(TOKEN));
    }

    // fails if: the sweep of the index runs without a period or a grace, or with one that is not a number of seconds
    // within its limits: a huge period kills its task, a huge grace fails every round or turns it off in silence (#507)
    #[test]
    fn the_sweep_of_the_index_has_a_period_and_a_grace_within_limits() {
        let tokens = format!("api={TOKEN}");
        let base = [
            ("CORE_DATABASE_URL", "postgres://x/agora_core"),
            ("QDRANT_URL", "http://localhost:6334"),
            ("CORE_EMBEDDER", "fake"),
            ("CORE_CALLER_TOKENS", tokens.as_str()),
        ];
        let default = config(&base).unwrap();
        assert_eq!(
            (default.index_sweep_interval, default.index_sweep_grace),
            (Duration::from_secs(600), Duration::from_secs(900))
        );

        let mut vars = base.to_vec();
        vars.extend([
            ("CORE_INDEX_SWEEP_INTERVAL_SECONDS", "60"),
            ("CORE_INDEX_SWEEP_GRACE_SECONDS", " 120 "),
        ]);
        let set = config(&vars).unwrap();
        assert_eq!(
            (set.index_sweep_interval, set.index_sweep_grace),
            (Duration::from_secs(60), Duration::from_secs(120))
        );

        let mut vars = base.to_vec();
        vars.extend([
            ("CORE_INDEX_SWEEP_INTERVAL_SECONDS", "0"),
            ("CORE_INDEX_SWEEP_GRACE_SECONDS", "soon"),
        ]);
        assert_eq!(
            config(&vars).unwrap_err().0,
            vec![
                "CORE_INDEX_SWEEP_INTERVAL_SECONDS must be a number of seconds from 60 to 86400",
                "CORE_INDEX_SWEEP_GRACE_SECONDS must be a number of seconds from 60 to 2592000"
            ]
        );

        let refused = |interval: &'static str, grace: &'static str| {
            let mut vars = base.to_vec();
            vars.extend([
                ("CORE_INDEX_SWEEP_INTERVAL_SECONDS", interval),
                ("CORE_INDEX_SWEEP_GRACE_SECONDS", grace),
            ]);
            config(&vars).map(|_| ()).map_err(|problems| problems.0.len())
        };
        assert_eq!(refused("18446744073709551615", "1000000000000"), Err(2));
        assert_eq!(refused("1", "100000000000"), Err(2));
        assert_eq!(refused("59", "59"), Err(2));
        assert_eq!(refused("86401", "2592001"), Err(2));
        assert_eq!(refused("60", "60"), Ok(()));
        assert_eq!(refused("86400", "2592000"), Ok(()));
    }
}
