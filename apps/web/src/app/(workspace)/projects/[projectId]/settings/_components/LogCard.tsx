"use client";

import { useState } from "react";
import { toast } from "sonner";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "~/components/ui/card";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { dataUnlessAccessError } from "~/lib/query-presentation";
import { api, type RouterOutputs } from "~/trpc/react";

type Settings = RouterOutputs["log"]["settings"];

const ROOT = "__root__";

export function LogCard({
  projectId,
  isOwner,
}: {
  projectId: string;
  isOwner: boolean;
}) {
  const query = api.log.settings.useQuery({ projectId }, { retry: false });
  const settings = dataUnlessAccessError(query.data, query.error);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Log</CardTitle>
        <CardDescription>
          A running project log appended to one page per day.
        </CardDescription>
      </CardHeader>
      <CardContent aria-label="Log settings">
        {query.isLoading ? (
          <Skeleton className="h-32 w-full" />
        ) : settings === undefined ? (
          <div className="flex flex-col items-start gap-2" role="alert">
            <p className="text-text-2 m-0 text-[13px]">
              {query.error?.data?.code === "FORBIDDEN"
                ? "Maintainer access is required to see the log settings."
                : "Log settings could not be loaded."}
            </p>
            <Button variant="outline" onClick={() => void query.refetch()}>
              Retry
            </Button>
          </div>
        ) : (
          <LogSettings
            key={isOwner ? "owner" : "maintainer"}
            projectId={projectId}
            isOwner={isOwner}
            settings={settings}
          />
        )}
      </CardContent>
    </Card>
  );
}

