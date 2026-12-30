import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { open } from "@tauri-apps/plugin-dialog";
import { LogOut } from "lucide-react";
import { bb, errorMessage } from "../lib/ipc";
import { useApp } from "../store";
import { useBbAccount } from "../hooks/queries";
import { Modal, Spinner, toast } from "./ui";
import { ExternalLink, UserAvatar } from "./common";

type Tab = "bitbucket" | "git" | "appearance";

const SCOPES = [
  "read:user:bitbucket",
  "read:workspace:bitbucket",
  "read:repository:bitbucket",
  "write:repository:bitbucket",
  "read:pullrequest:bitbucket",
  "write:pullrequest:bitbucket",
  "read:pipeline:bitbucket",
  "write:pipeline:bitbucket",
];

export function SettingsModal() {
  const setOpen = useApp((s) => s.setSettingsOpen);
  const [tab, setTab] = useState<Tab>("bitbucket");
  return (
    <Modal onClose={() => setOpen(false)} width={680} className="settings">
      <div className="settings-nav">
        <div className="palette-group" style={{ paddingLeft: 10 }}>
          Settings
        </div>
        <button className={tab === "bitbucket" ? "on" : ""} onClick={() => setTab("bitbucket")}>
          Bitbucket
        </button>
        <button className={tab === "git" ? "on" : ""} onClick={() => setTab("git")}>
          Git
        </button>
        <button className={tab === "appearance" ? "on" : ""} onClick={() => setTab("appearance")}>
          Appearance
        </button>
      </div>
      <div className="settings-body">
        {tab === "bitbucket" && <BitbucketSettings />}
        {tab === "git" && <GitSettings />}
        {tab === "appearance" && <AppearanceSettings />}
      </div>
    </Modal>
  );
}

function BitbucketSettings() {
  const { data: account, isLoading, error } = useBbAccount();
  const qc = useQueryClient();
  const [email, setEmail] = useState(account?.email ?? "");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const settings = useApp((s) => s.settings);
  const update = useApp((s) => s.updateSettings);

  const signIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const acc = await bb.signIn(email, token);
      qc.setQueryData(["bb", "account"], acc);
      qc.invalidateQueries({ queryKey: ["bb"] });
      setToken("");
      toast.success(`Signed in as ${acc.user.display_name}`);
    } catch (err) {
      toast.error("Sign-in failed", errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    await bb.signOut();
    qc.setQueryData(["bb", "account"], null);
    qc.removeQueries({ queryKey: ["bb"], exact: false });
    toast.info("Signed out of Bitbucket");
  };

  return (
    <>
      <h3>Bitbucket Cloud</h3>
      {isLoading ? (
        <Spinner />
      ) : account ? (
        <div className="account-card">
          <UserAvatar user={account.user} size={36} />
          <div className="grow">
            <div style={{ fontWeight: 600 }}>{account.user.display_name}</div>
            <div className="dim">{account.email}</div>
          </div>
          <button className="btn" onClick={signOut}>
            <LogOut size={13} /> Sign out
          </button>
        </div>
      ) : (
        <form onSubmit={signIn}>
          {error && (
            <div className="callout" style={{ background: "var(--red-soft)" }}>
              {errorMessage(error)}
            </div>
          )}
          <div className="callout">
            Create a scoped API token at{" "}
            <ExternalLink href="https://id.atlassian.com/manage-profile/security/api-tokens">
              id.atlassian.com → Security → API tokens
            </ExternalLink>{" "}
            (choose <b>Create API token with scopes</b>, app <b>Bitbucket</b>) with these scopes:
            <div style={{ marginTop: 6, display: "flex", flexWrap: "wrap", gap: 4 }}>
              {SCOPES.map((s) => (
                <code key={s} className="badge" style={{ fontWeight: 500 }}>
                  {s}
                </code>
              ))}
            </div>
            <div style={{ marginTop: 6 }} className="dim">
              The token is stored in your macOS Keychain and never leaves this machine except to call
              api.bitbucket.org.
            </div>
          </div>
          <div className="field">
            <label>Atlassian account email</label>
            <input className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" />
          </div>
          <div className="field">
            <label>API token</label>
            <input className="input mono" type="password" required value={token} onChange={(e) => setToken(e.target.value)} placeholder="ATATT3x…" />
          </div>
          <button className="btn btn-primary" type="submit" disabled={busy || !email || !token}>
            {busy && <Spinner size={11} />} Connect
          </button>
        </form>
      )}
      <div style={{ height: 18 }} />
      <label className="check">
        <input
          type="checkbox"
          checked={settings.useTokenForHttps}
          onChange={(e) => update({ useTokenForHttps: e.target.checked })}
        />
        Use the API token for HTTPS fetch / pull / push to bitbucket.org
      </label>
      <div className="field hint" style={{ marginLeft: 22, marginTop: 4 }}>
        SSH remotes always use your SSH keys. Turn this off to use your own git credential helper instead.
      </div>
      <label className="check">
        <input
          type="checkbox"
          checked={settings.notifyPipelines}
          onChange={(e) => update({ notifyPipelines: e.target.checked })}
        />
        Desktop notification when a pipeline finishes
      </label>
    </>
  );
}

