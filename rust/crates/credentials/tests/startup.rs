//! The vault's binary, started as in production: by its environment only.
#![cfg(test)]

use std::process::Command;

const KEY_CANARY: &str = "zqcanarykeyzq";

fn start(key: Option<&str>) -> std::process::Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_agora-credentials"));
    command
        .env_clear()
        .env(
            "CREDENTIALS_DATABASE_URL",
            "postgres://agora:agora@127.0.0.1:1/agora_credentials",
        )
        .env(
            "CREDENTIALS_CALLER_TOKENS",
            "api=test-token-of-the-api-service-0000000000",
        );
    if let Some(key) = key {
        command.env("CREDENTIALS_ENCRYPTION_KEY", key);
    }
    command.output().expect("run the vault's binary")
}

// fails if: the vault starts without its key, or stops without saying which variable is missing
#[test]
fn without_the_key_the_vault_exits_naming_it() {
    let output = start(None);

    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!(output.status.code(), Some(1), "{stderr}");
    assert_eq!(
        stderr.trim(),
        "invalid configuration: CREDENTIALS_ENCRYPTION_KEY is missing"
    );
}

// fails if: a malformed key is accepted, or its value is printed when the vault refuses it
#[test]
fn with_a_malformed_key_the_vault_exits_without_printing_it() {
    let output = start(Some(KEY_CANARY));

    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert_eq!(output.status.code(), Some(1), "{stderr}");
    assert_eq!(
        stderr.trim(),
        "invalid configuration: CREDENTIALS_ENCRYPTION_KEY is not 32 bytes written as 64 hexadecimal characters"
    );
    assert!(!stderr.contains(KEY_CANARY) && !stdout.contains(KEY_CANARY));
}
