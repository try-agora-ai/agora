import { Building2, Layers, Unplug, Users } from "lucide-react";
import type { ReactNode } from "react";
import { Badge } from "./badge.tsx";
import { type Provider, ProviderMark } from "./provider-mark.tsx";

type Props = {
  provider: Provider;
  name: string;
  /** "Connected by X on … · account": never the token. */
  meta: string;
  /** The Collection's name, or `null` for the whole workspace. */
  audience: string | null;
  /** #622, as Dust's Account column: whose account agents act as; every Tool is Shared until personal ones (#624). */
  account: "Shared";
  /** pen.dev: State=Active|Needs reconnecting. */
  state: "active" | "needs-reconnecting";
  /** "12 operations · 5 Read", or what the state means. */
  detail: string;
  /** Manage, Replace token, or Reconnect for a Tool connected by sign-in (#622). */
  action: ReactNode;
};

/** pen.dev: Library / Tool row (State=Active|Needs reconnecting), design/379-tools. One Tool of Library → Tools. */
export function ToolRow({ provider, name, meta, audience, account, state, detail, action }: Props) {
  const AudienceIcon = audience === null ? Building2 : Layers;
  return (
    <li aria-label={name} className="flex min-h-18 items-center gap-4 rounded-md px-4 py-3">
      <ProviderMark provider={provider} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm leading-normal font-semibold">{name}</span>
        <span className="text-13 leading-5 text-muted-foreground">{meta}</span>
      </div>
      <div className="flex w-36 shrink-0 items-center gap-2">
        <AudienceIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-13 leading-5">{audience ?? "Workspace"}</span>
      </div>
      <div className="flex w-24 shrink-0 items-center gap-2">
        <Users aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="text-13 leading-5">{account}</span>
      </div>
      <div className="flex w-46 shrink-0 flex-col items-start gap-1">
        {state === "active" ? (
          <Badge variant="secondary">Active</Badge>
        ) : (
          <Badge variant="destructive" icon={Unplug}>
            Needs reconnecting
          </Badge>
        )}
        <span className="text-xs leading-normal text-muted-foreground">{detail}</span>
      </div>
      <div className="flex w-36 shrink-0 justify-end">{action}</div>
    </li>
  );
}
