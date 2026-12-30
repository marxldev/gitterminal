import { useMemo, useState } from "react";
import { create } from "zustand";
import { Tag as TagIcon } from "lucide-react";
import { git, errorMessage } from "../lib/ipc";
import { shortSha } from "../lib/format";
import { detectTagPrefix, suggestVersions } from "../lib/flow";
import { useApp } from "../store";
import { useFlowConfig, useInvalidateRepo, useRefs } from "../hooks/queries";
import { useNetworkActions } from "../hooks/actions";
import { Modal, Spinner, toast } from "./ui";

interface TagTarget {
  sha: string;
  /** Shown under the title, e.g. the commit subject. */
  label: string;
}

export const useTagDialog = create<{ target: TagTarget | null; open: (t: TagTarget) => void; close: () => void }>(
  (set) => ({
    target: null,
    open: (target) => set({ target }),
    close: () => set({ target: null }),
  }),
);

/** Characters git never allows in a ref name (the backend still validates with git). */
const INVALID_TAG = /(^[-.]|[\s~^:?*[\\]|\.\.|@\{|\.lock$|\/$|\.$)/;

/** Mounted only while open, so every opening starts with empty fields. */
export function TagDialogHost() {
  const target = useTagDialog((s) => s.target);
  return target ? <TagDialog key={target.sha} target={target} /> : null;
}

function TagDialog({ target }: { target: TagTarget }) {
  const close = useTagDialog((s) => s.close);
  const repo = useApp((s) => s.active);
  const { data: refs } = useRefs(repo);
  const { data: flow } = useFlowConfig(repo);
  const net = useNetworkActions();
  const invalidate = useInvalidateRepo();

  const tags = useMemo(() => refs?.tags ?? [], [refs]);
  const prefix = detectTagPrefix(tags, flow?.versionTag);
  const versions = suggestVersions(tags, prefix);
  const hasRemote = (refs?.remotes.length ?? 0) > 0;
  const remote = net.primaryRemote();

  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [push, setPush] = useState(true);
  const [busy, setBusy] = useState(false);

  if (!repo) return null;

  const trimmed = name.trim();
  const exists = tags.some((t) => t.name === trimmed);
  const invalid = trimmed !== "" && INVALID_TAG.test(trimmed);
  const error = exists ? `Tag ${trimmed} already exists` : invalid ? "Not a valid tag name" : null;

  const submit = async () => {
    if (!trimmed || error) return;
    setBusy(true);
    try {
      await git.createTag(repo, trimmed, target.sha, message.trim() || null);
      invalidate(repo);
      if (push && hasRemote) {
        const ok = await net.pushTag(trimmed, remote);
        if (!ok) toast.info(`Tag ${trimmed} was created locally`, "Push it later from the tag's context menu.");
      } else {
        toast.success(`Created tag ${trimmed}`);
      }
      close();
    } catch (e) {
      toast.error("Could not create tag", errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal onClose={() => !busy && close()} width={460}>
      <div className="modal-title row" style={{ gap: 6 }}>
        <TagIcon size={14} /> Create tag
      </div>
      <div className="modal-message" style={{ marginBottom: 12 }}>
        On <span className="mono">{shortSha(target.sha)}</span> {target.label}
      </div>
      <div className="field">
        <label>Name</label>
        <input
          className="input"
          autoFocus
          value={name}
          placeholder={`${prefix}${versions.minor}`}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && (e.metaKey || !message) && submit()}
        />
        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
          <span className="hint">
            {versions.latest ? `Latest: ${prefix}${versions.latest.major}.${versions.latest.minor}.${versions.latest.patch} · ` : ""}
            Next:
          </span>
          {(["patch", "minor", "major"] as const).map((part) => (
            <button key={part} className="btn btn-sm" onClick={() => setName(`${prefix}${versions[part]}`)}>
              {prefix}
              {versions[part]} <span className="faint">{part}</span>
            </button>
          ))}
        </div>
        {error && <div className="hint" style={{ color: "var(--red)" }}>{error}</div>}
      </div>
      <div className="field">
        <label>Message</label>
        <textarea
          className="textarea"
          rows={3}
          value={message}
          placeholder="Optional. With a message the tag is annotated, which is recommended for releases."
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && e.metaKey && submit()}
        />
      </div>
      {hasRemote && (
        <label className="check">
          <input type="checkbox" checked={push} onChange={(e) => setPush(e.target.checked)} />
          Push to {remote}
        </label>
      )}
      <div className="modal-actions">
        <button className="btn" disabled={busy} onClick={close}>
          Cancel
        </button>
        <button className="btn btn-primary" disabled={busy || !trimmed || !!error} onClick={submit}>
          {busy && <Spinner size={11} />} {push && hasRemote ? "Create and push" : "Create tag"}
        </button>
      </div>
    </Modal>
  );
}
