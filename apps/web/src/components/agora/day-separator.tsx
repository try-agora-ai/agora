/**
 * pen.dev: Conversation / Day separator (Day=Today|Yesterday|Date, design/92-day-separator/). The day above the first
 * message of each day, a centered muted line. An `hr` cannot hold text, so the separator a screen reader meets is the
 * `hr`, named by the day, and the text on screen is hidden from it, so the day is read once.
 */
export function DaySeparator({ label }: { label: string }) {
  return (
    <div
      data-not-a-line=""
      data-day-separator=""
      className="flex justify-center py-1 text-xs leading-normal text-muted-foreground"
    >
      <hr aria-label={label} className="sr-only" />
      <span aria-hidden="true">{label}</span>
    </div>
  );
}
