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
        ) : query.data === undefined ? (
          <div className="flex flex-col items-start gap-2" role="alert">
            <p className="text-text-2 m-0 text-[13px]">
              Log settings could not be loaded. Maintainer access is required.
            </p>
            <Button variant="outline" onClick={() => void query.refetch()}>
              Retry
            </Button>
          </div>
        ) : (
          <LogSettings
            projectId={projectId}
            isOwner={isOwner}
            settings={query.data}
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
  const [folderPath, setFolderPath] = useState(settings.folderPath);
  const [yearMonth, setYearMonth] = useState(settings.yearMonth);
  const [timestamps, setTimestamps] = useState(settings.timestamps);
  const [includeAuthor, setIncludeAuthor] = useState(settings.includeAuthor);
  const [correctWithAi, setCorrectWithAi] = useState(settings.correctWithAi);

  const invalidate = () => {
    void utils.log.settings.invalidate({ projectId });
  };
  const onError = (error: { data?: { code?: string } | null }) => {
    toast.error(
      error.data?.code === "CONFLICT"
        ? "The log settings changed. Reload and try again."
        : "Could not update the log settings. Check your access and try again.",
    );
    invalidate();
  };
  const enable = api.log.enable.useMutation({
    onSuccess: () => {
      toast.success("Log enabled");
      invalidate();
      void utils.document.list.invalidate();
      void utils.folder.tree.invalidate();
      void utils.project.get.invalidate({ projectId });
    },
    onError,
  });
  const update = api.log.update.useMutation({
    onSuccess: () => {
      toast.success("Log settings saved");
      invalidate();
      void utils.project.get.invalidate({ projectId });
    },
    onError,
  });
  const disable = api.log.disable.useMutation({
    onSuccess: () => {
      toast.success("Log disabled");
      invalidate();
      void utils.project.get.invalidate({ projectId });
    },
    onError,
  });
  const busy = enable.isPending || update.isPending || disable.isPending;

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

      {!settings.folderExists ? (
        <p className="text-danger m-0 text-[12px]">
          The configured folder no longer exists. Choose a folder before the
          next entry.
        </p>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="log-folder">Target folder</Label>
        <Select
          value={folderPath === "" ? ROOT : folderPath}
          onValueChange={(value) => setFolderPath(value === ROOT ? "" : value)}
          disabled={busy || !isOwner}
        >
          <SelectTrigger id="log-folder" className="w-64">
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
      </div>

      {!settings.enabled ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-text-2 m-0 text-[13px]">
            Enabling adds a Log section for Editors and appends entries to one
            page per day in this folder.
          </p>
          {isOwner ? (
            <Button
              disabled={busy}
              onClick={() =>
                enable.mutate({
                  projectId,
                  expectedRevision: settings.revision,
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
          disabled={busy || !isOwner}
          aria-label="Log options"
        >
          <label className="flex items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={yearMonth}
              onChange={(event) => setYearMonth(event.target.checked)}
            />
            Organize pages by year and month
          </label>
          <label className="flex items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={timestamps}
              onChange={(event) => setTimestamps(event.target.checked)}
            />
            Add a timestamp to each update
          </label>
          <label className="flex items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={includeAuthor}
              onChange={(event) => setIncludeAuthor(event.target.checked)}
            />
            Prefix updates with the submitter&apos;s name
          </label>
          <label className="flex items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={correctWithAi}
              onChange={(event) => setCorrectWithAi(event.target.checked)}
            />
            Correct updates with AI
          </label>
          {isOwner ? (
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={busy}
                onClick={() =>
                  update.mutate({
                    projectId,
                    expectedRevision: settings.revision,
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
                disabled={busy}
                onClick={() =>
                  disable.mutate({
                    projectId,
                    expectedRevision: settings.revision,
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
