// Testa o supervisor do `pnpm dev` com processos de mentira que imitam `pnpm --filter <pacote> dev`:
// um intermediário que não repassa o sinal e um neto que é quem de fato segura a porta.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const superviseUrl = new URL("./supervise.mjs", import.meta.url).href;
const cwd = fileURLToPath(new URL("./", import.meta.url));

// O neto herda a saída e fica vivo até ser morto.
const grandchild = `setInterval(() => {}, 1000); console.log("neto " + process.pid);`;

/** Intermediário que sobe um neto e, se `exitCode` vier, cai com esse código ao receber SIGUSR2. */
function wrapper(name, exitCode) {
  const fall =
    exitCode === undefined
      ? ""
      : `process.on("SIGUSR2", () => process.exit(${exitCode})); console.log("intermediario " + process.pid);`;
  const source = `
    ${fall}
    require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: "inherit" });
  `;
  return { name, command: process.execPath, args: ["-e", source] };
}

/** Sobe o supervisor num processo à parte e acompanha a saída, que só fecha quando o último descendente morre. */
function startSupervisor(commands, options = {}) {
  const source = `const { supervise } = await import(${JSON.stringify(superviseUrl)}); supervise(${JSON.stringify(commands)}, ${JSON.stringify(options)});`;
  const supervisor = spawn(process.execPath, ["--input-type=module", "-e", source], {
    cwd,
    stdio: ["ignore", "pipe", "inherit"],
  });

  let output = "";
  const waiters = [];
  const grandchildren = () => [...output.matchAll(/^neto (\d+)$/gm)].map((match) => Number(match[1]));
  supervisor.stdout.setEncoding("utf8");
  supervisor.stdout.on("data", (chunk) => {
    output += chunk;
    for (const waiter of waiters.splice(0)) waiter();
  });

  const exited = new Promise((resolve) => supervisor.on("exit", (code, signal) => resolve({ code, signal })));
  const outputClosed = new Promise((resolve) => supervisor.stdout.on("close", resolve));

  return {
    supervisor,
    grandchildren,
    /** Espera os `count` netos avisarem que estão no ar. */
    async ready(count) {
      while (grandchildren().length < count) await new Promise((resolve) => waiters.push(resolve));
    },
    /** Faz cair o intermediário criado com `exitCode`. */
    fall() {
      const match = /^intermediario (\d+)$/m.exec(output);
      assert.ok(match, "o intermediário não avisou o pid");
      process.kill(Number(match[1]), "SIGUSR2");
    },
    /**
     * Espera o supervisor sair e todos os descendentes fecharem a saída. Tem prazo: se alguém sobrar,
     * devolve mesmo assim e a asserção acusa quem ficou.
     */
    async finished() {
      let timer;
      const deadline = new Promise((resolve) => {
        timer = setTimeout(resolve, 8000, { code: "ainda rodando" });
      });
      const result = await Promise.race([Promise.all([exited, outputClosed]).then(([exit]) => exit), deadline]);
      clearTimeout(timer);
      // Processo morto continua na tabela até ser recolhido por quem o herdou; espera isso também.
      const giveUpAt = Date.now() + 2000;
      while (grandchildren().some(isAlive) && Date.now() < giveUpAt) await new Promise((r) => setTimeout(r, 10));
      return result;
    },
  };
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Confere que ninguém sobrou e, se sobrou, limpa antes de falhar. */
function expectNoSurvivors(run) {
  const survivors = run.grandchildren().filter(isAlive);
  for (const pid of survivors) process.kill(pid, "SIGKILL");
  if (isAlive(run.supervisor.pid)) run.supervisor.kill("SIGKILL");
  assert.deepEqual(survivors, [], "processos que continuaram vivos depois do fim do supervisor");
}

// falha se: a queda de um processo deixar o outro (ou o neto dele) no ar, ou o comando sair com 0
test("quando um processo cai, o outro é encerrado e a saída é diferente de zero", async () => {
  const run = startSupervisor([wrapper("fica"), wrapper("cai", 3)]);
  await run.ready(2);

  run.fall();
  const { code } = await run.finished();

  expectNoSurvivors(run);
  assert.equal(code, 3);
});

// falha se: um processo que termina sozinho com 0 for tratado como sucesso do comando
test("processo que termina sozinho com código 0 também derruba tudo, com saída 1", async () => {
  const run = startSupervisor([wrapper("fica"), wrapper("termina", 0)]);
  await run.ready(2);

  run.fall();
  const { code } = await run.finished();

  expectNoSurvivors(run);
  assert.equal(code, 1);
});

for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
  // falha se: o sinal só chegar ao intermediário e o neto continuar segurando a porta
  test(`${signal} no supervisor encerra todos os descendentes e sai com 0`, async () => {
    const run = startSupervisor([wrapper("a"), wrapper("b")]);
    await run.ready(2);

    run.supervisor.kill(signal);
    const { code } = await run.finished();

    expectNoSurvivors(run);
    assert.equal(code, 0);
  });
}

// falha se: a morte do supervisor sem chance de reagir (kill -9, fim do pai) deixar descendentes vivos
test("SIGKILL no supervisor ainda assim encerra todos os descendentes", async () => {
  const run = startSupervisor([wrapper("a"), wrapper("b")]);
  await run.ready(2);

  run.supervisor.kill("SIGKILL");
  await run.finished();

  expectNoSurvivors(run);
});

// falha se: um descendente que ignora SIGTERM mantiver o comando preso ou sobreviver a ele
test("descendente que ignora SIGTERM é morto à força depois do prazo", async () => {
  const stubborn = `process.on("SIGTERM", () => {}); ${grandchild}`;
  const run = startSupervisor([{ name: "teimoso", command: process.execPath, args: ["-e", stubborn] }], {
    killAfterMs: 200,
  });
  await run.ready(1);

  run.supervisor.kill("SIGTERM");
  const { code } = await run.finished();

  expectNoSurvivors(run);
  assert.equal(code, 0);
});

// falha se: a morte de quem lançou o comando (o pnpm, que não repassa sinais) deixar tudo no ar
test("o fim de um processo vigiado encerra todos os descendentes e sai com 0", async () => {
  const launcher = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const launcherExited = new Promise((resolve) => launcher.on("exit", resolve));
  const run = startSupervisor([wrapper("a"), wrapper("b")], { watchPids: [launcher.pid] });
  await run.ready(2);

  launcher.kill("SIGKILL");
  await launcherExited;
  const { code } = await run.finished();

  expectNoSurvivors(run);
  assert.equal(code, 0);
});
