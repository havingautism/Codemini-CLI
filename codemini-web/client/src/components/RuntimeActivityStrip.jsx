import { AgentStatus } from "@/components/assistant-ui/elements/agent-status";
export function RuntimeActivityStrip({ activities = [] }) {
  const visible = activities
    .filter((activity) => activity.key !== "reflect" && activity.key !== "dream")
    .slice(0, 3);
  if (!visible.length) return null;

  return (
    <div className="mb-2 flex flex-wrap items-center justify-center gap-2">
      {visible.map(activity => (
        <AgentStatus
          key={activity.id}
          state={activity.status === "running" ? "working" : activity.status === "error" ? "failed" : "done"}
          label={activity.label}
          className="max-w-full"
          title={[activity.label, activity.detail].filter(Boolean).join(" · ")}
          trailing={activity.detail && <span className="max-w-44 truncate text-xs text-muted-foreground">{activity.detail}</span>}
        />
      ))}
    </div>
  );
}
