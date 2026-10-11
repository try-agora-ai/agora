import type { GreetingResponse, HealthResponse } from "@agora/contracts";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { type ApiClient, type ApiFailure, type ApiResult, fetchGreeting, fetchHealth } from "@/lib/api.ts";

const failureText: Record<ApiFailure, string> = {
  unreachable: "Could not reach the API.",
  unexpected: "The API answered in an unexpected format.",
};

function useApi<T>(load: () => Promise<ApiResult<T>>): ApiResult<T> | undefined {
  const [result, setResult] = useState<ApiResult<T>>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: carrega uma vez, ao montar a página
  useEffect(() => {
    let active = true;
    load().then((value) => {
      if (active) setResult(value);
    });
    return () => {
      active = false;
    };
  }, []);
  return result;
}

function Dependency({ name, status }: { name: string; status: "up" | "down" }) {
  return (
    <li aria-label={name} className="flex items-center justify-between py-2">
      <span>{name}</span>
      <Badge variant={status === "up" ? "secondary" : "destructive"}>{status}</Badge>
    </li>
  );
}

function Health({ result }: { result: ApiResult<HealthResponse> | undefined }) {
  if (!result) return <Skeleton className="h-16 w-full" />;
  if (!result.ok) return <p role="alert">{failureText[result.failure]}</p>;
  const { postgres, redis } = result.value.dependencies;
  return (
    <ul>
      <Dependency name="Postgres" status={postgres} />
      <Dependency name="Redis" status={redis} />
    </ul>
  );
}

function Greeting({ result }: { result: ApiResult<GreetingResponse> | undefined }) {
  if (!result) return <Skeleton className="h-6 w-48" />;
  if (!result.ok) return <p role="alert">{failureText[result.failure]}</p>;
  return (
    <p>
      <span className="font-medium">{result.value.message}</span>{" "}
      <time className="text-muted-foreground" dateTime={result.value.servedAt}>
        {new Date(result.value.servedAt).toLocaleTimeString()}
      </time>
    </p>
  );
}

export default function App({ client }: { client: ApiClient }) {
  const health = useApi(() => fetchHealth(client));
  const greeting = useApi(() => fetchGreeting(client, "Ágora"));

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 p-6">
      <header>
        <h1 className="text-2xl font-semibold">Ágora</h1>
        <p className="text-muted-foreground">The project skeleton is up. This page talks to the API.</p>
      </header>
      <section aria-labelledby="greeting-title" className="flex flex-col gap-2">
        <h2 id="greeting-title" className="text-sm font-medium text-muted-foreground">
          Example route
        </h2>
        <Greeting result={greeting} />
      </section>
      <Separator />
      <section aria-labelledby="health-title" className="flex flex-col gap-2">
        <h2 id="health-title" className="text-sm font-medium text-muted-foreground">
          API dependencies
        </h2>
        <Health result={health} />
      </section>
    </main>
  );
}
