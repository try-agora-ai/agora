// Mantém vários processos de desenvolvimento no ar e garante que nenhum fica para trás:
// se um cai, ou se este processo recebe um sinal ou morre, todos os descendentes são encerrados.
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * Manda SIGTERM a cada grupo de processos e espera todos esvaziarem; quem passar do prazo recebe SIGKILL.
 * @param {number[]} groups
 * @param {number} killAfterMs
 * @returns {Promise<void>}
 */
function terminateGroups(groups, killAfterMs) {
  /** Manda o sinal a cada grupo e diz se algum ainda tem processo. */
  function signalGroups(signal) {
    let alive = false;
    for (const group of groups) {
      try {
        process.kill(-group, signal);
        alive = true;
      } catch {
        // O grupo já acabou.
      }
    }
    return alive;
  }

  return new Promise((resolve) => {
    if (!signalGroups("SIGTERM")) return resolve();
    const forceAt = Date.now() + killAfterMs;
    const poll = setInterval(() => {
      if (signalGroups(Date.now() >= forceAt ? "SIGKILL" : 0)) return;
      clearInterval(poll);
      resolve();
    }, 25);
  });
}

// Vigia: este mesmo arquivo rodando num processo à parte, ligado ao supervisor por um pipe. O pipe fecha
// quando o supervisor acaba de qualquer jeito, inclusive por kill -9, que não dá chance de reagir.
if (process.argv[2] === "--watchdog" && process.argv[1] === fileURLToPath(import.meta.url)) {
  const [killAfterMs, ...groups] = process.argv.slice(3).map(Number);
  process.stdin.resume();
  process.stdin.on("close", () => terminateGroups(groups, killAfterMs).then(() => process.exit(0)));
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Processos que lançaram este e não repassam o sinal que recebem: o `sh -c` do script do package.json
 * e, acima dele, os do pnpm. Para a subir no primeiro que não for um deles (o shell ou o agent de quem chamou).
 * @returns {number[]}
 */
export function launcherChain() {
  const chain = [];
  let pid = process.ppid;
  while (pid > 1 && chain.length < 8) {
    const ps = spawnSync("ps", ["-o", "ppid=,args=", "-p", String(pid)], { encoding: "utf8" });
    const match = /^\s*(\d+)\s+(.*)$/m.exec(ps.stdout ?? "");
    if (!match) break;
    const [name, firstArg = ""] = match[2].split(" ").map((word) => word.split("/").at(-1));
    const isScriptShell = chain.length === 0 && name === "sh" && firstArg === "-c";
    const isPnpm = name.startsWith("pnpm") || (name === "node" && firstArg.startsWith("pnpm"));
    if (!isScriptShell && !isPnpm) break;
    chain.push(pid);
    pid = Number(match[1]);
  }
  return chain;
}

/**
 * Sobe os comandos e só deixa este processo terminar depois que todos os descendentes deles acabaram.
 *
 * Cada comando roda no próprio grupo de processos, e é o grupo inteiro que recebe o sinal: gerenciadores
 * como o pnpm não repassam o sinal aos processos que iniciam, e são esses que seguram as portas.
 *
 * - Um comando que termina sozinho, com qualquer código, derruba os outros; a saída é o código dele, ou 1.
 * - SIGINT, SIGTERM e SIGHUP encerram todos, com saída 0.
 * - O fim de qualquer processo de `watchPids` (quem lançou este) também encerra todos, com saída 0.
 * - Quem não sai com SIGTERM em `killAfterMs` recebe SIGKILL.
 *
 * @param {{ name: string, command: string, args: string[] }[]} commands
 * @param {{ cwd?: string, killAfterMs?: number, watchPids?: number[] }} [options]
 */
export function supervise(commands, options = {}) {
  const killAfterMs = options.killAfterMs ?? 5000;
  const children = commands.map(({ name, command, args }) => {
    // Sem entrada: um grupo fora do primeiro plano não pode ler do terminal.
    const child = spawn(command, args, { cwd: options.cwd, stdio: ["ignore", "inherit", "inherit"], detached: true });
    return { name, child };
  });
  const groups = children.map(({ child }) => child.pid).filter((pid) => pid !== undefined);

  const watchdog = spawn(
    process.execPath,
    [fileURLToPath(import.meta.url), "--watchdog", String(killAfterMs), ...groups.map(String)],
    {
      stdio: ["pipe", "ignore", "ignore"],
      detached: true,
    },
  );
  watchdog.on("error", () => {});
  watchdog.stdin.on("error", () => {});
  watchdog.unref();
  watchdog.stdin.unref();

  let exitCode;
  function stop(code) {
    if (exitCode !== undefined) return;
    exitCode = code;
    // O filho direto pode sair antes dos processos que iniciou; só termina quando os grupos esvaziam.
    terminateGroups(groups, killAfterMs).then(() => process.exit(exitCode));
  }

  for (const { name, child } of children) {
    child.on("error", (error) => {
      console.error(`[dev] ${name} não iniciou: ${error.message}`);
      stop(1);
    });
    child.on("exit", (code, signal) => {
      if (exitCode !== undefined) return;
      console.error(`[dev] ${name} terminou (${signal ?? `código ${code}`}); encerrando os demais.`);
      stop(code || 1);
    });
  }
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => stop(0));

  const watchPids = options.watchPids ?? [];
  if (watchPids.length > 0) {
    setInterval(() => {
      if (watchPids.every(isAlive)) return;
      console.error("[dev] quem lançou este comando terminou; encerrando.");
      stop(0);
    }, 250).unref();
  }
}
