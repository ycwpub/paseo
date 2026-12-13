import type { z } from "zod";
import type {
  Review,
  ReviewTodoSchema,
  AssistantRhythmMessageSchema,
} from "@getpaseo/protocol/personal-media";
import { addDays, dateInZone, dayWindow } from "./time.js";

export type ReviewTodo = z.infer<typeof ReviewTodoSchema>;
export type AssistantRhythmMessage = z.infer<typeof AssistantRhythmMessageSchema>;
export function weeklyPages(
  date: string,
  timezone: string,
  todos: ReviewTodo[],
  messages: AssistantRhythmMessage[],
): NonNullable<Review["pages"]> {
  const from = Date.parse(dayWindow(date, timezone).from);
  const to = Date.parse(dayWindow(addDays(date, 6), timezone).to);
  const inWeek = (at: string) => Date.parse(at) >= from && Date.parse(at) < to;
  const completed = todos.filter((t) => t.state === "done" && t.closedAt && inWeek(t.closedAt));
  const stuck = todos
    .filter(
      (t) =>
        t.state === "open" &&
        Date.parse(t.createdAt) < to &&
        to - Date.parse(t.updatedAt) >= 7 * 86400000,
    )
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.id.localeCompare(b.id));
  const worked = todos.filter(
    (t) =>
      inWeek(t.createdAt) ||
      (t.closedAt && inWeek(t.closedAt)) ||
      (t.state === "open" && inWeek(t.updatedAt)),
  );
  const projects = new Map<string, number>();
  for (const todo of worked)
    projects.set(
      todo.project ?? "Unassigned",
      (projects.get(todo.project ?? "Unassigned") ?? 0) + 1,
    );
  const days = Array.from({ length: 7 }, (_, i) => ({
    date: addDays(date, i),
    hours: Array<number>(24).fill(0),
  }));
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "2-digit",
    hourCycle: "h23",
  });
  const relevant = messages.filter((m) => inWeek(m.at));
  for (const message of relevant) {
    const day = days.find((d) => d.date === dateInZone(message.at, timezone));
    if (day) day.hours[Number(formatter.format(Date.parse(message.at)))]!++;
  }
  return [
    {
      kind: "summary",
      measures: {
        completed: completed.length,
        created: todos.filter((t) => inWeek(t.createdAt)).length,
        messages: relevant.length,
      },
    },
    { kind: "stuck", items: stuck.slice(0, 100) },
    {
      kind: "effort",
      bars: [...projects]
        .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
        .slice(0, 100)
        .map(([project, count]) => ({ project, count })),
    },
    { kind: "rhythm", days },
  ];
}
