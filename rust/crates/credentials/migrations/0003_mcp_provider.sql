-- #382 (ADR-0063): the token of a Tool's Connection to a remote MCP server, kept alone, with no refresh token nor end.
ALTER TABLE credential DROP CONSTRAINT credential_provider_check;
ALTER TABLE credential ADD CONSTRAINT credential_provider_check CHECK (provider IN ('notion', 'google_drive', 'mcp'));
