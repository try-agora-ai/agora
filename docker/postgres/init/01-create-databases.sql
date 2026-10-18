-- One database per service, all on the same server at first.
-- Each new service gets its database here and, in .env.example, its address variable.
CREATE DATABASE agora_api;
CREATE DATABASE agora_core;
CREATE DATABASE agora_connectors;
CREATE DATABASE agora_credentials;
