import type { ModelSettingsBody, ModelSettingsResponse } from "@agora/contracts";
import { ChevronDown, ChevronRight } from "lucide-react";
import { type ReactNode, useCallback, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, fetchModelSettings, saveModelSettings } from "@/lib/api.ts";
import { LibraryHeading } from "./library-heading.tsx";
import { LibraryListContent } from "./library-list-content.tsx";
import { ModelProviderLogo } from "./model-provider-logo.tsx";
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

/** #1286: the names as a sentence, as the reference has them: "A, B and C". */
function namesSentence(names: string[]) {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

const toggled = (set: ReadonlySet<string>, id: string) => {
  const next = new Set(set);
  if (!next.delete(id)) next.add(id);
  return next;
};

/** #1155: the first option, which leaves the default to the catalog; "No default" only when no model is on. */
function automaticLabel(settings: Settings) {
  if (settings.defaultModelId === null) return "No default";
  if (settings.defaultModelChosen) return "Automatic";
  const name = usable(settings).find((model) => model.id === settings.defaultModelId)?.name ?? settings.defaultModelId;
  return `Automatic (${name})`;
}

/**
 * Manage → Models (#950, #1286; reference: Dust, Admin → Models): one row per provider of the platform's catalog, the
 * same for every workspace, with its logo, its models in a sentence and a switch; each model's switch is a click away; and the default model of a new agent. Each change saves the whole choice at once. Agents that use a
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
  /** #1286: the providers whose models' switches the Owner opened. */
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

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
          {settings.providers.length === 0 && <p className="text-sm text-muted-foreground">No model providers yet.</p>}
          {search.trim() !== "" && matching(settings.providers, search).length === 0 && (
            <p className="text-sm text-muted-foreground">{`No provider or model matches “${search.trim()}”.`}</p>
          )}
          {matching(settings.providers, search).map((provider) => (
            <ProviderRow
              key={provider.id}
              provider={provider}
              expanded={expanded.has(provider.id)}
              // A search shows the models it kept, so the match is seen; the Owner's open or closed comes back after.
              searching={search.trim() !== ""}
              onExpand={() => setExpanded((current) => toggled(current, provider.id))}
              saving={saving}
              onSwitchProvider={(enabled) => void switchProvider(settings, provider.id, enabled)}
              onSwitchModel={(modelId, enabled) => void switchModel(settings, modelId, enabled)}
            />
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

type Provider = Settings["providers"][number];

type ProviderRowProps = {
  provider: Provider;
  expanded: boolean;
  searching: boolean;
  onExpand: () => void;
  saving: boolean;
  onSwitchProvider: (enabled: boolean) => void;
  onSwitchModel: (modelId: string, enabled: boolean) => void;
};

/**
 * #1286: a provider as the reference shows one: logo, name and its models in a sentence, with the switch on the right.
 * The subscription's row says its models go to OpenAI directly (ADR-0141), not through the platform's LLM gateway.
 */
function ProviderRow({
  provider,
  expanded,
  searching,
  onExpand,
  saving,
  onSwitchProvider,
  onSwitchModel,
}: ProviderRowProps) {
  const ready = statusOf(provider) === "ready";
  const open = expanded || searching;
  const modelsId = `provider-${provider.id}-models`;
  return (
    <section aria-labelledby={`provider-${provider.id}`} className="flex flex-col rounded-xl border border-border">
      <div className="flex items-start gap-3 px-4 py-3">
        <ModelProviderLogo id={provider.id} name={provider.name} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <h2 id={`provider-${provider.id}`} className="text-sm font-semibold break-words">
              {provider.name}
            </h2>
            {ready ? (
              <Badge variant="secondary">Ready</Badge>
            ) : (
              <Badge variant="outline">{provider.status === "unreachable" ? "Unreachable" : "Not configured"}</Badge>
            )}
          </div>
          {!ready && provider.status !== undefined && provider.status !== "ready" ? (
            <p className="text-13 text-muted-foreground">{NOT_READY[provider.status]}</p>
          ) : (
            <>
              {provider.models.length > 0 && (
                <p className="text-13 break-words text-muted-foreground">
                  {namesSentence(provider.models.map((model) => model.name))}
                </p>
              )}
              {provider.id === "openai-codex" && (
                <p className="text-13 text-muted-foreground">
                  Runs on the workspace's ChatGPT subscription, directly with OpenAI.
                </p>
              )}
              <p className="text-13 text-muted-foreground">
                {provider.enabled
                  ? `${provider.models.filter((model) => model.enabled).length} of ${provider.models.length} models on`
                  : "Off: agents can't choose its models"}
              </p>
            </>
          )}
          {ready && provider.models.length > 0 && !searching && (
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={modelsId}
              onClick={onExpand}
              className="flex w-fit items-center gap-1 rounded-sm text-13 font-medium text-foreground outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <ChevronRight aria-hidden className={`size-3.5 transition-transform ${expanded ? "rotate-90" : ""}`} />
              {`Choose ${provider.name} models`}
            </button>
          )}
        </div>
        <ModelSwitch label={provider.name} checked={provider.enabled} disabled={saving} onChange={onSwitchProvider} />
      </div>
      {ready && provider.models.length > 0 && open && (
        <ul id={modelsId} className="flex flex-col border-t border-border py-1">
          {provider.models.map((model) => (
            <li key={model.id} className="flex items-center justify-between gap-4 py-2 pr-4 pl-16">
              <span className="min-w-0 text-sm break-words">{model.name}</span>
              <ModelSwitch
                label={model.name}
                checked={model.enabled}
                disabled={saving || !provider.enabled}
                onChange={(enabled) => onSwitchModel(model.id, enabled)}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
