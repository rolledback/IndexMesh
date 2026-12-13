import { readFileSync } from 'node:fs';
import catalog from '../../../backend/testdata/catalog.json';

export { catalog };
export type Fixture = (typeof catalog)[number];

export function fixture(id: string) {
  const f = catalog.find((entry) => entry.ID === id);
  if (!f) throw new Error(`No release fixture: ${id}`);
  return f;
}

export function nzb(id: string) {
  return readFileSync(new URL(`../../../backend/testdata/${fixture(id).ID}.nzb`, import.meta.url));
}
