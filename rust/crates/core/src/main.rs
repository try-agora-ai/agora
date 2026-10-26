use std::process::ExitCode;
use std::sync::Arc;

use agora_core::config::{Config, EmbedderChoice};
use agora_core::embedder::{Embedder, FakeEmbedder, OpenAiEmbedder};
use agora_core::service::Core;
use agora_core::telemetry::Telemetry;

#[tokio::main]
async fn main() -> ExitCode {
    let config = match Config::from_env(|name| std::env::var(name).ok()) {
        Ok(config) => config,
        Err(error) => {
            eprintln!("{error}");
            return ExitCode::FAILURE;
        }
    };
    let telemetry = match Telemetry::init() {
        Ok(telemetry) => telemetry,
        Err(error) => {
            eprintln!("telemetry: {error}");
            return ExitCode::FAILURE;
        }
    };
    let code = match run(config).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            tracing::error!(error = %error, "the core stopped");
            ExitCode::FAILURE
        }
    };
    let _ = tokio::task::spawn_blocking(move || telemetry.shutdown()).await;
    code
}

async fn run(config: Config) -> Result<(), Box<dyn std::error::Error>> {
    let embedder: Arc<dyn Embedder> = match &config.embedder {
        EmbedderChoice::OpenAi { api_key } => Arc::new(OpenAiEmbedder::new(api_key.clone())),
        EmbedderChoice::Fake => {
            tracing::warn!("CORE_EMBEDDER is fake: embedding with the fake embedder of the tests");
            Arc::new(FakeEmbedder::default())
        }
    };
    let model = embedder.model().to_string();
    let core = Arc::new(Core::start(&config, embedder).await?);
    let app = agora_core::http::router(core.clone(), config.callers.clone());
    let listener = tokio::net::TcpListener::bind(("0.0.0.0", config.port)).await?;
    tracing::info!(
        port = config.port,
        embedder = model,
        collection = core.collection(),
        "core listening"
    );
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn shutdown_signal() {
    let interrupt = tokio::signal::ctrl_c();
    #[cfg(unix)]
    {
        let mut terminate = match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(signal) => signal,
            Err(_) => {
                let _ = interrupt.await;
                return;
            }
        };
        tokio::select! {
            _ = interrupt => {}
            _ = terminate.recv() => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = interrupt.await;
    }
}
