"use client";

import {
  MAX_LOG_ENTRY_CHARS,
  normalizeLogText,
} from "@weaver/core/documents/log";
import { projectRoleAtLeast } from "@weaver/core/roles";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "~/components/ui/button";
import { Label } from "~/components/ui/label";
import { Skeleton } from "~/components/ui/skeleton";
import { dataUnlessAccessError } from "~/lib/query-presentation";
import { useUnsavedChangesGuard } from "~/lib/use-unsaved-changes-guard";
import { api } from "~/trpc/react";

function localDateParts(now: Date) {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  const hours = String(now.getHours()).padStart(2, "0");
  const minutes = String(now.getMinutes()).padStart(2, "0");
  return {
    localDate: `${now.getFullYear()}-${month}-${day}`,
    localTime: `${hours}:${minutes}`,
  };
}

export default function ProjectLogPage() {
  const params = useParams<{ projectId: string }>();
  const projectId = params.projectId;
  const projectQuery = api.project.get.useQuery(
    { projectId },
    { enabled: projectId.length > 0 },
  );
  const project = dataUnlessAccessError(projectQuery.data, projectQuery.error);

  if (!project) {
    if (projectQuery.isLoading)
      return (
        <div className="flex w-full flex-col gap-4">
          <Skeleton className="h-7 w-40" />
          <Skeleton className="h-64 w-full rounded-xl" />
        </div>
      );
    return (
      <div className="flex w-full flex-col items-start gap-2">
        <h1 className="text-text m-0 text-[20px] font-semibold">
          Project not found
        </h1>
        <p className="text-text-3 m-0 text-[13px]">
          This project may have been deleted, or you do not have access to it.
        </p>
        <Button asChild variant="outline" className="mt-2">
          <Link href="/">Back to your documents</Link>
        </Button>
      </div>
    );
  }

  if (!projectRoleAtLeast(project.myRole, "Editor"))
    return (
      <div className="flex w-full flex-col gap-2">
        <h1 className="text-text m-0 text-[20px] font-semibold">Log</h1>
        <p className="text-text-3 m-0 text-[13px]">
          {project.logEnabled
            ? "You need write access to add log entries."
            : "The log is not enabled for this project."}
        </p>
      </div>
    );

  return (
    <LogCompose
      key={projectId}
      projectId={projectId}
      enabled={project.logEnabled}
      aiCorrection={project.logAiCorrection}
    />
  );
}

function LogCompose({
  projectId,
  enabled,
  aiCorrection,
}: {
  projectId: string;
  enabled: boolean;
  aiCorrection: boolean;
}) {
  const utils = api.useUtils();
  const [text, setText] = useState("");
  useUnsavedChangesGuard(normalizeLogText(text).length > 0);
  const [last, setLast] = useState<{
    documentId: string;
    title: string;
  } | null>(null);
  const append = api.log.append.useMutation({
    onSuccess: (result, input) => {
      setText("");
      setLast({ documentId: result.documentId, title: result.title });
      toast.success("Added to the log");
      if (result.correctionWarning)
        toast.warning("Saved without AI correction.");
      const project = { projectId: input.projectId };
      const page = { ...project, documentId: result.documentId };
      void utils.document.get.invalidate(page);
      void utils.document.history.invalidate(page);
      void utils.document.list.invalidate(project);
      void utils.folder.tree.invalidate(project);
      void utils.project.get.invalidate(project);
    },
    onError: async (error, input) => {
      toast.error(error.message || "Could not add the log entry.");
      if (
        error.data?.code === "CONFLICT" ||
        error.data?.code === "PRECONDITION_FAILED"
      ) {
        await utils.project.get.invalidate({ projectId: input.projectId });
      }
    },
  });

  if (!enabled)
    return (
      <div className="flex w-full flex-col gap-2">
        <h1 className="text-text m-0 text-[20px] font-semibold">Log</h1>
        <p className="text-text-3 m-0 text-[13px]">
          The log is not enabled for this project.
        </p>
        {text && (
          <>
            <Label htmlFor="log-draft">
              Copy your unsaved update before leaving.
            </Label>
            <textarea
              id="log-draft"
              readOnly
              rows={8}
              value={text}
              className="border-line bg-surface rounded-lg border p-2 text-[13px]"
            />
          </>
        )}
      </div>
    );

  const value = normalizeLogText(text);
  const excess = value.length - MAX_LOG_ENTRY_CHARS;
  const blocked = append.isPending || value.length === 0 || excess > 0;
  const submit = () => {
    if (blocked) return;
    const { localDate, localTime } = localDateParts(new Date());
    append.mutate({ projectId, text: value, localDate, localTime });
  };

  return (
    <div className="flex w-full flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="text-text m-0 text-[20px] font-semibold">Log</h1>
        <p className="text-text-3 m-0 text-[13px]">
          Append an update to today&apos;s log page.
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="log-entry">Update</Label>
        <textarea
          id="log-entry"
          value={text}
          rows={8}
          // A disabled field would lose keyboard focus on every submit.
          readOnly={append.isPending}
          aria-invalid={excess > 0}
          aria-describedby={excess > 0 ? "log-entry-error" : undefined}
          placeholder="What happened today?"
          className="border-line bg-surface text-text focus-visible:ring-brand/50 w-full resize-y rounded-lg border p-2 text-[13px] outline-none focus-visible:ring-2"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault();
              submit();
            }
          }}
        />
        <p className="text-text-3 m-0 text-[12px]">
          {value.length.toLocaleString("en-US")} /{" "}
          {MAX_LOG_ENTRY_CHARS.toLocaleString("en-US")} characters · Markdown is
          supported · Ctrl/Cmd+Enter to add
        </p>
        {excess > 0 ? (
          <p
            id="log-entry-error"
            className="text-danger m-0 text-[12px]"
            role="alert"
          >
            The update is {excess.toLocaleString("en-US")}{" "}
            {excess === 1 ? "character" : "characters"} too long. Shorten it or
            split it into several updates.
          </p>
        ) : null}
        {aiCorrection ? (
          <p className="text-text-3 m-0 text-[12px]">
            AI correction is on. Entries save unchanged when no Assistant model
            route is available.
          </p>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={submit} disabled={blocked}>
          {append.isPending ? "Adding…" : "Add to log"}
        </Button>
        {last ? (
          <span className="text-text-2 text-[13px]">
            Added to{" "}
            <Link
              className="underline"
              href={`/projects/${projectId}/documents/${last.documentId}`}
            >
              {last.title}
            </Link>
          </span>
        ) : null}
      </div>
    </div>
  );
}
