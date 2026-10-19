//! Prints the JSON Schema of the vault's HTTP contract; `bun run core:schemas` writes it and turns it into Zod.

use std::io::Write;
use std::process::ExitCode;

fn main() -> ExitCode {
    let schema = agora_credentials::contract::json_schema();
    match serde_json::to_string_pretty(&schema) {
        Ok(text) => match writeln!(std::io::stdout(), "{text}") {
            Ok(()) => ExitCode::SUCCESS,
            Err(_) => ExitCode::FAILURE,
        },
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
