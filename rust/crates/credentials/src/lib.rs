//! Connection Credentials (ADR-0012): the vault of the OAuth tokens of each Connection, sealed before they reach
//! its own database. Only the Connectors read an access token back; the API stores, replaces, reads the metadata
//! and retires.

pub mod cipher;
pub mod config;
pub mod contract;
pub mod http;
pub mod ids;
pub mod policy;
pub mod service;
mod store;
pub mod telemetry;
