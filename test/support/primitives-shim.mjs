/**
 * The primitives package's browser half in Node: installs the loader stub,
 * evaluates the real factory, and re-exports what DeciLoop uses. Imported
 * through test/support/resolve-hooks.mjs, never directly.
 */
import { loadBrowserModules } from './browser-modules.ts'

const [lib] = await loadBrowserModules(['@deepseek-ai/dsh-client-ui-primitives'])

export const SettingsForm = lib.SettingsForm
export const SettingsFormModel = lib.SettingsFormModel
export const SettingsSecretField = lib.SettingsSecretField
export const SettingsValueField = lib.SettingsValueField
export const settingsNumberField = lib.settingsNumberField
export const settingsTextField = lib.settingsTextField
export const Button = lib.Button
export const Input = lib.Input
export const Pill = lib.Pill
export const SegmentedControl = lib.SegmentedControl
export const Switch = lib.Switch
export const DisclosureRow = lib.DisclosureRow
export const IconInspectOutlineRegular = lib.IconInspectOutlineRegular
export const IconLayersOutlineRegular = lib.IconLayersOutlineRegular
