#![cfg(test)]
// fails if: the committed JSON Schema, from which the Zod of packages/contracts is made, is not what the Rust types
// print (a hand edit, or a type changed without `bun run core:schemas`)
#[test]
fn the_committed_json_schema_is_what_the_rust_types_print() {
    let committed =
        std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/schema/credentials-api.json")).unwrap();
    let mut committed: serde_json::Value = serde_json::from_str(&committed).unwrap();
    // The hash of the Rust files is added by the script, which reads them; it is checked by `bun run verify`.
    committed.as_object_mut().unwrap().remove("x-agora-source-sha256");

    assert_eq!(
        committed,
        agora_credentials::contract::json_schema(),
        "run `bun run core:schemas` and commit the result"
    );
}
