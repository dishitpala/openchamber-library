// What the main page hands to a kind-specific view (Doc editor, Design canvas).
import type { BuiltPreview } from './preview';

export type Thread = {
  id: string; body: string; state: 'open' | 'resolved'; path: string | null; versionId: string; createdAt: string; replyCount: number; anchor?: unknown;
  author: { displayName: string; principalKind: string };
};
export type Reply = { id: string; body: string; createdAt: string; author: { displayName: string } };

export type ViewCtx = {
  artifactId: string;
  name: string;
  dark: boolean;
  hasWork(): boolean;
  /** True while the agent is working on this artifact. */
  agentBusy(): boolean;
  entryPath(): string;
  /** Read from the working copy when there is one, else from the current version. */
  read(path: string): Promise<Uint8Array>;
  /** Write to the working copy, making one first if needed. */
  write(path: string, data: string | Uint8Array): Promise<void>;
  /** Build the preview of the working copy (or current version), with a script injected into each page. */
  preview(inject: (file: string) => string): Promise<BuiltPreview>;
  sendToAgent(text: string, label: string): Promise<void>;
  comments: {
    list(): Promise<Thread[]>;
    post(body: string, anchor: Record<string, unknown>, path?: string): Promise<void>;
    setState(id: string, state: 'open' | 'resolved'): Promise<void>;
    reply(id: string, body: string): Promise<void>;
    replies(id: string): Promise<Reply[]>;
  };
  /** The design canvas registers its frame so element comments (P) work on it. */
  setFrame(frame: HTMLIFrameElement | null): void;
  openUrl(url: string): void;
};

export type MountedView = {
  destroy(): void;
  /** Save pending edits now. */
  flush(): Promise<void>;
  /** Drop pending edits without saving (before a discard). */
  cancel(): void;
  /** The agent started or stopped editing this artifact. */
  setAgentBusy?(busy: boolean): void;
};
