import type { createDesk } from "./browser/desk.ts";
import type { createFixture } from "./browser/fake.ts";
import type { latePage } from "./browser/late.ts";
import type { Agents } from "./browser/overnight.ts";
import type { Page } from "playwright-core";

declare global {
  interface Window {
    canopyDesk: ReturnType<typeof createDesk>["controls"];
    canopyFixture: ReturnType<typeof createFixture>["controls"];
    canopyPage: ReturnType<typeof latePage>;
    agents: Agents;
    refusedByPolicy(message: string): void;

    copied?:
      string | Record<string, string> | { width: number; corner: number[] };
    signs: number;
    pwned?: boolean;
    mostTabs: number;
    back(): void;
    taken: boolean[];
    releasedShortcut: boolean;
    finishPaste(text?: string): void;
    releasePaste(): void;
    letGo(): void;
    stopNow(): void;
    allowCopy(): void;
    endWaits(ms: number): void;
    placed: Promise<[boolean, number, number]>;
    __TAURI_INTERNALS__: {
      invoke(command: string, args?: unknown): Promise<any>;
    };
    usability: {
      slowest: number;
      slowestAt: string;
      stop?: () => {
        left?: { name: string; marked: boolean };
        name?: string;
        hidden?: unknown;
        end?: boolean;
      };
    };
    focusedOnReturn: unknown[];
    echoTime: Promise<number | null>;
    endMessage: () => void;
    canopyComputer: string;
    canopyFolders: Record<string, () => void>;
    bench92: {
      timing: import("./timing.ts").TimingSample[];
      focused(): number;
      ready(id: number): boolean;
      counters(): number[] | null;
      phase(name: "frameMs" | "noisyFrameMs" | "boardFrameMs" | null): void;
      stop(): {
        frameMs: number[];
        noisyFrameMs: number[];
        boardFrameMs: number[];
        timing?: import("./timing.ts").TimingSample[];
      };
      arm(input: { id: number; count?: number }): void;
      sample?: Promise<number | null>;
    };
    canopyTiming: NonNullable<
      ReturnType<typeof import("./timing.ts").installTiming>
    >;
    demo: {
      bell(id: number): void;
      done(id: number): void;
      tasks(states: string[][]): void;
      print(id: number, text: string): void;
    };
    hero: { seconds: number; draw(time: number): void; drawStill(): void };
    createHero(input: unknown): Promise<Window["hero"]>;
  }
}

type Grid = {
  lines: string[];
  cursor?: string;
  column?: number | null;
  focus?: string;
};
export interface Desktop {
  page: Page;
  grid(): Promise<Grid>;
  prompt(): Promise<Grid>;
  send(command: string): Promise<void>;
  until<T>(
    label: string,
    check: () => T | Promise<T>,
  ): Promise<Exclude<NonNullable<Awaited<T>>, false | "">>;
  capture(name: string): Promise<unknown>;
  dir: string;
}
export interface Installed {
  exe: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  port: number;
  output: string;
  input?: boolean;
}
export interface InstallReport {
  at: string;
  host: string;
  release: string;
  arch: string;
  node: string;
  version: string;
  scenario: string;
  source: unknown;
  setupSha256: string;
  harness: Record<string, string>;
  payload?: Record<string, string>;
  terminal?: { runtimePid: number; shellPid: number };
  shutdownVerified?: boolean;
  uninstalled?: boolean;
  profileRemoved?: boolean;
}
