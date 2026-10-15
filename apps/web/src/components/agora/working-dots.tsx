/**
 * Figma: Conversation / Working dots (363:14841). Three 5 px dots that read as "working…"; they pulse in sequence in
 * a 1.2 s loop and stay still with reduced motion (the global rule in index.css).
 */
export function WorkingDots() {
  return (
    <span aria-hidden="true" className="flex h-[5px] w-[21px] shrink-0 items-center gap-[3px]">
      {[0, 400, 800].map((delay) => (
        <span
          key={delay}
          className="working-dot size-[5px] rounded-full bg-muted-foreground"
          style={{ animationDelay: `${delay}ms` }}
        />
      ))}
    </span>
  );
}
