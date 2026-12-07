/**
 * Regenerate or verify src/vendor/dsh-loop from the pinned
 * @deepseek-ai/dsh-agent-loop sources.
 *
 * Usage:
 *   node scripts/vendor-loop.mjs           verify (default; used by `npm run check`)
 *   node scripts/vendor-loop.mjs --write   regenerate from the installed package
 *
 * The vendor exists because the upstream package exports only its root entry,
 * and because the loop carries one plugin seam upstream has no equivalent for
 * (see scripts/vendor.patch.mjs). Every file the patch does not edit must be
 * byte-identical to the installed package; edited files must equal the
 * upstream text after the declared substitutions. A version bump or any other
 * upstream drift therefore fails the check until the pin and patch are
 * reviewed, which keeps the vendored copy derived instead of forked.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { VENDOR } from './vendor.patch.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const upstreamRoot = join(root, 'node_modules', ...VENDOR.package.split('/'), 'src')
const vendorRoot = join(root, 'src', 'vendor', 'dsh-loop')
const write = process.argv.includes('--write')

/** Fail with one plain line: the check runs under `npm run check`, so keep it terse. */
function fail(message) {
  console.error(`vendor-loop: ${message}`)
  process.exit(1)
}

/** Apply the declared substitutions, requiring each anchor exactly once. */
function patched(file, source) {
  let text = source
  for (const [index, edit] of (VENDOR.edits[file] ?? []).entries()) {
    const first = text.indexOf(edit.find)
    if (first < 0) fail(`${file}: edit ${index + 1} anchor not found; upstream text changed`)
    if (text.indexOf(edit.find, first + 1) >= 0) fail(`${file}: edit ${index + 1} anchor is not unique`)
    text = `${text.slice(0, first)}${edit.replace}${text.slice(first + edit.find.length)}`
  }
  return text
}

const manifest = JSON.parse(await readFile(join(root, 'node_modules', ...VENDOR.package.split('/'), 'package.json'), 'utf8'))
if (manifest.version !== VENDOR.version) {
  fail(`installed ${VENDOR.package} is ${manifest.version}, the patch pins ${VENDOR.version}; review the patch and update VENDOR.version`)
}

const drifted = []
for (const file of VENDOR.files) {
  const upstream = await readFile(join(upstreamRoot, file), 'utf8')
  const expected = patched(file, upstream)
  const vendorPath = join(vendorRoot, file)
  if (write) {
    await writeFile(vendorPath, expected)
    continue
  }
  let vendored
  try {
    vendored = await readFile(vendorPath, 'utf8')
  } catch {
    fail(`${file} is missing from src/vendor/dsh-loop`)
  }
  if (vendored !== expected) drifted.push(file)
}
if (write) {
  console.log(`vendor-loop: wrote ${VENDOR.files.length} files from ${VENDOR.package}@${VENDOR.version}`)
} else if (drifted.length > 0) {
  fail(`${drifted.join(', ')} drifted from ${VENDOR.package}@${VENDOR.version}; run \`npm run vendor\` after reviewing the patch`)
} else {
  console.log(`vendor-loop: ${VENDOR.files.length} files match ${VENDOR.package}@${VENDOR.version} plus the declared patch`)
}