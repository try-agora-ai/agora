/**
 * #1286: the logo of a provider of models, a local file (public/assets/providers/README.md), on a light tile so the
 * monochrome marks show in both themes. The subscription's models are OpenAI's, so it has OpenAI's logo.
 */
const LOGOS: Record<string, { src: string; alt: string }> = {
  openai: { src: "/assets/providers/openai.svg", alt: "OpenAI logo" },
  "openai-codex": { src: "/assets/providers/openai.svg", alt: "OpenAI logo" },
  anthropic: { src: "/assets/providers/anthropic.svg", alt: "Anthropic logo" },
  deepseek: { src: "/assets/providers/deepseek.svg", alt: "DeepSeek logo" },
};

const TILE = "flex size-9 shrink-0 items-center justify-center rounded-lg border border-border";

export function ModelProviderLogo({ id, name }: { id: string; name: string }) {
  const logo = LOGOS[id];
  if (!logo) {
    // A provider without a logo of ours: its initial, decorative, since the name is written beside it.
    return (
      <span aria-hidden className={`${TILE} bg-muted text-sm font-semibold text-muted-foreground`}>
        {name.charAt(0).toUpperCase()}
      </span>
    );
  }
  return (
    <span className={`${TILE} bg-white`}>
      <img src={logo.src} alt={logo.alt} className="size-5" />
    </span>
  );
}
