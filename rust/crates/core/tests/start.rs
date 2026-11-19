#![cfg(test)]
mod common;

use common::{TOKEN, run_the_binary, run_the_binary_after};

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

// fails if: the Core starts, and applies its migrations, on a Postgres whose `vector` extension is older than the one
// its search needs: staging and production run the Railway template's image, not a pinned one (#1128, ADR-0128)
#[tokio::test]
async fn with_the_vector_extension_below_the_minimum_the_binary_exits_before_its_migrations() {
    let tokens = format!("api={TOKEN}");

    let ended = run_the_binary_after(
        &[
            "CREATE EXTENSION vector",
            // The images carry only the newest install script: an older installed version is set in the catalog.
            "UPDATE pg_extension SET extversion = '0.7.4' WHERE extname = 'vector'",
        ],
        &[("CORE_CALLER_TOKENS", &tokens), ("CORE_EMBEDDER", "fake")],
    )
    .await;

    assert_eq!((ended.succeeded, ended.tables), (Some(false), 0));
    assert!(
        ended.stdout.contains(
            "the vector extension of the database is 0.7.4, below the minimum 0.8.6: run ALTER EXTENSION vector UPDATE"
        ),
        "{}",
        ended.stdout
    );
}
