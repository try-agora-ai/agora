import painting from "@/assets/brand/agora-landscape.webp";
import { Wordmark } from "./wordmark.tsx";

/**
 * pen.dev: Brand / Scene. Layout=Top below 768 px, a band above the form with the wordmark only; Layout=Side from
 * there, the left half of the page with the wordmark above and the brand line below. One element for both, so the
 * page keeps a single top heading. The painting is a file of the app: the CSP allows images from the page's origin.
 */
export function Scene() {
  return (
    <div className="relative isolate flex h-46 shrink-0 flex-col items-center justify-center overflow-hidden p-6 md:sticky md:top-0 md:h-screen md:w-1/2 md:items-start md:justify-between md:p-12">
      <img src={painting} alt="" className="absolute inset-0 -z-10 size-full object-cover" />
      {/* The shade keeps the ivory text readable on the bright painting. */}
      <div aria-hidden className="absolute inset-0 -z-10 bg-sidebar/35" />
      <Wordmark as="h1" color="ivory" className="text-[56px] md:text-5xl" />
      <div className="hidden flex-col gap-3 text-sidebar-foreground md:flex">
        <p className="font-serif text-[44px] leading-[1.1]">
          Great work.
          <br /> Shared intelligence.
        </p>
        <p className="text-base leading-[1.45]">People and agents, working together.</p>
      </div>
    </div>
  );
}
