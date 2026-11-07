import type { ModelSettingsBody, ModelSettingsResponse } from "@agora/contracts";
import { ChevronDown } from "lucide-react";
import { type ReactNode, useCallback, useState } from "react";
import { Switch } from "@/components/ui/switch";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, fetchModelSettings, saveModelSettings } from "@/lib/api.ts";
import { cn } from "@/lib/utils.ts";
import { LibraryHeading } from "./library-heading.tsx";
import { LibraryListContent } from "./library-list-content.tsx";

type Props = {
  client: ApiClient;
  workspaceName: string;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

type Settings = ModelSettingsResponse;
type Loaded = { kind: "loading" } | { kind: "loaded"; settings: Settings } | { kind: "failed"; message: string };

/** The choice the API keeps, out of what the page shows. */
const bodyOf = (settings: Settings): ModelSettingsBody => ({
  disabledProviders: settings.providers.filter((provider) => !provider.enabled).map((provider) => provider.id),
  disabledModels: settings.providers.flatMap((provider) =>
    provider.models.filter((model) => !model.enabled).map((model) => model.id),
  ),
  defaultModelId: settings.defaultModelId,
});

/** The models a new agent may use: on, of a provider on. */
const usable = (settings: Settings) =>
  settings.providers.flatMap((provider) => (provider.enabled ? provider.models.filter((model) => model.enabled) : []));

/** A default switched off with its model or provider is no default (the API refuses to keep it). */
const withDefaultKept = (settings: Settings): Settings =>
  usable(settings).some((model) => model.id === settings.defaultModelId)
    ? settings
    : { ...settings, defaultModelId: null };

// The API's detail names its field first ("defaultModelId: …"); the page shows the sentence.
const sentenceOf = (detail: string) => detail.replace(/^\w+: /, "");

/**
 * Manage → Models (#950; reference: Dust, Admin → Models): the providers and models of the workspace's catalog, each
 * with a switch, and the default model of a new agent. Each change saves the whole choice at once. Agents that use a
 * model switched off keep it until someone edits them. Only Owners reach it; the API refuses anyone else.
 */
export function WorkspaceModels({ client, workspaceName, failureText, onSignedOut, banner }: Props) {
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchModelSettings(client, signal), [client]),
    (result) => {
      if (result.ok) setLoaded({ kind: "loaded", settings: result.value });
      else if (result.failure === "unauthenticated") onSignedOut();
      else setLoaded({ kind: "failed", message: failureText(result.failure) });
    },
  );

  async function save(next: Settings) {
    setSaving(true);
    setError(null);
    const result = await saveModelSettings(client, bodyOf(withDefaultKept(next)));
    setSaving(false);
    if (result.ok) return setLoaded({ kind: "loaded", settings: result.value });
    if (result.failure === "unauthenticated") return onSignedOut();
    setError(result.failure === "refused" ? sentenceOf(result.message) : failureText(result.failure));
  }

  const switchProvider = (settings: Settings, providerId: string, enabled: boolean) =>
    save({
      ...settings,
      providers: settings.providers.map((provider) =>
        provider.id === providerId ? { ...provider, enabled } : provider,
      ),
    });

  const switchModel = (settings: Settings, modelId: string, enabled: boolean) =>
    save({
      ...settings,
      providers: settings.providers.map((provider) => ({
        ...provider,
        models: provider.models.map((model) => (model.id === modelId ? { ...model, enabled } : model)),
      })),
    });

  return (
    // #433: the top, the side and the width of Library's pages, as Manage's other pages.
    <div className="flex h-svh flex-col gap-6 overflow-y-auto px-[max(--spacing(7),calc((100%-(--spacing(230)))/2))] pt-12 pb-8">
      <LibraryHeading
        title="Models"
        description={`The providers and models agents in ${workspaceName} can use. An agent keeps a model switched off until someone edits it.`}
      />
      {banner}
      {loaded.kind !== "loaded" ? (
        <LibraryListContent
          noun="models"
          error={loaded.kind === "failed" ? loaded.message : null}
          pending={reading.pending}
          onRetry={reading.retry}
        />
      ) : (
        <>
          {error !== null && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <section aria-labelledby="default-model-label" className="flex flex-col gap-2">
            <label id="default-model-label" htmlFor="default-model" className="text-sm font-semibold">
              Default model for new agents
            </label>
            <div className="relative max-w-100">
              <select
                id="default-model"
                value={loaded.settings.defaultModelId ?? ""}
                disabled={saving}
                onChange={(event) =>
                  void save({
                    ...loaded.settings,
                    defaultModelId: event.target.value === "" ? null : event.target.value,
                  })
                }
                className="h-10 w-full appearance-none rounded-lg border border-input bg-transparent pr-9 pl-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                <option value="">No default</option>
                {usable(loaded.settings).map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.name}
                  </option>
                ))}
              </select>
              <ChevronDown
                aria-hidden
                className="pointer-events-none absolute top-3 right-3 size-4 text-muted-foreground"
              />
            </div>
            <p className="text-13 text-muted-foreground">
              New agents start with this model; people can choose another.
            </p>
          </section>
          {loaded.settings.providers.map((provider) => (
            <section
              key={provider.id}
              aria-labelledby={`provider-${provider.id}`}
              className="flex flex-col rounded-xl border border-border"
            >
              <div className="flex items-center justify-between gap-4 border-b border-border px-4 py-3">
                <div className="flex min-w-0 flex-col">
                  <h2 id={`provider-${provider.id}`} className="text-sm font-semibold break-words">
                    {provider.name}
                  </h2>
                  <p className="text-13 text-muted-foreground">
                    {provider.enabled
                      ? `${provider.models.filter((model) => model.enabled).length} of ${provider.models.length} models on`
                      : "Off: agents can't choose its models"}
                  </p>
                </div>
                <Switch
                  aria-label={provider.name}
                  checked={provider.enabled}
                  disabled={saving}
                  onCheckedChange={(enabled) => void switchProvider(loaded.settings, provider.id, enabled)}
                />
              </div>
              <ul className="flex flex-col py-1">
                {provider.models.map((model) => (
                  <li key={model.id} className="flex items-center justify-between gap-4 px-4 py-2">
                    <span className={cn("min-w-0 text-sm break-words", !provider.enabled && "text-muted-foreground")}>
                      {model.name}
                    </span>
                    <Switch
                      aria-label={model.name}
                      checked={model.enabled}
                      disabled={saving || !provider.enabled}
                      onCheckedChange={(enabled) => void switchModel(loaded.settings, model.id, enabled)}
                    />
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
    </div>
  );
}
