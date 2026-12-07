/**
 * DeciLoop, browser half: the decision feed in a Conversation View, a
 * summary in the Session panel, and the bundle's configuration card on the
 * Plugins page. The first two read the `deciloop` projection the Host
 * publishes; the card stages the live model settings over the shared settings
 * form and writes the key through the credentials domain.
 * @module deciloop/client
 */

import { VIEW_ID, type ClientContext } from './kit.ts'
import { NS, en, zh } from './locales.ts'
import { DeciLoopSection } from './section.tsx'
import { DeciloopToolRow } from './tool-view.tsx'
import { DeciLoopView } from './view.tsx'
import { openConfigController, SETTINGS_NS } from './settings-controller.ts'
import { DeciLoopConfigCard } from './settings.tsx'
import { TOOL_ROUTER_NAME } from '../shared/contract.ts'

/** Required services: the slot registry, the dictionaries, the settings forms, and the credentials remote. */
export const inject = ['slots', 'locale', 'configForms', 'remote', 'remote.credentials']

/** The View tab, after Statistics (40). */
const VIEW_ORDER = 50

/** The panel section, after subagents (200) and before background jobs (300). */
const SECTION_ORDER = 250

/**
 * Register the dictionaries and the three surfaces. Every registration rides
 * the caller's fiber effect, so unloading the plugin removes them with it.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'deciloop: dictionaries')
  // Registration-time text reads through the bound translate as a thunk, so it follows the active locale.
  const t = ctx.locale.bind(NS)
  ctx.slots.inject('conversation.view', () => ctx.slots.register({
    name: 'conversation.view',
    id: VIEW_ID,
    order: VIEW_ORDER,
    locale: NS,
    label: () => t('view.title'),
    inject: () => ({}),
  }, DeciLoopView))
  ctx.slots.inject('conversation.session.panel.section', () => ctx.slots.register({
    name: 'conversation.session.panel.section',
    id: 'deciloop',
    order: SECTION_ORDER,
    locale: NS,
    label: () => t('section.title'),
    inject: () => ({}),
  }, DeciLoopSection))
  // The router is one wire tool; name the tool it dispatches beside it in the transcript.
  ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
    name: 'tool.call.toolview',
    key: TOOL_ROUTER_NAME,
    locale: NS,
  }, DeciloopToolRow))
  // The bundle's configuration page: the decision model's endpoint, model, and key.
  const controller = openConfigController(ctx)
  ctx.effect(() => () => { controller.dispose() }, 'deciloop: settings form')
  // A key written on another surface reaches the card without any settings section changing.
  ctx.effect(() => ctx.remote?.$on('credentials/reference-updated', ref => { controller.refreshCredential(ref) }), 'deciloop: credential updates')
  ctx.effect(() => ctx.configForms.whileServed([SETTINGS_NS], () => ctx.slots.register({
    name: 'plugins.bundle.config',
    key: 'deciloop',
    locale: NS,
    inject: () => controller.inject(),
  }, DeciLoopConfigCard)), 'deciloop: settings page')
}
