import { zUuid } from "@weaver/core/security/uuid";

export function initialBackgroundWorkFilters(
  params: Record<string, string | string[] | undefined>,
): { audience: "mine" | "projects"; projectId: string } {
  const projectId = zUuid().safeParse(params.projectId);
  return {
    audience: params.audience === "projects" ? "projects" : "mine",
    projectId: projectId.success ? projectId.data : "",
  };
}
