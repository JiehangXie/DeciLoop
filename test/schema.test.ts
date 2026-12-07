/**
 * The configuration card and the Config schema must agree: every field the card
 * stages is a live (`.volatile()`) field, because the settings service rejects a
 * write to any non-volatile path with `Config field "..." is not volatile`.
 * This guards the exact failure where the card rendered but a save could not land.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Config } from '../src/index.ts'
import { FIELD_NAMES } from '../src/client/settings-controller.ts'

/** The parts of a schemastery node this test reads. */
interface SchemaNode {
  readonly meta?: { readonly volatile?: boolean }
  readonly dict?: Readonly<Record<string, SchemaNode>>
}

/** Walk one dotted path through the schema tree. */
function nodeAt(path: string): SchemaNode | undefined {
  let node: SchemaNode | undefined = Config as unknown as SchemaNode
  for (const segment of path.split('.')) node = node?.dict?.[segment]
  return node
}

test('every field the configuration card stages is volatile, so a save lands', () => {
  for (const field of FIELD_NAMES) {
    assert.equal(nodeAt(field)?.meta?.volatile, true, `${field} must be .volatile() to be saveable from the card`)
  }
})

test('non-live fields stay off the card and out of the volatile form', () => {
  // These shape the host at mount time or are edited in the profile patch, not
  // from the card; the settings service refuses them, so the card must not stage them.
  for (const field of ['apiKey', 'enabled', 'maxParallelToolCalls', 'state.taskChars']) {
    assert.equal(nodeAt(field)?.meta?.volatile ?? false, false, `${field} must stay non-volatile`)
    assert.equal(FIELD_NAMES.includes(field as never), false, `${field} must stay off the card`)
  }
})