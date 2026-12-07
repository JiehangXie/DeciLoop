/**
 * Registers the test resolver before any test module loads.
 */
import { register } from 'node:module'

register('./resolve-hooks.mjs', import.meta.url)
