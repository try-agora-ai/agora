import type { RoutineResponse } from "@agora/contracts";

/** The schedules the dialog builds without asking for cron; anything else is a Custom cron. */
export type Frequency = "daily" | "weekdays" | "weekly" | "custom";

export type Schedule = {
  frequency: Frequency;
  /** "HH:MM", 24 hours. */
  time: string;
  /** 0 is Sunday, as cron counts. */
  weekday: number;
  /** The raw expression, for Custom. */
  cron: string;
};

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const pad = (value: number) => String(value).padStart(2, "0");

/** The cron of a schedule the picker built; Custom is the expression as typed. */
export function cronOf(schedule: Schedule): string {
  if (schedule.frequency === "custom") return schedule.cron.trim();
  const [hours = "9", minutes = "0"] = schedule.time.split(":");
  const at = `${Number(minutes)} ${Number(hours)}`;
  if (schedule.frequency === "daily") return `${at} * * *`;
  if (schedule.frequency === "weekdays") return `${at} * * 1-5`;
  return `${at} * * ${schedule.weekday}`;
}

const PRESET = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6])$/;

/** The picker's reading of a cron: one of its presets, or Custom with the expression. */
export function scheduleOf(cron: string): Schedule {
  const match = PRESET.exec(cron.trim());
  const minutes = Number(match?.[1]);
  const hours = Number(match?.[2]);
  if (!match || minutes > 59 || hours > 23) return { frequency: "custom", time: "09:00", weekday: 1, cron };
  const time = `${pad(hours)}:${pad(minutes)}`;
  const day = match[3];
  if (day === "*") return { frequency: "daily", time, weekday: 1, cron };
  if (day === "1-5") return { frequency: "weekdays", time, weekday: 1, cron };
  return { frequency: "weekly", time, weekday: Number(day), cron };
}

function timeText(time: string): string {
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  return new Date(2000, 0, 1, hours, minutes).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

/** "Weekdays at 9:00 AM", or the raw cron when it is not one of the presets. */
function describeCron(cron: string): string {
  const schedule = scheduleOf(cron);
  switch (schedule.frequency) {
    case "daily":
      return `Every day at ${timeText(schedule.time)}`;
    case "weekdays":
      return `Weekdays at ${timeText(schedule.time)}`;
    case "weekly":
      return `Every ${WEEKDAYS[schedule.weekday]} at ${timeText(schedule.time)}`;
    default:
      return `Cron ${cron}`;
  }
}

/** What fires the Routine, for its row. */
export function describeTrigger(trigger: RoutineResponse["trigger"]): string {
  return trigger.type === "webhook" ? "Webhook" : `${describeCron(trigger.cron)} (${trigger.timezone})`;
}

/** The person's own time zone, the default of a new schedule. */
export function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}
