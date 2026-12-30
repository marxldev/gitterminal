import { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { open } from "@tauri-apps/plugin-dialog";
import { Lock, Globe, Search } from "lucide-react";
import { bb, errorMessage, git } from "../lib/ipc";
import { isBitbucketHttpsUrl } from "../lib/bitbucket";
import { relTime } from "../lib/format";
import type { BbRepo, BbWorkspace } from "../lib/types";
import { useApp } from "../store";
import { useBbAccount } from "../hooks/queries";
import { newOpId, useBusy } from "../hooks/actions";
import { Modal, Spinner, toast } from "./ui";

export function CloneDialog() {
  const setOpen = useApp((s) => s.setCloneOpen);
  const settings = useApp((s) => s.settings);
  const update = useApp((s) => s.updateSettings);
  const openRepo = useApp((s) => s.openRepo);
  const { data: account } = useBbAccount();
  const [tab, setTab] = useState<"bitbucket" | "url">(account ? "bitbucket" : "url");
  const [workspace, setWorkspace] = useState<string>("");
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [repo, setRepo] = useState<BbRepo | null>(null);
  const [url, setUrl] = useState("");
  const [parent, setParent] = useState(settings.defaultCloneDir);
  const [folder, setFolder] = useState("");
  const [protocol, setProtocol] = useState(settings.cloneProtocol);
  const [opId, setOpId] = useState<string | null>(null);
  const progress = useBusy((s) => (opId ? s.ops[opId]?.line : undefined));

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 250);
    return () => clearTimeout(t);
  }, [search]);

  const workspaces = useQuery({
    queryKey: ["bb", "workspaces"],
    queryFn: async () => {
      const list = await bb.workspaces();
      return list
        .map((w) => (w.workspace ?? w) as BbWorkspace)
        .filter((w) => w.slug)
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    enabled: !!account,
    staleTime: 5 * 60_000,
  });

  useEffect(() => {
    if (!workspace && workspaces.data?.length) setWorkspace(workspaces.data[0].slug);
  }, [workspaces.data, workspace]);

  const repos = useInfiniteQuery({
    queryKey: ["bb", "repos", workspace, debounced],
    queryFn: ({ pageParam }) => bb.repositories(workspace, debounced || null, pageParam),
    initialPageParam: 1,
    getNextPageParam: (last, all) => (last.next ? all.length + 1 : undefined),
    enabled: !!account && !!workspace,
  });
  const repoList = useMemo(() => repos.data?.pages.flatMap((p) => p.values) ?? [], [repos.data]);

  const cloneUrl = useMemo(() => {
    if (tab === "url") return url.trim();
    if (!repo) return "";
    return repo.links.clone?.find((c) => c.name === protocol)?.href.replace(/^https:\/\/[^@]+@/, "https://") ?? "";
  }, [tab, url, repo, protocol]);

  useEffect(() => {
    const m = /\/([^/]+?)(?:\.git)?\/?$/.exec(cloneUrl);
    if (m) setFolder(m[1]);
  }, [cloneUrl]);

  const dest = parent && folder ? `${parent.replace(/\/$/, "")}/${folder}` : "";

  const clone = async () => {
    if (!cloneUrl || !dest) return;
    const id = newOpId();
    setOpId(id);
    useBusy.getState().start(id, `Clone ${folder}`);
    try {
      const useToken = settings.useTokenForHttps && isBitbucketHttpsUrl(cloneUrl);
      const info = await git.clone(cloneUrl, dest, id, useToken);
      update({ defaultCloneDir: parent, cloneProtocol: protocol });
      toast.success(`Cloned ${info.name}`);
      openRepo({ root: info.root, name: info.name });
      setOpen(false);
    } catch (e) {
      toast.error("Clone failed", errorMessage(e));
    } finally {
      useBusy.getState().end(id);
      setOpId(null);
    }
  };

  const busy = !!opId;

  return (
    <Modal onClose={() => !busy && setOpen(false)} width={620}>
      <div className="row" style={{ marginBottom: 12 }}>
        <div className="modal-title" style={{ margin: 0 }}>
          Clone repository
        </div>
        <span className="grow" />
        <div className="segmented">
          <button className={tab === "bitbucket" ? "on" : ""} onClick={() => setTab("bitbucket")}>
            Bitbucket
          </button>
          <button className={tab === "url" ? "on" : ""} onClick={() => setTab("url")}>
            URL
          </button>
        </div>
      </div>

      {tab === "bitbucket" &&
        (!account ? (
          <div className="callout">
            Connect your Bitbucket account in Settings to browse workspaces, or clone by URL.
          </div>
        ) : (
          <>
            <div className="row" style={{ marginBottom: 8 }}>
              <select className="select" style={{ width: 200 }} value={workspace} onChange={(e) => setWorkspace(e.target.value)}>
                {workspaces.data?.map((w) => (
                  <option key={w.slug} value={w.slug}>
                    {w.name}
                  </option>
                ))}
              </select>
              <div className="row grow" style={{ position: "relative" }}>
                <Search size={13} style={{ position: "absolute", left: 8 }} className="faint" />
                <input
                  className="input"
                  style={{ paddingLeft: 26 }}
                  autoFocus
                  placeholder="Search repositories"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
            </div>
            <div className="clone-list">
              {(repos.isLoading || workspaces.isLoading) && (
                <div className="empty">
                  <Spinner />
                </div>
              )}
              {repos.error && <div className="diff-note">{errorMessage(repos.error)}</div>}
              {repoList.map((r) => (
                <div
                  key={r.uuid}
                  className={`clone-item ${repo?.uuid === r.uuid ? "on" : ""}`}
                  onClick={() => setRepo(r)}
                >
                  {r.links.avatar?.href ? (
                    <img className="repo-avatar" src={r.links.avatar.href} alt="" />
                  ) : (
                    <span className="repo-avatar" />
                  )}
                  <div className="grow">
                    <div className="row">
                      <span style={{ fontWeight: 500 }} className="ellipsis">
                        {r.name}
                      </span>
                      {r.is_private ? <Lock size={11} className="faint" /> : <Globe size={11} className="faint" />}
                    </div>
                    <div className="faint ellipsis" style={{ fontSize: 11 }}>
                      {r.project?.name ? `${r.project.name} · ` : ""}
                      {r.language ? `${r.language} · ` : ""}updated {relTime(r.updated_on)}
                    </div>
                  </div>
                </div>
              ))}
              {repos.hasNextPage && (
                <div style={{ padding: 8, textAlign: "center" }}>
                  <button className="btn btn-sm" onClick={() => repos.fetchNextPage()} disabled={repos.isFetchingNextPage}>
                    {repos.isFetchingNextPage ? <Spinner size={10} /> : "Load more"}
                  </button>
                </div>
              )}
              {!repos.isLoading && repoList.length === 0 && !repos.error && <div className="diff-note">No repositories found.</div>}
            </div>
            <div className="field">
              <label>Protocol</label>
              <div className="segmented" style={{ alignSelf: "flex-start" }}>
                <button className={protocol === "ssh" ? "on" : ""} onClick={() => setProtocol("ssh")}>
                  SSH
                </button>
                <button className={protocol === "https" ? "on" : ""} onClick={() => setProtocol("https")}>
                  HTTPS
                </button>
              </div>
            </div>
          </>
        ))}

      {tab === "url" && (
        <div className="field">
          <label>Repository URL</label>
          <input
            className="input mono"
            autoFocus
            placeholder="git@bitbucket.org:workspace/repo.git"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </div>
      )}

      <div className="field">
        <label>Clone into</label>
        <div className="row">
          <input className="input" readOnly value={parent} placeholder="Choose a folder" />
          <button
            className="btn"
            onClick={async () => {
              const dir = await open({ directory: true, defaultPath: parent || undefined });
              if (typeof dir === "string") setParent(dir);
            }}
          >
            Choose…
          </button>
          <input className="input" style={{ width: 170 }} value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="folder" />
        </div>
        {dest && <div className="hint mono">{dest}</div>}
      </div>
      {busy && <div className="progress-line ellipsis">{progress || "Starting…"}</div>}
      <div className="modal-actions">
        <button className="btn" disabled={busy} onClick={() => setOpen(false)}>
          Cancel
        </button>
        <button className="btn btn-primary" disabled={busy || !cloneUrl || !dest} onClick={clone}>
          {busy && <Spinner size={11} />} Clone
        </button>
      </div>
    </Modal>
  );
}
