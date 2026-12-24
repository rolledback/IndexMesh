export type Mode = 'Off' | 'Basic' | 'Extended';
export interface Source {
  id: string;
  name: string;
}
export interface Override {
  priority?: number;
  name?: string;
  tags?: string;
}
export interface Peer {
  name: string;
  key: string;
  endpoint: string;
  enabled: boolean;
  from: Mode;
  to: Mode;
  shared: string[];
  selected: string[];
  options: Record<string, Override>;
}
export interface Settings {
  theme: 'dark' | 'light';
  publicKey: string;
  revision: string;
  endpoint: string;
  url: string;
  base: string;
  priority: number;
  peers: Peer[];
  catalog: Record<string, Source[]>;
  local: Source[];
  latency: Record<string, number>;
  pending: Record<string, string[]>;
}
export let model: Settings;
export let saved: Settings;
export const ui = { which: 0, peerQuery: '', feedQuery: '', catalogQuery: '', local: true };
export function load(s: Settings) {
  saved = s;
  model = structuredClone(s);
  ui.which = Math.min(ui.which, Math.max(0, s.peers.length - 1));
}
export const icon = (name: string, extra = '') =>
  `<svg class="ico ${extra}" shape-rendering="crispEdges" aria-hidden="true"><use href="#${name}"/></svg>`;
export const esc = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
export const latency = (p: Peer) => model.latency[p.key] || 0;
export const connected = (p: Peer) => p.enabled && latency(p) > 0;
export function emptyCatalog(p: Peer) {
  if (!connected(p)) return 'Waiting for connection';
  return model.catalog[p.key] ? 'No indexers shared' : 'Refresh to discover indexers';
}
export const pending = (p: Peer, id: string) => model.pending[p.key]?.includes(id) ?? false;
export const feeds = (p: Peer): Source[] =>
  p.from === 'Basic'
    ? [{ id: 'basic', name: 'Combined feed' }]
    : p.from === 'Extended'
      ? (model.catalog[p.key] ?? [])
      : [];
export const alias = (p: Peer, id: string) =>
  p.options[id]?.name || `${feeds(p).find((f) => f.id === id)?.name} (IndexMesh - ${p.name})`;
export const priority = (p: Peer, id: string) => p.options[id]?.priority ?? model.priority;
export const peer = () => model.peers[ui.which];
export const summary = (ids: string[], sources: Source[]) =>
  ids.length > 2
    ? `${ids.length} indexers`
    : ids.map((id) => sources.find((s) => s.id === id)?.name).join(', ');
