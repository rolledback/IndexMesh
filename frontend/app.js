import { mountPortal } from './portal.js';

const byId = (id) => document.getElementById(id);
const dialog = byId('editor');
const form = byId('peer-form');
const peerInputs = byId('peer-inputs');
const fields = form.elements;
let state, editing;

async function api(path, method = 'GET', data) {
  const response = await fetch('/admin/' + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!response.headers.get('Content-Type')?.includes('application/json')) {
    throw new Error(`Request failed (${response.status}). Use the local settings address.`);
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result?.error || `Request failed (${response.status}).`);
  return result;
}

async function run(work) {
  const status = byId('status');
  if (document.body.inert) return;
  const focus = document.activeElement;
  const inEditor = dialog.open;
  // A modal dialog does not inherit inert from the document.
  document.body.inert = peerInputs.disabled = true;
  status.className = '';
  status.textContent = 'Working...';
  byId('peer-error').textContent = '';
  try {
    status.textContent = await work();
  } catch (error) {
    status.className = 'error';
    status.textContent = error.message;
    if (dialog.open) {
      byId('peer-error').textContent = error.message;
      byId('peer-error').scrollIntoView({ block: 'nearest' });
    }
    if (state) byId('reachable').checked = state.reachable;
  } finally {
    document.body.inert = peerInputs.disabled = false;
    const target = inEditor && !dialog.open ? byId('add') : focus;
    target?.focus({ preventScroll: true });
  }
}

dialog.oncancel = (event) => {
  if (peerInputs.disabled) event.preventDefault();
};

