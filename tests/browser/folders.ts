import type { ListFolders } from "../../src/folder-field";

const disk: Record<string, string[]> = {
  "/": ["Users", "work"],
  "/work/": ["canopy", "canopy-docs", "My Notes", "other", "site"],
  "/work/canopy/": [".git", "src", "tests"],
  "~/": [".config", "Desktop", "Documents", "work"],
  "C:\\": ["$Recycle.Bin", "Users", "work"],
  "C:\\work\\": ["canopy", "canopy-docs", "My Notes", "site"],
  "C:/work/": ["canopy", "canopy-docs", "My Notes", "site"],
  "~\\": ["AppData", "Desktop", "Documents"],
};

/** Folders that both fixtures have, for the fields that complete a path. */
export function createFolders() {
  const asked: string[] = [];
  let hold: Promise<void> | undefined;
  let release = () => {};
  const listFolders: ListFolders = async (path) => {
    asked.push(path);
    await hold;
    if (!disk[path]) throw "Cannot access folder";
    return disk[path].map((name) => ({
      name,
      hidden: /^[.$]|^AppData$/.test(name),
    }));
  };
  const controls = {
    asked: () => asked.splice(0),
    /** The next answers wait, as for a slow disk. */
    hold() {
      hold = new Promise((done) => (release = done));
    },
    release() {
      hold = undefined;
      release();
    },
  };
  Object.assign(window, { canopyFolders: controls });
  return listFolders;
}
