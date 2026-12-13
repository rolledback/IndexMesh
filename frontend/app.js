const byId = id => document.getElementById(id);
const dialog = byId('editor');
const form = byId('peer-form');
const fields = form.elements;
let state, editing;

async function api(path, method = 'GET', data) {
  const response = await fetch('/admin/' + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });
  if (!response.headers.get('Content-Type')?.includes('application/json')) {
    throw new Error(`Request failed (${response.status}). Use the local settings address.`);
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

async function run(work) {
  const status = byId('status');
  if (document.body.inert) return;
  document.body.inert = true;
  status.className = '';
  status.textContent = 'Working...';
  byId('peer-error').textContent = '';
  try {
    status.textContent = await work();
  } catch (error) {
    status.className = 'error';
    status.textContent = error.message;
    if (dialog.open) byId('peer-error').textContent = error.message;
    if (state) byId('reachable').checked = state.reachable;
  } finally {
    document.body.inert = false;
  }
}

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

function render(next) {
  state = next;
  byId('settings').hidden = false;
  byId('public-key').value = state.publicKey;
  byId('udp').textContent = `${state.wireguardPort} UDP`;
  byId('tunnel').textContent = state.tunnelAddress;
  byId('endpoint').textContent = `http://${state.tunnelAddress}:${state.appPort}/api`;
  byId('reachable').checked = state.reachable;
  byId('base').value = `http://${location.hostname}:${state.newznabPort}`;
  byId('key-state').textContent = state.hasProwlarrKey ? '(saved)' : '(not configured)';
  byId('prowlarr-key').placeholder = state.hasProwlarrKey ? 'Leave blank to keep the saved key' : 'From Prowlarr settings';
  byId('refresh').disabled = !state.hasProwlarrKey;

  const sources = byId('sources');
  sources.replaceChildren();
  if (!state.indexers) sources.textContent = 'Test the saved connection to load indexers.';
  else if (!state.indexers.length) sources.textContent = 'No eligible indexers. Enable a Usenet indexer in Prowlarr.';
  else for (const src of state.indexers) sources.append(element('span', `${src.name} #${src.id}`, 'badge'));

  const peers = byId('peers');
  peers.replaceChildren();
  if (!state.peers.length) peers.textContent = 'No peers configured. Nothing is shared.';
  state.peers.forEach((peer, index) => {
    const row = element('div', '', 'row peer');
    const info = element('div', '');
    info.append(element('strong', peer.name), element('span', peer.enabled ? 'Enabled' : 'Disabled', 'badge'));
    info.append(element('p', `${peer.tunnelAddress}:${peer.appPort} · ${peer.indexers?.length || 0} indexers · ${peer.forward?.length || 0} downstream peers`));
    const actions = element('div', '', 'actions');
    actions.append(
      button('Edit', () => edit(index)),
      button(peer.enabled ? 'Disable' : 'Enable', () => run(() =>
        savePeers(state.peers.with(index, { ...peer, enabled: !peer.enabled })))),
      button('Remove', () => {
        if (confirm(`Remove ${peer.name} and its sharing permissions immediately?`)) {
          run(() => savePeers(state.peers.filter((_, i) => i !== index)));
        }
      }, 'danger')
    );
    row.append(info, actions);
    peers.append(row);
  });
}

byId('connection').onsubmit = event => {
  event.preventDefault();
  const url = byId('url').value.trim().replace(/\/+$/, '');
  const key = byId('prowlarr-key').value.trim();
  if (state.prowlarrUrl && state.prowlarrUrl !== url &&
      !confirm('Changing Prowlarr removes all indexer grants and requires a new key. Continue?')) return;
  run(async () => {
    render(await api('prowlarr', 'PUT', { url, key, revision: state.revision }));
    byId('url').value = state.prowlarrUrl;
    byId('prowlarr-key').value = '';
    return 'Connection saved. Test and refresh to check access.';
  });
};

byId('refresh').onclick = () => run(async () => {
  if (byId('url').value !== state.prowlarrUrl || byId('prowlarr-key').value) {
    throw new Error('Save the connection changes before testing.');
  }
  render(await api('refresh', 'POST'));
  return 'Connected to Prowlarr. Indexers refreshed; unavailable grants removed.';
});

function showKey(key) {
  byId('local-key').value = key;
  byId('reveal').textContent = key ? 'Hide key' : 'Reveal key';
}

byId('reveal').onclick = () => run(async () => {
  const key = byId('local-key').value ? '' : (await api('key/reveal', 'POST')).key;
  showKey(key);
  return key ? 'Use this key only in your own Prowlarr.' : 'Key hidden.';
});

byId('rotate').onclick = () => {
  if (!confirm('Invalidate the current IndexMesh key and all existing local download links?')) return;
  run(async () => {
    showKey((await api('key/rotate', 'POST')).key);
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
  const sources = state.indexers?.map(s => [s.id, `${s.name} #${s.id}`]) ||
    (peer.indexers || []).map(id => [id, `Saved indexer #${id}`]);
  choices('indexers', sources, peer.indexers, 'Refresh Prowlarr to see available indexers.');
  const peers = state.peers.filter((_, i) => i !== index).map(p => [p.publicKey, `${p.name} (${p.tunnelAddress})`]);
  choices('forward', peers, peer.forward, 'No other peers configured.');
  dialog.showModal();
}

byId('reachable').onchange = event => run(() => savePeers(state.peers, event.target.checked));
byId('add').onclick = () => edit(-1);
byId('cancel').onclick = () => dialog.close();
fields.reachable.onchange = toggleEndpoint;
form.onsubmit = event => {
  event.preventDefault();
  const data = new FormData(form);
  const peer = {
    name: data.get('name').trim(), publicKey: data.get('publicKey').trim(),
    tunnelAddress: data.get('tunnelAddress').trim(), appPort: Number(data.get('appPort')),
    reachable: data.has('reachable'), enabled: data.has('enabled'),
    host: data.get('host')?.trim() || '', wireguardPort: Number(data.get('wireguardPort')),
    indexers: data.getAll('indexers').map(Number), forward: data.getAll('forward')
  };
  if (editing >= 0 && peer.publicKey !== state.peers[editing].publicKey) {
    if (!confirm('Replace this peer with a new identity and clear its grants?')) return;
    peer.indexers = [];
    peer.forward = [];
  }
  run(() => savePeers(editing < 0 ? [...state.peers, peer] : state.peers.with(editing, peer)));
};

run(async () => {
  render(await api('settings'));
  byId('url').value = state.prowlarrUrl;
  return 'Settings loaded. Saved changes take effect immediately.';
});
