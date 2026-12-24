import {
  icon,
  esc,
  alias,
  priority,
  feeds,
  connected,
  emptyCatalog,
  pending,
  latency,
  model,
  ui,
  type Peer,
  type Override,
} from './state';
const $ = (id: string) => document.getElementById(id)!;
export function peers(p?: Peer) {
  const { which, peerQuery, feedQuery } = ui;
  const peerButtons = model.peers
    .map(
      (item, i) =>
        `<button class="peer" data-peer="${i}" aria-pressed="${i === which}">${icon('monitor')}<strong class="grow">${esc(item.name)}</strong><i role="img" aria-label="${item.enabled ? (latency(item) ? 'Connected' : 'Offline') : 'Disabled'}" class="dot ${connected(item) ? 'online' : ''}"></i></button>`,
    )
    .join('');
  const peerList = peerButtons + '<div class="empty no-results" hidden>No matches</div>';
  const search = `<input class="filter" id="peerFilter" type="search" aria-label="Find peer" placeholder="Find peer (${model.peers.length})" value="${esc(peerQuery)}">`;
  const sidebar = `<aside>${p ? `${search}<div class="well" id="peers">${peerList}</div><button class="picker" id="pickPeer"><img class="ico" src="/icon.svg" alt=""><strong>${esc(p.name)}</strong><small>${model.peers.length} peers</small> ▾</button>` : ''}<button id="add" class="add" aria-label="Add peer"><span class="plus">+</span><span>Add peer…</span></button></aside>`;
  let content =
    '<div class="form"><h2>No peers yet</h2><div><button id="copyOwn">Copy my pairing details</button></div></div>';
  if (p) {
    const list = feeds(p);
    const rows = list
      .map(({ id, name: n }, i) => {
        const tags = esc(p.options[id]?.tags || ''),
          name = esc(alias(p, id));
        const checked = p.selected.includes(id);
        return `<tr><td><label><input type="checkbox" data-pick="${i}" aria-label="Import ${esc(n)}" ${checked ? 'checked' : ''} ${!connected(p) && !checked ? 'disabled' : ''}>${icon('disk')}<span class="index-name">${esc(n)}${pending(p, id) ? ' <small>Sync pending</small>' : ''}<span class="subrow">${name} <span class="tags">${tags}</span></span></span></label></td>
  <td class="full-name">${name}<span class="tags compact-tags">${tags}</span></td><td class="tags tag-column">${tags}</td><td>${priority(p, id)}</td>
  <td class="end"><button class="settings" data-edit="${i}" title="Edit Prowlarr settings" aria-label="Edit ${esc(n)} settings" ${checked ? '' : 'disabled'}>···</button></td></tr>`;
      })
      .join('');
    const grants = model.local
      .map(
        ({ id, name: n }, i) =>
          `<label><input type="checkbox" data-share="${i}" aria-label="Share ${esc(n)}" ${p.shared.includes(id) ? 'checked' : ''}>${icon('disk')}${esc(n)}</label>`,
      )
      .join('');
    content = `<div class="profile">${icon('monitor')}<div class="grow"><h2>${esc(p.name)}</h2><div class="meta">${connected(p) ? `<span class="good">Connected</span> · ${latency(p)} ms` : p.enabled ? 'Offline' : 'Disabled'}</div></div>
 <button id="test" ${!p.enabled ? 'disabled' : ''}>Test<span class="extended-label">connection</span></button><button id="edit">Peer settings…</button></div>`;
    if (!p.enabled)
      content += '<div class="section"><button id="enable" class="primary">Enable peer</button></div>';
    else {
      if (p.from !== 'Off')
        content += `<section><div class="section"><b>↓</b><h3>Import into Prowlarr</h3>${list.length > 8 ? `<input id="feedFilter" type="search" class="filter" aria-label="Find indexer" placeholder="Find indexer (${list.length})" value="${esc(feedQuery)}">` : ''}${p.from !== 'Basic' ? '<button id="refresh" class="refresh">Refresh</button>' : ''}</div>
   <div class="well list" id="imports">${rows ? `<table><thead><tr><th>Indexer</th><th class="full-name">Name in Prowlarr</th><th class="tag-column">Tags</th><th>Priority</th><th></th></tr></thead><tbody>${rows}</tbody></table><div class="empty no-results" hidden>No matches</div>` : `<div class="empty">${emptyCatalog(p)}</div>`}</div></section>`;
      if (p.to !== 'Off')
        content += `<section><div class="section out"><b>↑</b><h3>Share with ${esc(p.name)}</h3></div><div id="grants" class="well shares">${grants}</div></section>`;
      if (p.to === 'Off' && p.from === 'Off')
        content += '<p class="empty">Receiving and sharing are off.</p>';
    }
  }
  $('body').innerHTML = `<div class="workspace">${sidebar}<div class="content">${content}</div></div>`;
}
export function settings() {
  $('body').innerHTML = `<section class="form">
 <label>Public WebSocket endpoint<input id="endpoint" pattern="wss://.+" value="${esc(model.endpoint)}" placeholder="Outbound only"></label>
 <label>Public key<span class="key mono">${esc(model.publicKey)}</span></label>
 <div class="row spread"><button id="copyOwn">Copy pairing details</button><button id="change">Change password…</button></div>
 <div class="appearance"><span id="themeLabel">Theme</span>
 <div class="themes" role="radiogroup" aria-labelledby="themeLabel">
 <label><input type="radio" name="theme" id="dark">${icon('moon')}Dark</label>
 <label><input type="radio" name="theme" id="light">${icon('sun')}Light</label>
 </div></div></section>`;
}
export function prowlarr() {
  $('body').innerHTML = `<section class="form catalog">
 <div class="formrow"><label>Prowlarr URL<input id="url" type="url" required value="${esc(model.url)}"></label><label>IndexMesh URL for Prowlarr<input id="base" type="url" required value="${esc(model.base)}"></label></div>
 <div class="formrow"><div class="row keyrow"><label class="grow">API key<input type="password" id="apiKey" placeholder="••••••••••••" autocomplete="off"></label><button id="probe" >Test connection</button></div>
 <div class="priority-row"><label>Default import priority<input id="priority" type="number" required min="1" max="50" value="${model.priority}"></label><button id="resetPriority">Reset</button></div></div>
 <div class="catalog-head"><button id="local">Local indexers</button><button id="managed">Imported</button><div class="grow"></div>
 <input class="filter" id="catalogFilter" type="search" placeholder="Find indexer or peer" aria-label="Find indexer or peer">
 <button id="pull">Refresh</button></div>
 <div class="well list" id="catalog"></div>
 ${model.peers.length ? '' : '<div><button id="first">Add peer…</button></div>'}</section>`;
}
export function catalog(local: boolean) {
  const jump = (i: number) =>
    `<button class="peer-jump" data-open="${i}">${esc(model.peers[i].name)} →</button>`;
  const rows = local
    ? model.local.map(({ name: n, id }, i) => {
        const ids = model.peers.flatMap((p, j) => (p.enabled && p.shared.includes(id) ? [j] : []));
        return `<tr data-names="${esc(ids.map((j) => model.peers[j].name).join(' '))}"><td class="catalog-name">${icon('disk')}${esc(n)}</td><td>${ids.length > 2 ? `<button class="peer-jump" data-grantees="${i}">${ids.length} peers…</button>` : ids.map(jump).join('') || '—'}</td></tr>`;
      })
    : model.peers.flatMap((p, i) =>
        p.enabled
          ? p.selected.map(
              (n) =>
                `<tr><td class="catalog-name">${icon('disk')}${esc(alias(p, n))}${pending(p, n) ? ' <small>Sync pending</small>' : ''}</td><td>${jump(i)}</td><td ${p.options[n]?.priority == null ? 'data-inherited' : ''}>${priority(p, n)}</td></tr>`,
            )
          : [],
      );
  $('catalog').innerHTML =
    `<table><thead><tr><th>Indexer</th>${local ? '<th>Shared with</th>' : '<th>Peer</th><th>Priority</th>'}</tr></thead><tbody>${rows.join('')}</tbody></table><div class="empty no-results" hidden>${rows.length ? 'No matches' : 'No indexers'}</div>`;
}
function modes(name: string, value: string) {
  return `<label>${name === 'from' ? 'Receive' : 'Share'} mode<select name="${name}">${['Off', 'Basic', 'Extended'].map((m) => `<option ${value === m ? 'selected' : ''}>${m}</option>`).join('')}</select></label>`;
}

