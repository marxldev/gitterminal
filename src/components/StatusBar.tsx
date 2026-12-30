import { useQuery } from "@tanstack/react-query";
import { Cloud, CloudOff, GitBranch } from "lucide-react";
import { useApp } from "../store";
import { useBbAccount, useBitbucketRepo, useStatus } from "../hooks/queries";
import { useBusy } from "../hooks/actions";
import { git } from "../lib/ipc";
import { Spinner } from "./ui";
import { ExternalLink } from "./common";

export function StatusBar() {
  const repo = useApp((s) => s.active);
  const { data: status } = useStatus(repo);
  const bbRef = useBitbucketRepo(repo);
  const { data: account, error: accountError } = useBbAccount();
  const ops = useBusy((s) => s.ops);
  const op = Object.values(ops)[0];
  const { data: version } = useQuery({ queryKey: ["git-version"], queryFn: git.version, staleTime: Infinity });
  const setSettingsOpen = useApp((s) => s.setSettingsOpen);

  return (
    <div className="statusbar">
      {status && (
        <span className="sb-item">
          <GitBranch size={12} />
          {status.branch ?? "detached"}
          {status.upstream && (
            <span className="ab">
              <span className="up"> ↑{status.ahead}</span>
              <span className="down"> ↓{status.behind}</span>
            </span>
          )}
          {status.upstream ? <span className="faint">{status.upstream}</span> : status.branch && <span className="faint">no upstream</span>}
        </span>
      )}
      {op && (
        <span className="sb-item sb-progress ellipsis">
          <Spinner size={10} />
          {op.label}
          {op.line && <span className="dim ellipsis"> — {op.line}</span>}
        </span>
      )}
      <span className="grow" />
      {repo && (
        <span className="sb-item faint ellipsis" style={{ maxWidth: 320 }} title={repo}>
          {repo.replace(/^\/Users\/[^/]+/, "~")}
        </span>
      )}
      {bbRef && (
        <span className="sb-item">
          <Cloud size={12} />
          <ExternalLink href={`https://bitbucket.org/${bbRef.workspace}/${bbRef.repo}`}>
            {bbRef.workspace}/{bbRef.repo}
          </ExternalLink>
        </span>
      )}
      <span className="sb-item" style={{ cursor: "pointer" }} onClick={() => setSettingsOpen(true)}>
        {account ? (
          <>
            <Cloud size={12} style={{ color: "var(--green)" }} /> {account.user.display_name}
          </>
        ) : (
          <>
            <CloudOff size={12} style={{ color: accountError ? "var(--red)" : undefined }} />
            {accountError ? "Bitbucket auth error" : "Bitbucket not connected"}
          </>
        )}
      </span>
      {version && <span className="sb-item faint">{version.replace("git version ", "git ")}</span>}
    </div>
  );
}
