#![cfg(test)]
mod common;

use common::{TOKEN, run_the_binary};

// fails if: without the key and without the fake chosen, the Core starts with the fake embedder, whose vectors no
// search of the real model reads (#504); or refuses only after reaching its database and applying its migrations
#[tokio::test]
async fn without_the_key_nor_the_fake_chosen_the_binary_exits_before_its_database() {
    let tokens = format!("api={TOKEN}");

    let ended = run_the_binary(&[("CORE_CALLER_TOKENS", &tokens)]).await;

    assert_eq!(
        (ended.succeeded, ended.stderr.as_str(), ended.tables),
        (
            Some(false),
            "invalid configuration: CORE_OPENAI_API_KEY is missing; CORE_EMBEDDER=fake chooses the fake embedder, \
             never in production\n",
            0
        )
    );
}
