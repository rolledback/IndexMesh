import { indexer } from './indexer';
import { prowlarr } from './prowlarr';
import { instance, type Instance } from './server';

export function forward(caller: Instance, downstream: Instance, ...ids: number[]) {
  return { ...caller.peer('caller', ...ids), forward: [downstream.peer('downstream').publicKey] };
}

export async function pair(caller: Instance, owner: Instance, ...ids: number[]) {
  await owner.share(caller.peer('caller', ...ids));
  await caller.share(owner.peer('owner'));
}

export async function sharedSource() {
  const a = await instance();
  const owner = await instance('-timeout=1200ms');
  const idx = await indexer('aurora');
  const p = await prowlarr(idx.entry(7, 'shared'));
  await owner.connect(p);
  await pair(a, owner, 7);
  return { a, owner, idx, p };
}

export const routes = [
  { name: 'one peer', pair },
  {
    name: 'two hops',
    async pair(caller: Instance, owner: Instance, ...ids: number[]) {
      const relay = await instance();
      await owner.share(relay.peer('relay', ...ids));
      await relay.share(forward(caller, owner), owner.peer('owner'));
      await caller.share(relay.peer('relay'));
    },
  },
  {
    name: 'two independent peers',
    async pair(caller: Instance, owner: Instance, ...ids: number[]) {
      const other = await instance();
      const duplicate = await indexer('private', 'harbor');
      await other.connect(await prowlarr(duplicate.entry(42, 'other')));
      await other.share(caller.peer('caller', 42));
      await owner.share(caller.peer('caller', ...ids));
      await caller.share(owner.peer('owner'), other.peer('other'));
    },
  },
];
