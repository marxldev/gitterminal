import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { open } from "@tauri-apps/plugin-dialog";
import { LogOut } from "lucide-react";
import { AppError, bb, errorMessage } from "../lib/ipc";
import type { BbAccount } from "../lib/types";
import { useApp } from "../store";
import { useBbAccount, useBbOAuthAvailable } from "../hooks/queries";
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
  const { data: oauthAvailable, isLoading: oauthLoading } = useBbOAuthAvailable();
  const [useToken, setUseToken] = useState(false);
  const qc = useQueryClient();
  const settings = useApp((s) => s.settings);
  const update = useApp((s) => s.updateSettings);

  const onSignedIn = (acc: BbAccount) => {
    qc.setQueryData(["bb", "account"], acc);
    qc.invalidateQueries({ queryKey: ["bb"] });
    toast.success(`Signed in as ${acc.user.display_name}`);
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
      {isLoading || oauthLoading ? (
        <Spinner />
      ) : account ? (
        <div className="account-card">
          <UserAvatar user={account.user} size={36} />
          <div className="grow">
            <div style={{ fontWeight: 600 }}>{account.user.display_name}</div>
            <div className="dim">
              {account.method === "oauth" ? "Connected with Bitbucket (OAuth)" : `${account.email} · API token`}
            </div>
          </div>
          <button className="btn" onClick={signOut}>
            <LogOut size={13} /> Sign out
          </button>
        </div>
      ) : (
        <>
          {error && (
            <div className="callout" style={{ background: "var(--red-soft)" }}>
              {errorMessage(error)}
            </div>
          )}
          {oauthAvailable && !useToken ? (
            <OAuthConnect onSignedIn={onSignedIn} onUseToken={() => setUseToken(true)} />
          ) : (
            <TokenForm onSignedIn={onSignedIn} onUseOAuth={oauthAvailable ? () => setUseToken(false) : undefined} />
          )}
        </>
      )}
      <div style={{ height: 18 }} />
      <label className="check">
        <input
          type="checkbox"
          checked={settings.useTokenForHttps}
          onChange={(e) => update({ useTokenForHttps: e.target.checked })}
        />
        Use my Bitbucket sign-in for HTTPS fetch / pull / push to bitbucket.org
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

/** "Connect to Bitbucket": OAuth in the system browser, back through a loopback callback. */
function OAuthConnect({ onSignedIn, onUseToken }: { onSignedIn: (acc: BbAccount) => void; onUseToken: () => void }) {
  const [waiting, setWaiting] = useState(false);
  const attempt = useRef(0);

  const connect = async () => {
    const id = ++attempt.current;
    setWaiting(true);
    try {
      // Still delivered if Settings was closed meanwhile: the account lives in the query cache.
      onSignedIn(await bb.oauthSignIn());
    } catch (err) {
      // Cancel, or a newer attempt, ended this one: nothing to report.
      if (!(err instanceof AppError && err.kind === "cancelled")) toast.error("Sign-in failed", errorMessage(err));
    } finally {
      if (id === attempt.current) setWaiting(false);
    }
  };

  const cancel = () => {
    attempt.current++;
    setWaiting(false);
    void bb.oauthCancel();
  };

  return (
    <>
      <div className="callout">
        Sign in on bitbucket.org in your browser and approve Gitterminal. The app never sees your password; it gets a
        token that renews itself and is stored in your system keychain.
      </div>
      {waiting ? (
        <div className="row" style={{ gap: 10 }}>
          <Spinner size={11} />
          <span className="grow">Waiting for you to approve Gitterminal in your browser…</span>
          <button className="btn" onClick={cancel}>
            Cancel
          </button>
        </div>
      ) : (
        <button className="btn btn-primary" onClick={connect}>
          Connect to Bitbucket
        </button>
      )}
      <div style={{ marginTop: 12 }}>
        <button className="link-btn" onClick={onUseToken}>
          Use an API token instead
        </button>
      </div>
    </>
  );
}

/** Fallback sign-in: Atlassian account email + scoped API token. */
function TokenForm({ onSignedIn, onUseOAuth }: { onSignedIn: (acc: BbAccount) => void; onUseOAuth?: () => void }) {
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);

  const signIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const acc = await bb.signIn(email, token);
      setToken("");
      onSignedIn(acc);
    } catch (err) {
      toast.error("Sign-in failed", errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={signIn}>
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
          The token is stored in your system keychain and never leaves this machine except to call Bitbucket.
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
      <div className="row" style={{ gap: 14 }}>
        <button className="btn btn-primary" type="submit" disabled={busy || !email || !token}>
          {busy && <Spinner size={11} />} Sign in with token
        </button>
        {onUseOAuth && (
          <button type="button" className="link-btn" onClick={onUseOAuth}>
            Connect to Bitbucket instead
          </button>
        )}
      </div>
    </form>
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
          <option value="https">HTTPS (uses your Bitbucket sign-in)</option>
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
