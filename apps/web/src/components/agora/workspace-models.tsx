import type { ModelSettingsBody, ModelSettingsResponse } from "@agora/contracts";
import { ChevronDown } from "lucide-react";
import { type ReactNode, useCallback, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, fetchModelSettings, saveModelSettings } from "@/lib/api.ts";
import { LibraryHeading } from "./library-heading.tsx";
import { LibraryListContent } from "./library-list-content.tsx";
import { ModelSubscriptionSection } from "./model-subscription-section.tsx";

type Props = {
  client: ApiClient;
  workspaceName: string;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

type Settings = ModelSettingsResponse;

/** The choice the API keeps, out of what the page shows. */
const bodyOf = (settings: Settings): ModelSettingsBody => ({
  disabledProviders: settings.providers.filter((provider) => !provider.enabled).map((provider) => provider.id),
  disabledModels: settings.providers.flatMap((provider) =>
    provider.models.filter((model) => !model.enabled).map((model) => model.id),
  ),
  // #1155: a default the Owner did not choose follows the catalog; sending it back would make it their choice.
  defaultModelId: settings.defaultModelChosen ? settings.defaultModelId : null,
  // #1225: what the page showed, whatever the search; the API keeps the saved choice of anything else. An API from
  // before #1225 (no provider status) refuses the field, so it goes only to one that sends a status.
  ...(settings.providers.some((provider) => provider.status !== undefined) && {
    shown: {
      providers: settings.providers.map((provider) => provider.id),
      models: settings.providers.flatMap((provider) => provider.models.map((model) => model.id)),
    },
  }),
});

/** The models a new agent may use: on, of a provider on. */
const usable = (settings: Settings) =>
  settings.providers.flatMap((provider) => (provider.enabled ? provider.models.filter((model) => model.enabled) : []));

/** A default switched off with its model or provider is sent as none: the API refuses to keep it, and answers the next. */
const withDefaultKept = (settings: Settings): Settings =>
  usable(settings).some((model) => model.id === settings.defaultModelId)
    ? settings
    : { ...settings, defaultModelId: null, defaultModelChosen: false };

/** #1225: what a provider that cannot be used says instead of its models. */
const NOT_READY: Record<Exclude<Settings["providers"][number]["status"], "ready" | undefined>, string> = {
  not_configured: "Not configured in the LLM gateway",
  unreachable: "The LLM gateway did not answer",
};

/** #1225: an API from before #1225 sends no status, and had only providers that were ready. */
const statusOf = (provider: Settings["providers"][number]) => provider.status ?? "ready";

/**
 * #1225: the providers and models whose name has the search, ignoring case; a provider whose own name has it keeps all
 * its models. Only what is shown: the switches still save the whole choice.
 */
function matching(providers: Settings["providers"], search: string) {
  const query = search.trim().toLowerCase();
  if (query === "") return providers;
  return providers.flatMap((provider) => {
    if (provider.name.toLowerCase().includes(query)) return [provider];
    const models = provider.models.filter((model) => model.name.toLowerCase().includes(query));
    return models.length > 0 ? [{ ...provider, models }] : [];
  });
}

/** #1155: the first option, which leaves the default to the catalog; "No default" only when no model is on. */
function automaticLabel(settings: Settings) {
  if (settings.defaultModelId === null) return "No default";
  if (settings.defaultModelChosen) return "Automatic";
  const name = usable(settings).find((model) => model.id === settings.defaultModelId)?.name ?? settings.defaultModelId;
  return `Automatic (${name})`;
}

/**
 * Manage → Models (#950; reference: Dust, Admin → Models): the providers and models of the workspace's catalog, each
 * with a switch, and the default model of a new agent. Each change saves the whole choice at once. Agents that use a
 * model switched off keep it until someone edits them. Only Owners reach it; the API refuses anyone else.
 */
export function WorkspaceModels({ client, workspaceName, failureText, onSignedOut, banner }: Props) {
  /** What the API answered; `null` until read. */
  const [settings, setSettings] = useState<Settings | null>(null);
  /** Why the reading failed; `null` while it has not. */
  const [readError, setReadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  const reading = useReadRetry(
    // Stryker disable next-line ArrayDeclaration: the page is given one client for its whole life, so the read never changes with it.
    useCallback((signal: AbortSignal) => fetchModelSettings(client, signal), [client]),
    (result) => {
      if (result.ok) setSettings(result.value);
      else if (result.failure === "unauthenticated") onSignedOut();
      else setReadError(failureText(result.failure));
    },
  );

  async function save(next: Settings) {
    setSaving(true);
    setError(null);
    const result = await saveModelSettings(client, bodyOf(withDefaultKept(next)));
    setSaving(false);
    if (result.ok) return setSettings(result.value);
    if (result.failure === "unauthenticated") return onSignedOut();
    setError(result.failure === "refused" ? result.message : failureText(result.failure));
  }

  const switchProvider = (current: Settings, providerId: string, enabled: boolean) =>
    save({
      ...current,
      providers: current.providers.map((provider) =>
        provider.id === providerId ? { ...provider, enabled } : provider,
      ),
    });

  const switchModel = (current: Settings, modelId: string, enabled: boolean) =>
    save({
      ...current,
      providers: current.providers.map((provider) => ({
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
      {settings === null ? (
        <LibraryListContent noun="models" error={readError} pending={reading.pending} onRetry={reading.retry} />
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
                value={settings.defaultModelChosen ? (settings.defaultModelId ?? "") : ""}
                disabled={saving}
                // "" is Automatic: no choice of the Owner.
                onChange={(event) =>
                  void save({
                    ...settings,
                    defaultModelId: event.target.value === "" ? null : event.target.value,
                    defaultModelChosen: event.target.value !== "",
                  })
                }
                className="h-10 w-full appearance-none rounded-lg border border-input bg-transparent pr-9 pl-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                <option value="">{automaticLabel(settings)}</option>
                {usable(settings).map((model) => (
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
          <ModelSubscriptionSection client={client} failureText={failureText} onSignedOut={onSignedOut} />
          <Input
            type="search"
            aria-label="Search models"
            placeholder="Search providers and models"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="max-w-100"
          />
          {search.trim() !== "" && matching(settings.providers, search).length === 0 && (
            <p className="text-sm text-muted-foreground">{`No provider or model matches “${search.trim()}”.`}</p>
          )}
          {matching(settings.providers, search).map((provider) => (
            <section
              key={provider.id}
              aria-labelledby={`provider-${provider.id}`}
              className="flex flex-col rounded-xl border border-border"
            >
              <div className="flex items-center justify-between gap-4 border-b border-border px-4 py-3">
                <div className="flex min-w-0 flex-col">
                  <div className="flex items-center gap-2">
                    <h2 id={`provider-${provider.id}`} className="text-sm font-semibold break-words">
                      {provider.name}
                    </h2>
                    {statusOf(provider) === "ready" && <Badge variant="secondary">Ready</Badge>}
                  </div>
                  <p className="text-13 text-muted-foreground">
                    {provider.status !== undefined && provider.status !== "ready"
                      ? NOT_READY[provider.status]
                      : provider.enabled
                        ? `${provider.models.filter((model) => model.enabled).length} of ${provider.models.length} models on`
                        : "Off: agents can't choose its models"}
                  </p>
                </div>
                <ModelSwitch
                  label={provider.name}
                  checked={provider.enabled}
                  disabled={saving}
                  onChange={(enabled) => void switchProvider(settings, provider.id, enabled)}
                />
              </div>
              {statusOf(provider) === "ready" && provider.models.length > 0 && (
                <ul className="flex flex-col py-1">
                  {provider.models.map((model) => (
                    <li key={model.id} className="flex items-center justify-between gap-4 px-4 py-2">
                      <span className="min-w-0 text-sm break-words">{model.name}</span>
                      <ModelSwitch
                        label={model.name}
                        checked={model.enabled}
                        disabled={saving || !provider.enabled}
                        onChange={(enabled) => void switchModel(settings, model.id, enabled)}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </>
      )}
    </div>
  );
}

type SwitchProps = { label: string; checked: boolean; disabled: boolean; onChange: (checked: boolean) => void };

/** shadcn's Switch, controlled by what the API kept: a button with `role="switch"`, so Space and Enter toggle it. */
function ModelSwitch({ label, checked, disabled, onChange }: SwitchProps) {
  return <Switch aria-label={label} checked={checked} disabled={disabled} onCheckedChange={onChange} />;
}
