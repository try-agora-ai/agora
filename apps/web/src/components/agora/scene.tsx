import painting from "@/assets/brand/agora-landscape.webp";
import paintingSmall from "@/assets/brand/agora-landscape-640.webp";
import paintingMedium from "@/assets/brand/agora-landscape-1200.webp";
import { Wordmark } from "./wordmark.tsx";

/**
 * pen.dev: Brand / Scene. Layout=Top below 768 px, a band above the form with the wordmark only; Layout=Side from
 * there, the left half of the page with the wordmark above and the brand line below. One element for both, so the
 * page keeps a single top heading. The painting is a file of the app: the CSP allows images from the page's origin.
 */
export function Scene() {
  return (
    <div className="relative isolate flex h-46 shrink-0 flex-col items-center justify-center overflow-hidden p-6 md:sticky md:top-0 md:h-screen md:w-1/2 md:items-start md:justify-between md:p-12">
      {/* The 2:1 painting covers a 184 px band or a full-height panel; keep sizes in sync with the HTML preload. */}
      <img
        src={painting}
        srcSet={`${paintingSmall} 640w, ${paintingMedium} 1200w, ${painting} 1774w`}
        sizes="(min-width: 768px) max(50vw, 200vh), max(100vw, 368px)"
        fetchPriority="high"
        decoding="async"
        loading="eager"
        alt=""
        className="absolute inset-0 -z-10 size-full object-cover"
      />
      {/* The shade keeps the ivory text readable on the bright painting. */}
      <div aria-hidden className="absolute inset-0 -z-10 bg-brand-scrim/35" />
      <Wordmark as="h1" color="ivory" className="text-56 md:text-5xl" />
      <div className="hidden flex-col gap-3 text-brand-foreground md:flex">
        <p className="font-sans text-44 leading-display">
          Great work.
          <br /> Shared intelligence.
        </p>
        <p className="text-base leading-tagline">People and agents, working together.</p>
      </div>
    </div>
  );
}
