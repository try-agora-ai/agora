import { execFile } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { basename } from "node:path";
import { promisify } from "node:util";
import { repoRoot } from "./processes.ts";

// #261: what the end-to-end run asks of Docker, all of it named after the run so it removes only what it made: the
// Core's and the vault's binaries, built from their own Dockerfiles and taken out of the images, and a Qdrant and an
// S3 server of the run's own, from the images of compose.yaml.

const run = promisify(execFile);

async function docker(...args: string[]): Promise<string> {
  try {
    const { stdout } = await run("docker", args, { cwd: repoRoot, maxBuffer: 16 * 1024 * 1024 });
    return stdout.trim();
  } catch (error) {
    throw new Error(`docker ${args.join(" ")} failed. Is Docker running?`, { cause: error });
  }
}

/** The image compose.yaml pins for a service, by the start of its name (`qdrant/qdrant:`). */
export async function composeImage(prefix: string): Promise<string> {
  const images = (await docker("compose", "--file", "compose.yaml", "config", "--images")).split("\n");
  const image = images.find((each) => each.startsWith(prefix));
  if (!image) throw new Error(`compose.yaml has no image starting with ${prefix}`);
  return image;
}

/**
 * Starts a container of the run, publishing each of `ports` on a free port of 127.0.0.1 only, and resolves with the
 * port each one got, by the container's. Docker's proxy takes connections on them before the service listens: the
 * caller waits for an answer of the service itself.
 */
export async function startContainer(options: {
  name: string;
  image: string;
  ports: number[];
  env?: Record<string, string>;
  entrypoint?: string[];
}): Promise<Record<number, number>> {
  const env = Object.entries(options.env ?? {}).flatMap(([key, value]) => ["--env", `${key}=${value}`]);
  const [entrypoint, ...args] = options.entrypoint ?? [];
  await docker(
    "run",
    "--detach",
    "--name",
    options.name,
    ...options.ports.flatMap((port) => ["--publish", `127.0.0.1::${port}`]),
    ...env,
    ...(entrypoint === undefined ? [] : ["--entrypoint", entrypoint]),
    options.image,
    ...args,
  );
  const published: Record<number, number> = {};
  for (const port of options.ports) {
    const answer = await docker("port", options.name, `${port}/tcp`);
    const host = Number(/:(\d+)$/m.exec(answer)?.[1]);
    if (!host) throw new Error(`${options.name} published no port for ${port}: ${answer}`);
    published[port] = host;
  }
  return published;
}

/** Removes the container and its anonymous volumes. A container that is already gone is not an error. */
export async function removeContainer(name: string): Promise<void> {
  await docker("rm", "--force", "--volumes", name);
}

/**
 * Builds the Core's and the vault's binaries into `dir`, the run's own, and hands `onCleanup` what removes it. The
 * build is a parameter so the test can fail the vault's without Docker.
 */
export async function rustBinaries(
  dir: string,
  onCleanup: (cleanup: () => Promise<void>) => void,
  build: (crate: "core" | "credentials", dir: string) => Promise<string> = rustBinary,
): Promise<{ core: string; credentials: string }> {
  // Handed over before the first build, so a vault build that fails does not leave the Core's binary behind.
  onCleanup(() => rm(dir, { recursive: true, force: true }));
  return { core: await build("core", dir), credentials: await build("credentials", dir) };
}

/**
 * Builds `rust/crates/<crate>/Dockerfile` (the Core or the vault), as the image smoke test does, and copies its binary
 * to `dir`, returning the path. The image is tagged for this run and removed once the binary is out; the build cache
 * stays, so the next run builds in seconds when nothing in rust/ changed. The binary is the image's, built on Debian
 * 12 against glibc: it runs on any Linux with a glibc as new.
 */
async function rustBinary(crate: "core" | "credentials", dir: string): Promise<string> {
  const runId = basename(dir);
  const image = `agora-e2e-${crate}:${runId}`;
  const holder = `agora-e2e-${runId}-${crate}-binary`;
  const binary = `${dir}/agora-${crate}`;
  await mkdir(dir, { recursive: true });
  await docker("build", "--quiet", "--file", `rust/crates/${crate}/Dockerfile`, "--tag", image, "rust");
  try {
    await docker("create", "--name", holder, image);
    await docker("cp", `${holder}:/usr/local/bin/agora-${crate}`, binary);
  } finally {
    await docker("rm", "--force", holder);
    await docker("image", "rm", image);
  }
  return binary;
}