function GitSettings() {
  const settings = useApp((s) => s.settings);
  const update = useApp((s) => s.updateSettings);
  return (
    <>
      <h3>Git</h3>
      <div className="field">
        <label>Pull behaviour</label>
        <select className="select" value={settings.pullMode} onChange={(e) => update({ pullMode: e.target.value as typeof settings.pullMode })}>
          <option value="ff-only">Fast-forward only (safest)</option>
          <option value="rebase">Rebase local commits</option>
          <option value="merge">Merge</option>
        </select>
      </div>
      <div className="field">
        <label>Default clone protocol</label>
        <select className="select" value={settings.cloneProtocol} onChange={(e) => update({ cloneProtocol: e.target.value as "ssh" | "https" })}>
          <option value="ssh">SSH (uses your SSH keys)</option>
          <option value="https">HTTPS (uses the API token)</option>
        </select>
      </div>
      <div className="field">
        <label>Default clone folder</label>
        <div className="row">
          <input className="input" readOnly value={settings.defaultCloneDir} placeholder="Not set" />
          <button
            className="btn"
            onClick={async () => {
              const dir = await open({ directory: true });
              if (typeof dir === "string") update({ defaultCloneDir: dir });
            }}
          >
            Choose…
          </button>
        </div>
      </div>
      <div className="field">
        <label>Commits loaded in the graph</label>
        <select className="select" value={settings.logLimit} onChange={(e) => update({ logLimit: Number(e.target.value) })}>
          {[500, 1000, 2000, 5000, 10000, 20000].map((n) => (
            <option key={n} value={n}>
              {n.toLocaleString()}
            </option>
          ))}
        </select>
      </div>
    </>
  );
}

function AppearanceSettings() {
  const settings = useApp((s) => s.settings);
  const update = useApp((s) => s.updateSettings);
  return (
    <>
      <h3>Appearance</h3>
      <div className="field">
        <label>Theme</label>
        <div className="segmented" style={{ alignSelf: "flex-start" }}>
          <button className={settings.theme === "dark" ? "on" : ""} onClick={() => update({ theme: "dark" })}>
            Dark
          </button>
          <button className={settings.theme === "light" ? "on" : ""} onClick={() => update({ theme: "light" })}>
            Light
          </button>
        </div>
      </div>
      <div className="field">
        <label>Diff layout</label>
        <div className="segmented" style={{ alignSelf: "flex-start" }}>
          <button className={settings.diffMode === "unified" ? "on" : ""} onClick={() => update({ diffMode: "unified" })}>
            Unified
          </button>
          <button className={settings.diffMode === "split" ? "on" : ""} onClick={() => update({ diffMode: "split" })}>
            Split
          </button>
        </div>
      </div>
      <div className="field">
        <label>Context lines in diffs</label>
        <input
          className="input"
          type="number"
          min={0}
          max={50}
          value={settings.contextLines}
          onChange={(e) => update({ contextLines: Math.max(0, Math.min(50, Number(e.target.value) || 0)) })}
          style={{ width: 80 }}
        />
      </div>
    </>
  );
}
