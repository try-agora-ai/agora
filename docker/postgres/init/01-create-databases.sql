-- One database per service, all on the same server at first.
-- Each new service gets its database here and, in .env.example, its address variable.
CREATE DATABASE agora_api;
CREATE DATABASE agora_core;
CREATE DATABASE agora_connectors;
CREATE DATABASE agora_credentials;
-- #1043: the meeting bot (Attendee), only for the `calls` profile. Its development settings fix this role and database.
CREATE ROLE attendee_development_user LOGIN PASSWORD 'attendee_development_user';
CREATE DATABASE attendee_development OWNER attendee_development_user;
