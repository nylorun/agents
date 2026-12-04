import { Link } from "react-router-dom";
import { sessionPath } from "@/agent-path";
import type { WorkflowLink } from "@/workflow";

export function WorkflowLinkBanner({
  link,
  workflowName,
}: Readonly<{
  link: WorkflowLink;
  workflowName?: string;
}>) {
  const href = sessionPath(link.workflowSessionId);
  return (
    <div className="flex items-center gap-2 border-b bg-muted/40 px-4 py-2 text-xs">
      <span className="text-muted-foreground">Workflow</span>
      <Link className="font-medium text-primary underline-offset-2 hover:underline" to={href}>
        {workflowName ?? link.workflowSessionId.slice(0, 8)}
      </Link>
      <span className="text-muted-foreground">·</span>
      <span className="font-mono text-muted-foreground">{link.path}</span>
    </div>
  );
}
