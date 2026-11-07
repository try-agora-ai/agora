/**
 * #998: the founder's data deletion rule, handled by hand (docs/data-deletion.md). The support address is the web's
 * SUPPORT_EMAIL, given to the build; read on render, so a test can set its own.
 */
export function DataDeletionRule() {
  const email = import.meta.env.VITE_SUPPORT_EMAIL;
  return (
    <section aria-labelledby="data-deletion-title" className="flex flex-col gap-1 text-sm leading-5.5">
      <h2 id="data-deletion-title" className="font-medium">
        Data deletion
      </h2>
      <p className="text-muted-foreground">
        When someone leaves this workspace, or the workspace is closed, we delete their data within 30 days of a request
        by email. Messages already posted in Rooms stay in the Room&apos;s history. Write to{" "}
        <a href={`mailto:${email}`} className="text-foreground underline underline-offset-4">
          {email}
        </a>
        .
      </p>
    </section>
  );
}