export function peerForm(p: Peer, add: boolean) {
  return `<label>Display name<input name="name" autofocus required maxlength="28" pattern=".*\\S.*" value="${esc(p.name)}"></label>
 <label>Peer public key<input class="mono" name="key" required pattern=".*\\S.*" placeholder="Example public key" ${add ? '' : 'readonly'} value="${esc(p.key)}"></label>
 <label>Connection<select name="dial"><option value="in" ${p.endpoint ? '' : 'selected'} ${model.endpoint ? '' : 'disabled'}>Peer connects to me</option><option value="out" ${p.endpoint || !model.endpoint ? 'selected' : ''}>I connect to peer</option></select></label>
 <label id="address">Peer endpoint<input name="endpoint" placeholder="wss://peer.example/indexmesh" pattern="wss://.+" value="${esc(p.endpoint)}"></label>
 <div class="formrow">${modes('from', p.from)}${modes('to', p.to)}</div>
 ${add ? '<button type="button" id="copy" class="link">Copy my pairing details</button>' : '<label class="check"><input type="checkbox" name="enabled" ' + (p.enabled ? 'checked' : '') + '>Enabled</label>'}`;
}
export function entryForm(p: Peer, n: string, o: Override) {
  return `<label>Display name<input name="name" maxlength="72" placeholder="${esc(n + ' (IndexMesh - ' + p.name + ')')}" value="${esc(o.name || '')}"></label>
  <label>Priority<input name="priority" type="number" min="1" max="50" placeholder="Default (${model.priority})" value="${o.priority ?? ''}"></label>
  <label>Tags<input name="tags" placeholder="tv, movies" value="${esc(o.tags || '')}"></label>`;
}
