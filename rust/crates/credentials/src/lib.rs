//! Connection Credentials (ADR-0012): the vault of the OAuth tokens of each Connection, sealed before they reach
//! its own database. It alone knows each provider's client: it builds the authorization address, exchanges the code
//! and renews the access token (#247). Only the Connectors read an access token back; the API runs the flow, stores,
//! replaces, reads the metadata and retires.

pub mod cipher;
mod codex;
pub mod config;
pub mod contract;
mod device_store;
mod egress;
pub mod http;
pub mod ids;
mod mcp_oauth;
mod mcp_store;
pub mod oauth;
pub mod policy;
pub mod service;
mod store;
pub mod telemetry;
