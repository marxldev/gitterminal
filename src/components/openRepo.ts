import { open } from "@tauri-apps/plugin-dialog";
import { errorMessage, git } from "../lib/ipc";
import { useApp } from "../store";
import { toast } from "./ui";

export async function openRepositoryDialog() {
  const path = await open({ directory: true, multiple: false, title: "Open a git repository" });
  if (!path || Array.isArray(path)) return;
  await openRepositoryPath(path);
}

export async function openRepositoryPath(path: string) {
  try {
    const info = await git.open(path);
    useApp.getState().openRepo({ root: info.root, name: info.name });
  } catch (e) {
    toast.error("Could not open repository", errorMessage(e));
  }
}
