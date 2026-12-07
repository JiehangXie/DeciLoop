/**
 * The levels of the scale questions, shared by the Host, which asks them, and
 * the browser, which names them in the reader's language.
 * @module deciloop/shared/levels
 */

/** What the requested work may do, from least to most consequential. */
export const RISK_LEVELS = ['read-only inspection', 'edits inside the workspace', 'runs commands or installs', 'acts on outside systems', 'deletes or rewrites data'] as const;

export const PROGRESS_LEVELS = ['just starting', 'exploring', 'working through the changes', 'verifying', 'finished'] as const;
