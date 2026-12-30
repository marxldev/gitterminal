import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { DiffTarget } from "./lib/types";

export type View = "graph" | "prs" | "pipelines";

export interface RepoTab {
  root: string;
  name: string;
}

/** Values to pre-fill the "New pull request" dialog with. */
export interface PrPrefill {
  source: string;
  destination: string;
  title?: string;
  description?: string;
  closeSourceBranch?: boolean;
}

export interface Settings {
  theme: "dark" | "light";
  /** Authenticate HTTPS git operations on bitbucket.org with the stored sign-in (OAuth or API token). */
  useTokenForHttps: boolean;
  pullMode: "ff-only" | "merge" | "rebase";
  diffMode: "unified" | "split";
  contextLines: number;
  logLimit: number;
  notifyPipelines: boolean;
  defaultCloneDir: string;
  cloneProtocol: "ssh" | "https";
}

const defaultSettings: Settings = {
  theme: "dark",
  useTokenForHttps: true,
  pullMode: "ff-only",
  diffMode: "unified",
  contextLines: 3,
  logLimit: 2000,
  notifyPipelines: true,
  defaultCloneDir: "",
  cloneProtocol: "ssh",
};

interface State {
  tabs: RepoTab[];
  active: string | null;
  recent: RepoTab[];
  view: View;
  /** Selected commit hash or WIP_HASH for the working directory. */
  selected: string | null;
  diff: DiffTarget | null;
  selectedPr: number | null;
  selectedPipeline: string | null;
  sidebarWidth: number;
  panelWidth: number;
  graphColWidth: number;
  palette: boolean;
  settingsOpen: boolean;
  cloneOpen: boolean;
  createPrOpen: boolean;
  createPrPrefill: PrPrefill | null;
  settings: Settings;

  openRepo: (tab: RepoTab) => void;
  closeRepo: (root: string) => void;
  setActive: (root: string) => void;
  setView: (v: View) => void;
  select: (hash: string | null) => void;
  showDiff: (d: DiffTarget | null) => void;
  selectPr: (id: number | null) => void;
  selectPipeline: (uuid: string | null) => void;
  setPalette: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  setCloneOpen: (open: boolean) => void;
  setCreatePrOpen: (open: boolean, prefill?: PrPrefill) => void;
  setSidebarWidth: (w: number) => void;
  setPanelWidth: (w: number) => void;
  setGraphColWidth: (w: number) => void;
  updateSettings: (s: Partial<Settings>) => void;
}

const clearSelection = { selected: null, diff: null, selectedPr: null, selectedPipeline: null };

export const useApp = create<State>()(
  persist(
    (set) => ({
      tabs: [],
      active: null,
      recent: [],
      view: "graph",
      selected: null,
      diff: null,
      selectedPr: null,
      selectedPipeline: null,
      sidebarWidth: 240,
      panelWidth: 360,
      graphColWidth: 160,
      palette: false,
      settingsOpen: false,
      cloneOpen: false,
      createPrOpen: false,
      createPrPrefill: null,
      settings: defaultSettings,

      openRepo: (tab) =>
        set((s) => ({
          tabs: s.tabs.some((t) => t.root === tab.root) ? s.tabs : [...s.tabs, tab],
          active: tab.root,
          recent: [tab, ...s.recent.filter((r) => r.root !== tab.root)].slice(0, 15),
          view: "graph",
          ...clearSelection,
        })),
      closeRepo: (root) =>
        set((s) => {
          const idx = s.tabs.findIndex((t) => t.root === root);
          const tabs = s.tabs.filter((t) => t.root !== root);
          const active =
            s.active === root ? (tabs[Math.min(idx, tabs.length - 1)]?.root ?? null) : s.active;
          return { tabs, active, ...(s.active === root ? clearSelection : {}) };
        }),
      setActive: (root) => set((s) => (s.active === root ? {} : { active: root, ...clearSelection })),
      setView: (view) => set({ view, diff: null }),
      select: (selected) => set({ selected, diff: null }),
      showDiff: (diff) => set({ diff }),
      selectPr: (selectedPr) => set({ selectedPr }),
      selectPipeline: (selectedPipeline) => set({ selectedPipeline }),
      setPalette: (palette) => set({ palette }),
      setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
      setCloneOpen: (cloneOpen) => set({ cloneOpen }),
      setCreatePrOpen: (createPrOpen, prefill) => set({ createPrOpen, createPrPrefill: createPrOpen ? (prefill ?? null) : null }),
      setSidebarWidth: (w) => set({ sidebarWidth: Math.max(180, Math.min(480, w)) }),
      setPanelWidth: (w) => set({ panelWidth: Math.max(280, Math.min(640, w)) }),
      setGraphColWidth: (w) => set({ graphColWidth: Math.max(40, Math.min(400, w)) }),
      updateSettings: (p) => set((s) => ({ settings: { ...s.settings, ...p } })),
    }),
    {
      name: "gitterminal-ui",
      version: 2,
      migrate: (persisted, version) => {
        const p = persisted as Partial<State>;
        if (version < 2) p.graphColWidth = 160;
        return p as State;
      },
      partialize: (s) => ({
        tabs: s.tabs,
        active: s.active,
        recent: s.recent,
        view: s.view,
        sidebarWidth: s.sidebarWidth,
        panelWidth: s.panelWidth,
        graphColWidth: s.graphColWidth,
        settings: s.settings,
      }),
      merge: (persisted, current) => {
        const p = persisted as Partial<State>;
        return { ...current, ...p, settings: { ...defaultSettings, ...(p.settings ?? {}) } };
      },
    },
  ),
);
