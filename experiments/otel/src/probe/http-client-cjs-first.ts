// Mesma sonda, mas com um require("http") em CommonJS avaliado antes, no mesmo grafo de imports
// estáticos (com `await import()` separado o defeito não aparece).
import "./cjs-first.cjs";
import "./http-client.ts";
