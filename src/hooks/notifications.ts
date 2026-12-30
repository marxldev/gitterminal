import { useEffect, useRef } from "react";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { pipelineStatus, type RunStatus } from "../lib/bitbucket";
import { useApp } from "../store";
import { useBitbucketRepo, usePipelines } from "./queries";

let permission: Promise<boolean> | null = null;
async function canNotify() {
  if (!permission) {
    permission = (async () => {
      if (await isPermissionGranted()) return true;
      return (await requestPermission()) === "granted";
    })();
  }
  return permission;
}

/** Desktop notification when a pipeline of the active repository finishes. */
export function usePipelineNotifications() {
  const repo = useApp((s) => s.active);
  const enabled = useApp((s) => s.settings.notifyPipelines);
  const bbRef = useBitbucketRepo(repo);
  const { data } = usePipelines(bbRef);
  const seen = useRef(new Map<string, RunStatus>());
  const scope = useRef<string | null>(null);

  useEffect(() => {
    if (!data || !bbRef) return;
    const key = `${bbRef.workspace}/${bbRef.repo}`;
    const first = scope.current !== key;
    scope.current = key;
    if (first) seen.current.clear();
    for (const p of data.values) {
      const now = pipelineStatus(p.state);
      const before = seen.current.get(p.uuid);
      seen.current.set(p.uuid, now);
      if (first || !enabled || !before) continue;
      const wasLive = before === "running" || before === "pending";
      const isDone = now === "success" || now === "failed" || now === "error" || now === "stopped";
      if (wasLive && isDone) {
        canNotify().then((ok) => {
          if (!ok) return;
          const icon = now === "success" ? "✅" : now === "stopped" ? "⏹" : "❌";
          sendNotification({
            title: `${icon} Pipeline #${p.build_number} ${now === "success" ? "passed" : now}`,
            body: `${bbRef.repo} · ${p.target.ref_name ?? p.target.source ?? ""}`,
          });
        });
      }
    }
  }, [data, bbRef, enabled]);
}