export function LogSettings({
  projectId,
  isOwner,
  settings,
}: {
  projectId: string;
  isOwner: boolean;
  settings: Settings;
}) {
  const utils = api.useUtils();
  const tree = api.folder.tree.useQuery({ projectId });
  const [draft, setDraft] = useState<Settings | null>(null);
  const [folderError, setFolderError] = useState<string | null>(null);
  const values = draft ?? settings;
  const {
    folderPath,
    yearMonth,
    timestamps,
    includeAuthor,
    correctWithAi,
    revision: expectedRevision,
  } = values;
  const stale = expectedRevision !== settings.revision;

  const discardDraft = () => {
    setDraft(null);
    setFolderError(null);
  };
  const saved = (result: Settings, message: string) => {
    const project = { projectId: result.projectId };
    utils.log.settings.setData(project, (previous) =>
      previous && previous.revision > result.revision ? previous : result,
    );
    discardDraft();
    toast.success(message);
    void utils.project.get.invalidate(project);
    return utils.log.settings.invalidate(project);
  };
  const onError = (error: {
    message: string;
    data?: { code?: string; field?: string } | null;
  }) => {
    if (
      error.data?.code === "BAD_REQUEST" &&
      error.data.field === "folderPath"
    ) {
      setFolderError(error.message);
      return;
    }
    toast.error(
      error.data?.code === "CONFLICT"
        ? error.message
        : "Could not update the log settings. Check your access and try again.",
    );
    void utils.log.settings.invalidate({ projectId });
  };
  const enable = api.log.enable.useMutation({
    onSuccess: (result) => {
      void utils.document.list.invalidate({ projectId: result.projectId });
      void utils.folder.tree.invalidate({ projectId: result.projectId });
      return saved(result, "Log enabled");
    },
    onError,
  });
  const update = api.log.update.useMutation({
    onSuccess: (result) => saved(result, "Log settings saved"),
    onError,
  });
  const disable = api.log.disable.useMutation({
    onSuccess: (result) => saved(result, "Log disabled"),
    onError,
  });
  const busy = enable.isPending || update.isPending || disable.isPending;
  const locked = !isOwner || busy || stale;
  const dirty =
    folderPath !== settings.folderPath ||
    yearMonth !== settings.yearMonth ||
    timestamps !== settings.timestamps ||
    includeAuthor !== settings.includeAuthor ||
    correctWithAi !== settings.correctWithAi;

  const untracked = new Set(tree.data?.untrackedFolders ?? []);
  const folders = (tree.data?.folders ?? []).filter(
    (path) => !untracked.has(path),
  );
  const options =
    folderPath !== "" && !folders.includes(folderPath)
      ? [...folders, folderPath]
      : folders;
  const label = (path: string) =>
    path
      .split("/")
      .map(
        (segment, index, all) =>
          tree.data?.folderNames[all.slice(0, index + 1).join("/")] ?? segment,
      )
      .join(" / ");

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={settings.enabled ? "default" : "secondary"}>
          {settings.enabled ? "Enabled" : "Off"}
        </Badge>
        <Badge variant={settings.routeReady ? "outline" : "destructive"}>
          {settings.routeReady ? "AI route ready" : "No AI route"}
        </Badge>
      </div>

      {stale ? (
        <div className="flex flex-col items-start gap-2" role="alert">
          <p className="text-text-2 m-0 text-[13px]">
            Log settings changed while you were editing. Loading the latest
            settings will discard your unsaved changes.
          </p>
          <Button variant="outline" disabled={busy} onClick={discardDraft}>
            Load latest settings
          </Button>
        </div>
      ) : !settings.folderExists ? (
        <p className="text-danger m-0 text-[12px]">
          The configured folder no longer exists. Choose a folder before the
          next entry.
        </p>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="log-folder">Target folder</Label>
        <Select
          value={folderPath === "" ? ROOT : folderPath}
          onValueChange={(value) => {
            setFolderError(null);
            setDraft({ ...values, folderPath: value === ROOT ? "" : value });
          }}
          disabled={locked}
        >
          <SelectTrigger
            id="log-folder"
            className="w-64"
            aria-invalid={!!folderError}
            aria-describedby={folderError ? "log-folder-error" : undefined}
          >
            <SelectValue placeholder="Project root" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ROOT}>Project root</SelectItem>
            {options.map((path) => (
              <SelectItem key={path} value={path}>
                {label(path)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-text-3 m-0 text-[12px]">
          {folderPath === "" ? "Project root" : label(folderPath)}
        </p>
        {folderError ? (
          <p
            id="log-folder-error"
            className="text-danger m-0 text-[12px]"
            role="alert"
          >
            {folderError}
          </p>
        ) : null}
      </div>

      {!settings.enabled ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-text-2 m-0 text-[13px]">
            Enabling adds a Log section for Editors and appends entries to one
            page per day in this folder.
          </p>
          {isOwner ? (
            <Button
              disabled={locked}
              onClick={() =>
                enable.mutate({
                  projectId,
                  expectedRevision,
                  folderPath,
                })
              }
            >
              {enable.isPending ? "Enabling…" : "Enable log"}
            </Button>
          ) : (
            <p className="text-text-3 m-0 text-[12px]">
              A project Owner can enable it.
            </p>
          )}
        </div>
      ) : (
        <fieldset
          className="flex flex-col gap-3"
          disabled={locked}
          aria-label="Log options"
        >
          <label className="flex items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={yearMonth}
              onChange={(event) => {
                setFolderError(null);
                setDraft({ ...values, yearMonth: event.target.checked });
              }}
            />
            Organize pages by year and month
          </label>
          <label className="flex items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={timestamps}
              onChange={(event) =>
                setDraft({ ...values, timestamps: event.target.checked })
              }
            />
            Add a timestamp to each update
          </label>
          <label className="flex items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={includeAuthor}
              onChange={(event) =>
                setDraft({ ...values, includeAuthor: event.target.checked })
              }
            />
            Prefix updates with the submitter&apos;s name
          </label>
          <label className="flex items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={correctWithAi}
              onChange={(event) =>
                setDraft({ ...values, correctWithAi: event.target.checked })
              }
            />
            Correct updates with AI
          </label>
          {isOwner ? (
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={locked || !dirty}
                onClick={() =>
                  update.mutate({
                    projectId,
                    expectedRevision,
                    folderPath,
                    yearMonth,
                    timestamps,
                    includeAuthor,
                    correctWithAi,
                  })
                }
              >
                {update.isPending ? "Saving…" : "Save"}
              </Button>
              <Button
                variant="outline"
                disabled={locked}
                onClick={() =>
                  disable.mutate({
                    projectId,
                    expectedRevision,
                  })
                }
              >
                Disable
              </Button>
            </div>
          ) : null}
        </fieldset>
      )}

      <p className="text-text-3 m-0 text-[12px]">
        AI correction uses the Assistant model route. Entries save unchanged
        when it is missing.
      </p>
    </div>
  );
}
