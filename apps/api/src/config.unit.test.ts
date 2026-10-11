import { expect, it } from "vitest";
import { ConfigError, loadConfig, loadMigrateConfig } from "./config.ts";

const valid = {
  API_DATABASE_URL: "postgres://user:pass@db.internal:5432/agora_api",
  REDIS_URL: "redis://cache.internal:6379",
};

// falha se: a API subir sem saber onde está o banco, ou se a mensagem não disser o nome da variável
it.each([
  { missing: "API_DATABASE_URL", env: { REDIS_URL: valid.REDIS_URL } },
  { missing: "REDIS_URL", env: { API_DATABASE_URL: valid.API_DATABASE_URL } },
])("recusa subir sem $missing e diz o nome dela", ({ missing, env }) => {
  expect(() => loadConfig(env)).toThrow(ConfigError);
  expect(() => loadConfig(env)).toThrow(missing);
});

it("lista todas as variáveis que faltam de uma vez", () => {
  expect(() => loadConfig({})).toThrow(/API_DATABASE_URL.*REDIS_URL/s);
});

it("variável obrigatória vazia conta como ausente", () => {
  expect(() => loadConfig({ ...valid, REDIS_URL: "" })).toThrow("REDIS_URL");
});

it("recusa PORT que não é número", () => {
  expect(() => loadConfig({ ...valid, PORT: "abc" })).toThrow("PORT");
});

it("usa os padrões quando só as obrigatórias estão definidas", () => {
  expect(loadConfig(valid)).toEqual({
    port: 3000,
    logLevel: "info",
    databaseUrl: "postgres://user:pass@db.internal:5432/agora_api",
    redisUrl: "redis://cache.internal:6379",
  });
});

it("lê PORT e LOG_LEVEL do ambiente", () => {
  expect(loadConfig({ ...valid, PORT: "8080", LOG_LEVEL: "debug" })).toMatchObject({ port: 8080, logLevel: "debug" });
});

it("o comando de migrations só exige o endereço do banco", () => {
  expect(loadMigrateConfig({ API_DATABASE_URL: valid.API_DATABASE_URL })).toEqual({
    databaseUrl: "postgres://user:pass@db.internal:5432/agora_api",
    migrationsDir: undefined,
  });
  expect(() => loadMigrateConfig({})).toThrow("API_DATABASE_URL");
});