function element(tag, text, className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

function button(label, click, className) {
  const node = element('button', label, className);
  node.onclick = click;
  return node;
}

function connectionTest(peer, result) {
  const test = button('Test connection', async () => {
    test.disabled = true;
    result.className = '';
    result.textContent = 'Testing connection...';
    try {
      const reply = await api('peers/test', 'POST', { publicKey: peer.publicKey });
      const ms = reply?.latencyMs;
      if (!Number.isSafeInteger(ms) || ms < 0) throw new Error('invalid connection test response');
      result.className = 'connected';
      result.textContent = `Connected in ${ms || 'under 1'} millisecond${ms > 1 ? 's' : ''}.`;
    } catch (error) {
      result.className = 'error';
      result.textContent = `Test failed: ${error.message}`;
    } finally {
      test.disabled = false;
    }
  });
  test.disabled = !peer.enabled;
  if (!peer.enabled) test.title = 'Enable this peer to test its connection.';
  return test;
}

const text = (value) => typeof value === 'string' && value.length > 0;
const list = (values, valid) => values === null || (Array.isArray(values) && values.every(valid));

function connection(value) {
  return (
    text(value?.publicKey) &&
    text(value.tunnelAddress) &&
    Number.isInteger(value.appPort) &&
    Number.isInteger(value.wireguardPort) &&
    typeof value.reachable === 'boolean'
  );
}

function validPeer(peer) {
  return (
    connection(peer) &&
    text(peer.name) &&
    typeof peer.enabled === 'boolean' &&
    typeof peer.host === 'string' &&
    list(peer.indexers, Number.isInteger) &&
    list(peer.forward, text)
  );
}

function render(next) {
  if (
    !connection(next) ||
    !text(next.revision) ||
    !text(next.newznabPort) ||
    typeof next.prowlarrUrl !== 'string' ||
    typeof next.hasProwlarrKey !== 'boolean' ||
    !list(next.indexers, (s) => Number.isInteger(s?.id) && text(s.name)) ||
    !Array.isArray(next.peers) ||
    !next.peers.every(validPeer)
  ) {
    throw new Error('Invalid settings response. Check the local settings address.');
  }
  state = next;
  byId('public-key').value = state.publicKey;
  byId('udp').textContent = `${state.wireguardPort} UDP`;
  byId('tunnel').textContent = state.tunnelAddress;
  byId('endpoint').textContent = `http://${state.tunnelAddress}:${state.appPort}/api`;
  byId('reachable').checked = state.reachable;
  byId('base').value = `http://${location.hostname}:${state.newznabPort}`;
  byId('key-state').textContent = state.hasProwlarrKey ? '(saved)' : '(not configured)';
  byId('prowlarr-key').placeholder = state.hasProwlarrKey
    ? 'Leave blank to keep the saved key'
    : 'From Prowlarr settings';
  byId('refresh').disabled = !state.hasProwlarrKey;

  const sources = byId('sources');
  sources.replaceChildren();
  if (!state.indexers) sources.textContent = 'Test the saved connection to load indexers.';
  else if (!state.indexers.length)
    sources.textContent = 'No eligible indexers. Enable a Usenet indexer in Prowlarr.';
  else for (const src of state.indexers) sources.append(element('span', `${src.name} #${src.id}`, 'badge'));

  const peers = byId('peers');
  peers.replaceChildren();
  if (!state.peers.length) peers.textContent = 'No peers configured. Nothing is shared.';
  state.peers.forEach((peer, index) => {
    const row = element('div', '', 'row peer');
    const info = element('div', '');
    info.append(
      element('strong', peer.name),
      element('span', peer.enabled ? 'Enabled' : 'Disabled', 'badge'),
    );
    info.append(
      element(
        'p',
        `${peer.tunnelAddress}:${peer.appPort} · ${peer.indexers?.length || 0} indexers · ${peer.forward?.length || 0} downstream peers`,
      ),
    );
    const result = element('output', '');
    info.append(result);
    const actions = element('div', '', 'actions');
    actions.append(
      connectionTest(peer, result),
      button('Edit', () => edit(index)),
      button(peer.enabled ? 'Disable' : 'Enable', () =>
        run(() => savePeers(state.peers.with(index, { ...peer, enabled: !peer.enabled }))),
      ),
      button(
        'Remove',
        () => {
          if (confirm(`Remove ${peer.name} and its sharing permissions immediately?`)) {
            run(() => savePeers(state.peers.filter((_, i) => i !== index)));
          }
        },
        'danger',
      ),
    );
    row.append(info, actions);
    peers.append(row);
  });
  byId('settings').hidden = false;
}

byId('connection').onsubmit = (event) => {
  event.preventDefault();
  const url = byId('url').value.trim().replace(/\/+$/, '');
  const key = byId('prowlarr-key').value.trim();
  if (
    state.prowlarrUrl &&
    state.prowlarrUrl !== url &&
    !confirm('Changing Prowlarr removes all indexer grants and requires a new key. Continue?')
  )
    return;
  run(async () => {
    render(await api('prowlarr', 'PUT', { url, key, revision: state.revision }));
    byId('url').value = state.prowlarrUrl;
    byId('prowlarr-key').value = '';
    return 'Connection saved. Test and refresh to check access.';
  });
};

function hasChanges() {
  return !!state && (byId('url').value !== state.prowlarrUrl || !!byId('prowlarr-key').value);
}

byId('refresh').onclick = () =>
  run(async () => {
    if (hasChanges()) throw new Error('Save the connection changes before testing.');
    render(await api('refresh', 'POST'));
    return 'Connected to Prowlarr. Indexers refreshed; unavailable grants removed.';
  });

function showKey(key) {
  byId('local-key').value = key;
  byId('reveal').textContent = key ? 'Hide key' : 'Reveal key';
}

async function requestKey(action) {
  const result = await api('key/' + action, 'POST');
  if (!text(result?.key)) throw new Error('Invalid key response from the settings server.');
  return result.key;
}

byId('reveal').onclick = () =>
  run(async () => {
    const key = byId('local-key').value ? '' : await requestKey('reveal');
    showKey(key);
    return key ? 'Use this key only in your own Prowlarr.' : 'Key hidden.';
  });

byId('rotate').onclick = () => {
  if (!confirm('Invalidate the current IndexMesh key and all existing local download links?')) return;
  run(async () => {
    showKey(await requestKey('rotate'));
    render(await api('settings'));
    return 'Key replaced. Update the Generic Newznab entry in Prowlarr now.';
  });
};

async function savePeers(peers, reachable = state.reachable) {
  render(await api('peers', 'PUT', { revision: state.revision, reachable, peers }));
  if (dialog.open) dialog.close();
  return 'Peer settings saved and applied.';
}

function choices(name, options, selected = [], empty) {
  const container = byId(name);
  container.replaceChildren();
  if (!options.length) container.textContent = empty;
  for (const [value, text] of options) {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.name = name;
    input.value = value;
    input.checked = selected?.includes(value) || false;
    const label = element('label', text, 'check');
    label.prepend(input);
    container.append(label);
  }
}

function toggleEndpoint() {
  byId('external').hidden = !fields.reachable.checked;
  for (const field of [fields.host, fields.wireguardPort]) {
    field.required = fields.reachable.checked;
    field.disabled = !fields.reachable.checked;
  }
}

function edit(index) {
  editing = index;
  const peer = state.peers[index] || { appPort: 9698, wireguardPort: 51820, reachable: true, enabled: true };
  byId('peer-title').textContent = index < 0 ? 'Add peer' : 'Edit peer';
  byId('peer-error').textContent = '';
  for (const name of ['name', 'publicKey', 'tunnelAddress', 'appPort', 'host', 'wireguardPort']) {
    fields.namedItem(name).value = peer[name] || '';
  }
  fields.reachable.checked = peer.reachable;
  fields.enabled.checked = peer.enabled;
  toggleEndpoint();
  const sources =
    state.indexers?.map((s) => [s.id, `${s.name} #${s.id}`]) ||
    (peer.indexers || []).map((id) => [id, `Saved indexer #${id}`]);
  choices('indexers', sources, peer.indexers, 'Refresh Prowlarr to see available indexers.');
  const peers = state.peers
    .filter((_, i) => i !== index)
    .map((p) => [p.publicKey, `${p.name} (${p.tunnelAddress})`]);
  choices('forward', peers, peer.forward, 'No other peers configured.');
  dialog.showModal();
  dialog.scrollTop = 0;
}

byId('reachable').onchange = (event) => run(() => savePeers(state.peers, event.target.checked));
byId('add').onclick = () => edit(-1);
byId('cancel').onclick = () => dialog.close();
fields.reachable.onchange = toggleEndpoint;
form.onsubmit = (event) => {
  event.preventDefault();
  const data = new FormData(form);
  const peer = {
    name: data.get('name').trim(),
    publicKey: data.get('publicKey').trim(),
    tunnelAddress: data.get('tunnelAddress').trim(),
    appPort: Number(data.get('appPort')),
    reachable: data.has('reachable'),
    enabled: data.has('enabled'),
    host: data.get('host')?.trim() || '',
    wireguardPort: Number(data.get('wireguardPort')),
    indexers: data.getAll('indexers').map(Number),
    forward: data.getAll('forward'),
  };
  if (editing >= 0 && peer.publicKey !== state.peers[editing].publicKey) {
    if (!confirm('Replace this peer with a new identity and clear its grants?')) return;
    peer.indexers = [];
    peer.forward = [];
  }
  run(() => savePeers(editing < 0 ? [...state.peers, peer] : state.peers.with(editing, peer)));
};

mountPortal({
  api,
  hasChanges,
  async open() {
    render(await api('settings'));
    byId('url').value = state.prowlarrUrl;
    byId('status').textContent = 'Settings loaded. Saved changes take effect immediately.';
  },
  close() {
    state = undefined;
    showKey('');
    byId('connection').reset();
    byId('settings').hidden = true;
  },
});
