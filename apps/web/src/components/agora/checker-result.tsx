import { Badge } from "./badge.tsx";

const LOOK = {
  flagged: { label: "Flagged", variant: "destructive", weight: "font-medium" },
  notFlagged: { label: "Not flagged", variant: "secondary", weight: "font-medium" },
  error: { label: "Error", variant: "outline", weight: "font-normal" },
} as const;

type Props =
  | {
      result: keyof typeof LOOK;
      /** The score ("Score 0.91") or the error in words ("timeout · no answer in 10 s"). */
      detail: string;
      /** When the checker answered: "14:02:28". */
      time: string;
    }
  | {
      result: "none";
      /** Why the checker said nothing, if the screen knows. */
      note?: string;
    };

/**
 * pen.dev: Agents / Checker result (Result=Flagged|Not flagged|Error|None, #300), what the Output Checker said about
 * a run's posted answer: its Badge with the score or the error, and the time; or a dash and why there is nothing. It
 * only observes (epic #3, P3): no result holds or releases anything.
 */
export function CheckerResult(props: Props) {
  if (props.result === "none") {
    return (
      <div className="flex items-center gap-2 text-13 leading-5 text-muted-foreground">
        <span>—</span>
        {props.note && <span>{props.note}</span>}
      </div>
    );
  }
  const look = LOOK[props.result];
  return (
    <div className="flex items-center gap-2">
      <Badge variant={look.variant}>{look.label}</Badge>
      <span className={`text-13 leading-5 ${look.weight}`}>{props.detail}</span>
      <span className="text-xs leading-normal text-muted-foreground">{props.time}</span>
    </div>
  );
}
