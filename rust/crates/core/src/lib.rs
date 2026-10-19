//! Ágora's data core (ADR-0012): data sources, documents split into chunks and embedded, and the search inside a
//! filter that the caller can never leave out.

pub mod config;
pub mod contract;
pub mod embedder;
mod extract;
mod filter;
pub mod http;
pub mod ids;
mod index;
pub mod service;
mod split;
mod store;
pub mod telemetry;
