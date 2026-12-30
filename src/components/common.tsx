import DOMPurify from "dompurify";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useState } from "react";
import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CirclePause,
  CircleSlash,
  CircleX,
  Clock,
  LoaderCircle,
} from "lucide-react";
import { hue, initials } from "../lib/format";
import type { RunStatus } from "../lib/bitbucket";
import type { BbUser } from "../lib/types";

export function Avatar({
  name,
  url,
  size = 18,
  className = "",
}: {
  name: string;
  url?: string;
  size?: number;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  if (url && !failed) {
    return (
      <img
        className={`avatar ${className}`}
        src={url}
        width={size}
        height={size}
        alt={name}
        title={name}
        onError={() => setFailed(true)}
        draggable={false}
      />
    );
  }
  return (
    <span
      className={`avatar ${className}`}
      title={name}
      style={{
        width: size,
        height: size,
        background: `hsl(${hue(name)} 45% 42%)`,
        fontSize: Math.max(8, size * 0.42),
      }}
    >
      {initials(name)}
    </span>
  );
}

export function UserAvatar({ user, size = 18, className }: { user?: BbUser; size?: number; className?: string }) {
  return (
    <Avatar
      name={user?.display_name ?? "Unknown"}
      url={user?.links?.avatar?.href}
      size={size}
      className={className}
    />
  );
}

const RUN_ICONS: Record<RunStatus, typeof CircleCheck> = {
  success: CircleCheck,
  failed: CircleX,
  error: CircleAlert,
  running: LoaderCircle,
  pending: Clock,
  paused: CirclePause,
  stopped: CircleSlash,
};

export const RUN_LABEL: Record<RunStatus, string> = {
  success: "Successful",
  failed: "Failed",
  error: "Error",
  running: "Running",
  pending: "Pending",
  paused: "Paused",
  stopped: "Stopped",
};

export function RunIcon({ status, size = 14, title }: { status: RunStatus | null; size?: number; title?: string }) {
  if (!status) {
    return (
      <span className="run-icon stopped" title={title}>
        <CircleDashed size={size} />
      </span>
    );
  }
  const Icon = RUN_ICONS[status];
  return (
    <span className={`run-icon ${status}`} title={title ?? RUN_LABEL[status]}>
      <Icon size={size} />
    </span>
  );
}

/** Bitbucket returns rendered HTML for markdown fields; sanitize before injecting. */
export function Html({ html, className = "" }: { html: string; className?: string }) {
  const clean = DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
  return (
    <div
      className={`markdown ${className}`}
      dangerouslySetInnerHTML={{ __html: clean }}
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest("a");
        if (a?.href && /^https?:/.test(a.href)) {
          e.preventDefault();
          openUrl(a.href);
        }
      }}
    />
  );
}

export function ExternalLink({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) {
  return (
    <a
      href={href}
      className={className}
      onClick={(e) => {
        e.preventDefault();
        openUrl(href);
      }}
    >
      {children}
    </a>
  );
}

export function FileStatus({ status }: { status: string }) {
  const s = status.length > 1 ? "U" : status === "?" ? "Q" : status;
  const label = status === "?" ? "U" : status.length > 1 ? "!" : status;
  const titles: Record<string, string> = {
    M: "Modified",
    A: "Added",
    D: "Deleted",
    R: "Renamed",
    C: "Copied",
    T: "Type changed",
    Q: "Untracked",
    U: "Conflict",
  };
  return (
    <span className={`file-status fs-${s}`} title={titles[s]}>
      {label}
    </span>
  );
}
