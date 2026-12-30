import { DownloadCloud, FolderOpen, KeyRound, FolderGit2, X } from "lucide-react";
import { useApp } from "../store";
import { useBbAccount } from "../hooks/queries";
import { openRepositoryDialog, openRepositoryPath } from "./openRepo";

export function Welcome() {
  const recent = useApp((s) => s.recent);
  const setCloneOpen = useApp((s) => s.setCloneOpen);
  const setSettingsOpen = useApp((s) => s.setSettingsOpen);
  const { data: account } = useBbAccount();

  return (
    <div className="welcome">
      <div className="welcome-inner">
        <h1>Gitterminal</h1>
        <div className="tagline">A dense git client built around Bitbucket Cloud.</div>
        <div className="welcome-actions">
          <button className="welcome-card" onClick={openRepositoryDialog}>
            <FolderOpen size={18} color="var(--accent)" />
            <span className="wc-title">Open repository</span>
            <span className="wc-sub">A local folder · ⌘O</span>
          </button>
          <button className="welcome-card" onClick={() => setCloneOpen(true)}>
            <DownloadCloud size={18} color="var(--accent)" />
            <span className="wc-title">Clone from Bitbucket</span>
            <span className="wc-sub">Browse your workspaces</span>
          </button>
          <button className="welcome-card" onClick={() => setSettingsOpen(true)}>
            <KeyRound size={18} color={account ? "var(--green)" : "var(--yellow)"} />
            <span className="wc-title">{account ? account.user.display_name : "Connect Bitbucket"}</span>
            <span className="wc-sub">{account ? "Signed in" : "Sign in to your account"}</span>
          </button>
        </div>
        {recent.length > 0 && (
          <>
            <div className="palette-group" style={{ paddingLeft: 2 }}>
              Recent repositories
            </div>
            <div className="recent-list">
              {recent.map((r) => (
                <div key={r.root} className="recent-item" onClick={() => openRepositoryPath(r.root)}>
                  <FolderGit2 size={15} className="dim" />
                  <span style={{ fontWeight: 500 }}>{r.name}</span>
                  <span className="faint ellipsis grow">{r.root.replace(/^\/Users\/[^/]+/, "~")}</span>
                  <button
                    className="icon-btn"
                    title="Remove from list"
                    onClick={(e) => {
                      e.stopPropagation();
                      useApp.setState((s) => ({ recent: s.recent.filter((x) => x.root !== r.root) }));
                    }}
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
