// Build-time negative controls. The maintained delivery implementation stays unchanged.
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const [delivery = 'delivery.mjs', control = 'none'] = process.argv.slice(2);
const controls = new Set(['none', 'no_op', 'wrong_recipient', 'wrong_text', 'suppress_after_first']);
if (!['delivery.mjs', 'delivery-naive.mjs'].includes(delivery) || !controls.has(control)) {
  throw new Error('unknown_delivery_or_control');
}
if (control !== 'none' && delivery !== 'delivery.mjs') {
  throw new Error('controls_require_fixed_delivery');
}

const source = readFileSync(join(here, delivery), 'utf8');
const anchor = '  const payload = {externalUserId: shopperId, userId: message.userId, threadId: message.threadId, text: message.text};';
let output = source;
if (control !== 'none') {
  if (source.split(anchor).length !== 2) throw new Error('control_anchor_changed');
  const replacement = {
    no_op: '  return;\n' + anchor,
    wrong_recipient: anchor.replace('externalUserId: shopperId', 'externalUserId: `control-wrong:${shopperId}`'),
    wrong_text: anchor.replace('text: message.text', 'text: `control-wrong:${message.text}`'),
    // Deliberately suppress later events across workers using the existing inbox.
    // This control is scoped to sequential deliveries, not a concurrency policy.
    suppress_after_first: "  if ((await db.query('SELECT 1 FROM inbox WHERE scope=$1 LIMIT 1', [scope])).rowCount) return;\n" + anchor,
  }[control];
  output = source.replace(anchor, replacement);
}

const sha256 = value => createHash('sha256').update(value).digest('hex');
const manifest = {
  schema_version: 1,
  delivery_source: delivery,
  control,
  source_sha256: sha256(source),
  delivery_sha256: sha256(output),
  transformer_sha256: sha256(readFileSync(fileURLToPath(import.meta.url))),
  scope: control === 'none' ? 'reference implementation' : 'controlled application defect; sequential case qualification only',
};
writeFileSync(join(here, 'delivery.mjs'), output);
writeFileSync(join(here, '..', 'delivery-build.json'), JSON.stringify(manifest, null, 2) + '\n');
