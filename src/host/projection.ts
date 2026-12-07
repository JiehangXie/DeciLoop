/**
 * The `deciloop` session projection: folds the decision records of a session
 * log into one view and publishes that view to the browser.
 *
 * The fold reads only what the log holds, so a reopened session shows every
 * decision it made before, and the browser needs no extra channel to follow
 * new ones. The view leaves session-list summaries out: a list row has no
 * room for two hundred records.
 * @module deciloop/host/projection
 */

import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'
import type { DeciloopView } from '../shared/contract.ts'
import { PROJECTION_KEY } from '../shared/contract.ts'
import { EMPTY_VIEW, foldView, viewSchema } from './record.ts'

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** The decisions of one session. */
    deciloop: SessionProjectionSummaryExcluded<DeciloopView>;
  }
}

export const deciloopProjection = {
  key: PROJECTION_KEY,
  stateSchema: viewSchema,
  stateVersion: 1,
  init: () => EMPTY_VIEW,
  apply: foldView,
  // The state is already the value the browser renders.
  wire: { viewSchema, view: (state: DeciloopView): DeciloopView => state, summary: false },
} satisfies ProjectionDefinition<'deciloop', DeciloopView>
