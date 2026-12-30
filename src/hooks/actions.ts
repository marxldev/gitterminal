import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { create } from "zustand";
import { errorMessage, git } from "../lib/ipc";
import { isBitbucketHttpsUrl } from "../lib/bitbucket";
import { toast } from "../components/ui";
import { useApp } from "../store";
import { useInvalidateRepo, useRefs, useStatus } from "./queries";
import { queryClient } from "../queryClient";
import type { Refs, Status } from "../lib/types";

// ---------------------------------------------------------------- busy state + progress lines

interface Busy {
  ops: Record<string, { label: string; line: string }>;
  start: (id: string, label: string) => void;
  progress: (id: string, line: string) => void;
  end: (id: string) => void;
}

export const useBusy = create<Busy>((set) => ({
  ops: {},
  start: (id, label) => set((s) => ({ ops: { ...s.ops, [id]: { label, line: "" } } })),
  progress: (id, line) =>
    set((s) => (s.ops[id] ? { ops: { ...s.ops, [id]: { ...s.ops[id], line } } } : {})),
  end: (id) =>
    set((s) => {
      const ops = { ...s.ops };
      delete ops[id];
      return { ops };
    }),
}));

/** Subscribe once to git progress events emitted by the backend. */
export function useProgressListener() {
  useEffect(() => {
    const un = listen<{ opId: string; line: string }>("git-progress", (e) => {
      useBusy.getState().progress(e.payload.opId, e.payload.line);
    });
    return () => {
      un.then((f) => f());
    };
  }, []);
}

let opCounter = 0;
export const newOpId = () => `op-${Date.now()}-${++opCounter}`;

/** Run a git action with error toasts and a refresh of the repo's queries afterwards. */
export function useGitAction() {
  const invalidate = useInvalidateRepo();
  const repo = useApp((s) => s.active);
  return async function run<T>(
    label: string,
    fn: (repo: string) => Promise<T>,
    opts: { success?: string; quiet?: boolean } = {},
  ): Promise<T | undefined> {
    if (!repo) return;
    const id = newOpId();
    useBusy.getState().start(id, label);
    try {
      const res = await fn(repo);
      if (opts.success) toast.success(opts.success);
      return res;
    } catch (e) {
      if (!opts.quiet) toast.error(`${label} failed`, errorMessage(e));
      throw e;
    } finally {
      useBusy.getState().end(id);
      invalidate(repo);
    }
  };
}

function tokenFor(refs: Refs | undefined, remote: string | null): boolean {
  const { useTokenForHttps } = useApp.getState().settings;
  if (!useTokenForHttps || !refs) return false;
  const r = refs.remotes.find((x) => x.name === remote) ?? refs.remotes[0];
  return isBitbucketHttpsUrl(r?.url);
}

/** Fetch / pull / push with progress reporting. */
export function useNetworkActions() {
  const repo = useApp((s) => s.active);
  const { data: refs } = useRefs(repo);
  const { data: status } = useStatus(repo);
  const invalidate = useInvalidateRepo();

  /** Run a network operation with progress; resolves to whether it succeeded. */
  async function network(label: string, fn: (opId: string) => Promise<string>, success: string | null): Promise<boolean> {
    if (!repo) return false;
    const id = newOpId();
    useBusy.getState().start(id, label);
    try {
      await fn(id);
      if (success) toast.success(success);
      return true;
    } catch (e) {
      toast.error(`${label} failed`, errorMessage(e));
      return false;
    } finally {
      useBusy.getState().end(id);
      invalidate(repo);
      queryClient.invalidateQueries({ queryKey: ["bb"] });
    }
  }

  /** origin if it exists, else the first remote. */
  const primaryRemote = (): string => {
    if (refs?.remotes.some((r) => r.name === "origin")) return "origin";
    return refs?.remotes[0]?.name ?? "origin";
  };

  const defaultRemote = (st: Status | undefined): string => {
    const upstreamRemote = st?.upstream?.split("/")[0];
    if (upstreamRemote && refs?.remotes.some((r) => r.name === upstreamRemote)) return upstreamRemote;
    return primaryRemote();
  };

  return {
    fetch: () =>
      network("Fetch", (id) => git.fetch(repo!, id, tokenFor(refs, defaultRemote(status))), "Fetched all remotes"),
    pull: () => {
      if (!status?.upstream) {
        toast.error("Nothing to pull", "The current branch has no upstream branch.");
        return;
      }
      const mode = useApp.getState().settings.pullMode;
      return network("Pull", (id) => git.pull(repo!, id, tokenFor(refs, defaultRemote(status)), mode), "Pulled");
    },
    push: (force = false) => {
      if (status?.detached) {
        toast.error("Cannot push", "HEAD is detached. Check out a branch first.");
        return;
      }
      const remote = defaultRemote(status);
      const setUpstream = !status?.upstream;
      return network(
        force ? "Force push" : "Push",
        (id) => git.push(repo!, id, tokenFor(refs, remote), remote, setUpstream, force),
        setUpstream ? `Pushed and set upstream to ${remote}/${status?.branch}` : "Pushed",
      );
    },
    deleteRemoteBranch: (remoteBranch: string) => {
      const [remote, ...rest] = remoteBranch.split("/");
      return network(
        "Delete remote branch",
        (id) => git.deleteRemoteBranch(repo!, id, tokenFor(refs, remote), remote, rest.join("/")),
        `Deleted ${remoteBranch}`,
      );
    },
    /** Fetch quietly (no success toast); used before flow steps. */
    fetchQuiet: () => network("Fetch", (id) => git.fetch(repo!, id, tokenFor(refs, primaryRemote())), null),
    /** Push named branches and/or `refs/tags/…` to a remote. */
    pushRefs: (
      remote: string,
      refNames: string[],
      opts: { setUpstream?: boolean; label?: string; success?: string | null } = {},
    ) =>
      network(
        opts.label ?? "Push",
        (id) => git.pushRefs(repo!, id, tokenFor(refs, remote), remote, refNames, !!opts.setUpstream),
        opts.success === undefined ? `Pushed ${refNames.map((r) => r.replace(/^refs\/tags\//, "")).join(", ")}` : opts.success,
      ),
    pushTag: (tag: string, remote = primaryRemote()) =>
      network(
        "Push tag",
        (id) => git.pushRefs(repo!, id, tokenFor(refs, remote), remote, [`refs/tags/${tag}`], false),
        `Pushed tag ${tag} to ${remote}`,
      ),
    deleteRemoteTag: (tag: string, remote = primaryRemote()) =>
      network(
        "Delete remote tag",
        (id) => git.deleteRemoteTag(repo!, id, tokenFor(refs, remote), remote, tag),
        `Deleted tag ${tag} on ${remote}`,
      ),
    primaryRemote,
    tokenFor: (remote: string | null) => tokenFor(refs, remote),
  };
}
