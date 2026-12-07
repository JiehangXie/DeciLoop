/**
 * What the browser half may call, written as shapes rather than imports: a
 * plugin must not load Harness Client packages as modules, and the types of
 * the services it reaches are small enough to state here.
 * @module deciloop/client/kit
 */

import type { ReactNode } from 'react'
import type { DeciloopView } from '../shared/contract.ts'
import type { Translate } from './locales.ts'

/** The kit the renderer delivers to every session-scope slot component. */
export interface SessionKit {
  readonly sessionId: string;
  /** Reads the smallest slice of the Session's state; the component re-renders when that slice changes. */
  readonly useSession: <S>(selector: (snapshot: { readonly running: boolean }) => S) => S;
  /** Reads one Host-computed projection value; `undefined` until the Host publishes the key. */
  readonly useProjection: <V, S = V | undefined>(key: string, selector?: (value: V | undefined) => S) => S;
}

/** Props of a session-scope component registered with this plugin's locale. */
export interface SlotProps extends SessionKit {
  readonly t: Translate;
}

/** The DeciLoop view of the current session; undefined until the Host unit publishes it. */
export function useDeciloop(props: SessionKit): DeciloopView | undefined {
  return props.useProjection<DeciloopView, DeciloopView | undefined>('deciloop')
}

/** Whether the agent of the current session is running. */
export function useRunning(props: SessionKit): boolean {
  return props.useSession(snapshot => snapshot.running)
}

/** One slot registration, as this plugin files it. */
export interface SlotRegistration {
  readonly name: string;
  /** Cell of a list slot. */
  readonly id?: string;
  /** Cell of a keyed slot, such as a bundle configuration keyed by package name. */
  readonly key?: string;
  readonly order?: number;
  readonly locale?: string;
  readonly label?: () => string;
  readonly inject?: (...args: never[]) => object;
}

/** One settings namespace's accepted values and writes, as `ui-settings` shares it. */
export interface ConfigFormLike<T> {
  getSnapshot(): {
    status: 'loading' | 'ready' | 'unavailable';
    value: T | undefined;
    base: unknown;
    user: unknown;
    revision: number | undefined;
    writable: boolean;
  };
  subscribe(listener: () => void): () => void;
  mutate(ops: readonly ConfigFormOp[], expectedRevision?: number): Promise<boolean>;
}

/** One field edit a settings form sends. */
export interface ConfigFormOp {
  readonly op: 'set' | 'unset';
  readonly path: readonly string[];
  readonly value?: unknown;
}

/** The part of the credentials remote the key control needs. */
export interface CredentialsRemote {
  describe(names: readonly string[]): Promise<{ ok: true; value: Record<string, { configured: boolean; writable: boolean } | undefined> } | { ok: false }>;
  set(ref: string, value: string): Promise<{ ok: true } | { ok: false }>;
}

/** The client root context, as this plugin uses it. */
export interface ClientContext {
  effect(execute: () => unknown, label?: string): unknown;
  readonly locale: {
    register(namespace: string, dictionaries: Record<string, Record<string, string>>): () => void;
    bind(namespace: string): Translate;
  };
  readonly slots: {
    inject(owner: string, setup: () => unknown): unknown;
    register(options: SlotRegistration, component: (props: never) => ReactNode): () => void;
  };
  /** The settings domain's shared forms; provided while the web app composes the settings surface. */
  readonly configForms: {
    get<T>(entryId: string): ConfigFormLike<T>;
    whileServed(namespaces: readonly string[], register: (served: ReadonlySet<string>) => () => void): () => void;
  };
  /** The remote gateway; carries the credentials namespace the key control writes through. */
  readonly remote?: {
    $on(event: 'credentials/reference-updated', listener: (ref: string) => void): () => void;
    readonly credentials: CredentialsRemote;
  };
}

/** Id of this plugin's Conversation View tab. */
export const VIEW_ID = 'deciloop'
