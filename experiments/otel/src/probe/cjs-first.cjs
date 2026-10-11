// Faz o papel de uma dependência CommonJS que carrega `http` com require() — é o que o
// @grpc/grpc-js, usado pelo cliente e pelo worker do Temporal, faz.
require("node:http");
process.env.SPIKE_CJS_FIRST = "1";
