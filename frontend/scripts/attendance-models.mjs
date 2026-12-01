import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const lock = JSON.parse(await readFile(new URL('./attendance-models.lock.json', import.meta.url), 'utf8'));
const destination = new URL('../public/attendance-models/', import.meta.url);
const secureVerify = new URL('../../../biometric/frontend/public/models/', import.meta.url);
const valid = (data, expected) => data?.length === expected.bytes && createHash('sha256').update(data).digest('hex') === expected.sha256;

await mkdir(destination, { recursive: true });
await Promise.all(Object.entries(lock.files).map(async ([name, expected]) => {
  const target = new URL(name, destination);
  if (valid(await readFile(target).catch(() => null), expected)) return;
  let data = await readFile(new URL(name, secureVerify)).catch(() => null);
  if (!valid(data, expected)) {
    const response = await fetch(`${lock.source}/${name}`, { signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error(`Attendance model download failed for ${name} (HTTP ${response.status}).`);
    data = Buffer.from(await response.arrayBuffer());
  }
  if (!valid(data, expected)) throw new Error(`Attendance model integrity check failed for ${name}.`);
  await writeFile(target, data);
}));
