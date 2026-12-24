import * as views from './views';
import {
  esc,
  emptyCatalog,
  icon,
  feeds,
  peer,
  latency,
  load,
  model,
  saved,
  ui,
  summary,
  type Settings,
  type Peer,
  type Source,
  type Override,
} from './state';

const $ = (id: string) => document.getElementById(id)!;
const input = (id: string) => document.querySelector<HTMLInputElement>('#' + id)!;
const button = (id: string) => document.querySelector<HTMLButtonElement>('#' + id)!;
const dialog = document.querySelector('dialog')!;
const editor = document.querySelector<HTMLFormElement>('#editor')!;
const feedback = '<small id="formFeedback" role="status"></small>';
const value = (f: FormData, k: string) => String(f.get(k) ?? '');
const buttons = (selector: string, action: (b: HTMLButtonElement) => void) =>
  document.querySelectorAll<HTMLButtonElement>(selector).forEach((b) => (b.onclick = () => action(b)));
let page = 'peers',
  busy = false,
  apiKey = '',
  timer = 0;
const dirty = () => !!apiKey || JSON.stringify(model) !== JSON.stringify(saved);
function notify(text = '', kind = 'success') {
  clearTimeout(timer);
  const el = $('notice');
  el.hidden = !text;
  if (!text) return;
  el.dataset.kind = kind;
  el.querySelector('i')!.textContent = kind === 'error' ? '!' : kind === 'wait' ? '…' : '✓';
  el.querySelector('span')!.textContent = text;
  if (kind !== 'wait') timer = window.setTimeout(() => notify(), kind === 'error' ? 5500 : 2600);
}
$('notice').querySelector('button')!.onclick = () => notify();
function report(text: string, kind: 'warning' | 'wait' | 'error' | 'success') {
  const el = dialog.open && $('formFeedback');
  if (!el) return notify(text, kind);
  el.dataset.kind = kind;
  el.textContent = text;
}
async function request<T = Settings>(action: string, body?: unknown): Promise<T> {
  const res = await fetch('/admin/' + action, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status === 401 && action !== 'login' && action !== 'password') {
    lock(false);
    throw Error('Sign in required');
  }
  if (!res.ok) {
    const error = await res.json();
    if (error.saved) {
      dialog.close();
      replace(await request('settings'));
    }
    throw Error(error.error || 'Request failed');
  }
  return res.json();
}
async function run(message: string, task: () => Promise<void>, next?: () => void) {
  if (busy) return;
  busy = true;
  $('panel').inert = editor.inert = true;
  report(message, 'wait');
  try {
    await task();
  } catch (error) {
    const text = error instanceof Error ? error.message : 'Request failed';
    report(text, 'error');
    return;
  } finally {
    busy = false;
    $('panel').inert = editor.inert = false;
  }
  next?.();
}
function changes() {
  if (page === 'prowlarr')
    return model.priority !== saved.priority
      ? 'Prowlarr settings · Default priority changed'
      : 'Prowlarr settings changed';
  if (page === 'settings') return 'Public WebSocket endpoint changed';
  const p = peer(),
    was = saved.peers[ui.which],
    effects: string[] = [];
  for (const [field, plus, minus] of [
    ['selected', 'Add to Prowlarr', 'Remove from Prowlarr'],
    ['shared', 'Share', 'Revoke'],
  ] as const) {
    for (const [a, b, verb] of [
      [p, was, plus],
      [was, p, minus],
    ] as const) {
      const ids = a[field].filter((id) => !b[field].includes(id));
      if (ids.length) effects.push(`${verb}: ${summary(ids, field === 'shared' ? model.local : feeds(a))}`);
    }
  }
  return effects.join(' · ') || 'Indexer settings changed';
}
function status() {
  $('pending').hidden = !dirty();
  $('msg').textContent = dirty() ? changes() : '';
  revealPeer();
  notify();
}
function render(message = '') {
  const scroll = ['peers', 'imports', 'grants', 'catalog'].map((id) => [id, $(id)?.scrollTop ?? 0] as const);
  document
    .querySelectorAll<HTMLElement>('[data-view]')
    .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === page)));
  if (page === 'peers') renderPeers();
  else if (page === 'settings') renderSettings();
  else renderProwlarr();
  status();
  for (const [id, top] of scroll) if ($(id)) $(id).scrollTop = top;
  revealPeer();
  notify(message);
}
function replace(s: Settings, message = '') {
  load(s);
  document.documentElement.dataset.theme = s.theme;
  apiKey = '';
  render(message);
}
function valid() {
  return [...$('body').querySelectorAll('input')].every((i) => i.reportValidity());
}
function payload({ endpoint, base, url, priority, peers, revision }: Settings) {
  return { endpoint, base, url, priority, peers, revision, apiKey };
}
function save(next?: () => void) {
  if (!valid()) return;
  void run(
    'Applying changes…',
    async () => {
      const result = await request('settings', payload(model));
      dialog.close();
      replace(
        result,
        page === 'peers'
          ? `Changes saved for ${peer().name}`
          : page === 'settings'
            ? 'Settings saved'
            : 'Prowlarr settings saved',
      );
    },
    next,
  );
}
function modal(title: string, html: string, commit = '', submit?: (f: FormData) => void, extra = '') {
  notify();
  $('dialogTitle').textContent = title;
  editor.innerHTML =
    html +
    `<div class="row">${extra}<button type="button" id="back">Cancel</button>${commit ? `<button class="primary" type="submit">${commit}</button>` : ''}</div>`;
  const message = $('formFeedback');
  editor.oninput = message ? () => (message.textContent = '') : null;
  editor.onsubmit = (e) => {
    e.preventDefault();
    submit?.(new FormData(editor));
  };
  $('back').onclick = () => dialog.close();
  dialog.showModal();
}
dialog.oncancel = (e) => {
  if (busy) e.preventDefault();
};
function leave(next: () => void) {
  if (!dirty()) {
    next();
    return;
  }
  const discard = () => {
    dialog.close();
    replace(saved);
    next();
  };
  if (!valid()) {
    modal('Discard changes?', '', 'Discard', discard);
    return;
  }
  modal(
    'Unsaved changes',
    `<p>${esc(changes())}</p>${feedback}`,
    'Apply',
    () => save(next),
    '<button type="button" id="discard" class="danger">Discard</button>',
  );
  $('discard').onclick = discard;
}
function revealPeer() {
  const list = $('peers'),
    active = list?.querySelector<HTMLElement>('[aria-pressed=true]');
  if (!active || active.hidden || !list.clientHeight) return;
  if (active.offsetTop < list.scrollTop) list.scrollTop = active.offsetTop - 4;
  else if (active.offsetTop + active.offsetHeight > list.scrollTop + list.clientHeight)
    list.scrollTop = active.offsetTop + active.offsetHeight - list.clientHeight + 4;
}
window.addEventListener('resize', revealPeer);
function filter(id: string, list: string, selector: string, remember?: (s: string) => void) {
  const field = input(id),
    container = $(list),
    rows = [...container.querySelectorAll<HTMLElement>(selector)];
  const apply = () => {
    const q = field.value.trim().toLowerCase();
    remember?.(field.value);
    for (const r of rows) r.hidden = !`${r.textContent} ${r.dataset.names || ''}`.toLowerCase().includes(q);
    container.querySelector<HTMLElement>('.no-results')!.hidden = rows.some((r) => !r.hidden);
    container.scrollTop = 0;
  };
  field.oninput = apply;
  field.onkeydown = (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const first = rows.find((r) => !r.hidden);
    if (first?.matches('button')) first.click();
    else first?.querySelector<HTMLElement>('button,input')?.focus();
  };
  apply();
}
function choose(i: number) {
  if (page === 'peers' && i === ui.which) {
    input('peerFilter').value = '';
    input('peerFilter').dispatchEvent(new Event('input'));
    revealPeer();
    return;
  }
  leave(() => {
    ui.which = i;
    ui.peerQuery = ui.feedQuery = '';
    page = 'peers';
    render();
    for (const id of ['imports', 'grants']) if ($(id)) $(id).scrollTop = 0;
  });
}
function copy(id = 'copyOwn') {
  const control = $(id);
  control.onclick = async () => {
    const text = [model.publicKey, model.endpoint].filter(Boolean).join('\n');
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const field = document.createElement('textarea');
      const { width, height } = control.getBoundingClientRect();
      field.style.width = `${width}px`;
      field.style.height = `${height}px`;
      field.style.resize = 'none';
      field.setAttribute('aria-label', 'Pairing details');
      field.readOnly = true;
      field.value = text;
      control.replaceWith(field);
      field.select();
      return;
    }
    report('Pairing details copied', 'success');
  };
}
function renderPeers() {
  const p = peer();
  views.peers(p);
  $('add').onclick = () => leave(() => editPeer(true));
  if (!p) {
    copy();
    return;
  }
  filter('peerFilter', 'peers', '.peer', (q) => (ui.peerQuery = q));
  buttons('#peers .peer', (b) => choose(Number(b.dataset.peer)));
  $('pickPeer').onclick = () => {
    modal(
      'Choose peer',
      `<input class="filter" type="search" id="mobileSearch" autofocus placeholder="Find peer"><div id="chooser" class="well">${$('peers').innerHTML}</div>`,
    );
    filter('mobileSearch', 'chooser', '.peer');
    buttons('#chooser .peer', (b) => {
      b.type = 'button';
      dialog.close();
      choose(Number(b.dataset.peer));
    });
  };
  if ($('feedFilter')) filter('feedFilter', 'imports', 'tbody tr', (q) => (ui.feedQuery = q));
  $('edit').onclick = () => leave(() => editPeer(false));
  if ($('enable'))
    $('enable').onclick = () =>
      run('Connecting…', async () => {
        const draft = structuredClone(model);
        draft.peers[ui.which].enabled = true;
        replace(await request('settings', payload(draft)), 'Peer enabled');
      });
  $('test').onclick = () =>
    run('Testing connection…', async () => {
      const result = await request('ping', { key: p.key });
      model.latency = saved.latency = result.latency;
      render(`${p.name} responded in ${latency(p)} ms`);
    });
  if ($('refresh'))
    $('refresh').onclick = () =>
      leave(() =>
        run('Refreshing indexers…', async () => {
          const result = await request('catalog', { key: p.key });
          replace(result, `Found ${result.catalog[p.key].length} indexers`);
        }),
      );
  for (const [key, field, items] of [
    ['pick', 'selected', feeds(p)],
    ['share', 'shared', model.local],
  ] as const) {
    const boxes = [...document.querySelectorAll<HTMLInputElement>(`[data-${key}]`)];
    boxes.forEach(
      (box, i) =>
        (box.onchange = () => {
          p[field] = items.filter((_, j) => boxes[j].checked).map((f) => f.id);
          if (field === 'selected')
            document.querySelector<HTMLButtonElement>(`[data-edit="${i}"]`)!.disabled = !box.checked;
          status();
          box.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }),
    );
  }
  buttons('[data-edit]', (b) => editEntry(feeds(p)[Number(b.dataset.edit)]));
}
function editEntry(source: Source) {
  const p = peer(),
    id = source.id;
  modal(
    source.name + ' — Prowlarr',
    views.entryForm(p, source.name, p.options[id] ?? {}),
    'OK',
    (f) => {
      const o: Override = {};
      if (value(f, 'priority')) o.priority = Number(f.get('priority'));
      for (const k of ['name', 'tags'] as const) if (value(f, k).trim()) o[k] = value(f, k).trim();
      if (Object.keys(o).length) p.options[id] = o;
      else delete p.options[id];
      dialog.close();
      render();
    },
    '<button type="button" id="defaults" class="defaults">Reset</button>',
  );
  $('defaults').onclick = () => editor.querySelectorAll('input').forEach((i) => (i.value = ''));
}
function editPeer(add: boolean) {
  const p: Peer = add
    ? {
        name: '',
        key: '',
        endpoint: '',
        enabled: true,
        from: 'Extended',
        to: 'Off',
        selected: [],
        shared: [],
        options: {},
      }
    : peer();
  const select = (name: string) => editor.querySelector<HTMLSelectElement>(`[name=${name}]`)!;
  const mode = (k: string) => {
    const s = select(k).value;
    return s === 'Extended' || s === 'Basic' ? s : 'Off';
  };
  modal(
    add ? 'Add peer' : 'Peer settings',
    views.peerForm(p, add) + feedback,
    add ? 'Add peer' : 'Save',
    (f) =>
      run('Saving…', async () => {
        const draft = structuredClone(model);
        const updated: Peer = {
          ...p,
          name: value(f, 'name').trim(),
          key: value(f, 'key').trim(),
          endpoint: value(f, 'endpoint').trim(),
          enabled: add || f.has('enabled'),
          from: mode('from'),
          to: mode('to'),
        };
        if (updated.from !== p.from) {
          updated.selected = [];
          updated.options = {};
        }
        if (updated.to === 'Off') updated.shared = [];
        const i = add ? draft.peers.length : ui.which;
        draft.peers[i] = updated;
        const result = await request('settings', payload(draft));
        dialog.close();
        ui.which = i;
        ui.peerQuery = ui.feedQuery = '';
        replace(result, add ? `${updated.name} added` : `Peer settings saved for ${updated.name}`);
      }),
    add ? '' : '<button type="button" id="remove" class="danger">Remove peer…</button>',
  );
  function update() {
    const out = select('dial').value === 'out',
      field = editor.querySelector<HTMLInputElement>('[name=endpoint]')!;
    $('address').hidden = !out;
    field.required = out;
    field.disabled = !out;
    const effects = [];
    if (mode('from') !== p.from && p.selected.length)
      effects.push('Remove from Prowlarr: ' + summary(p.selected, feeds(p)));
    if (mode('to') === 'Off' && p.shared.length) effects.push('Revoke: ' + summary(p.shared, model.local));
    report(effects.join(' · '), 'warning');
  }
  editor.oninput = update;
  update();
  if (add) copy('copy');
  else
    $('remove').onclick = () => {
      dialog.close();
      modal(
        `Remove ${p.name}?`,
        `<p>This revokes access and removes this peer’s Prowlarr entries.</p>${feedback}`,
        'Remove peer',
        () =>
          run('Removing…', async () => {
            const draft = structuredClone(model);
            draft.peers.splice(ui.which, 1);
            const result = await request('settings', payload(draft));
            dialog.close();
            ui.peerQuery = ui.feedQuery = '';
            replace(result, `${p.name} removed`);
          }),
      );
      editor.querySelector('button[type=submit]')!.className = 'danger confirm';
      $('back').focus();
    };
}
function renderSettings() {
  views.settings();
  copy();
  for (const theme of ['dark', 'light'] as const) {
    const choice = input(theme);
    choice.checked = theme === model.theme;
    choice.onchange = async () => {
      await run('Saving theme…', async () => {
        const result = await request('theme', { theme, revision: model.revision });
        model.revision = saved.revision = result.revision;
        model.theme = saved.theme = result.theme;
        document.documentElement.dataset.theme = result.theme;
        notify('Theme saved');
      });
      if (choice.isConnected) {
        const selected = input(model.theme);
        selected.checked = true;
        selected.focus({ preventScroll: true });
      }
    };
  }
  input('endpoint').oninput = () => {
    model.endpoint = input('endpoint').value;
    status();
  };
  $('change').onclick = () =>
    leave(() =>
      modal(
        'Change password',
        `<label>Current password<input type="password" name="current" required></label><label>New password<input type="password" name="password" required></label><label>Confirm password<input type="password" name="confirm" required></label>${feedback}`,
        'Save',
        (f) =>
          run('Saving…', async () => {
            await request('password', Object.fromEntries(f));
            dialog.close();
            replace(await request('settings'), 'Password changed');
          }),
      ),
    );
}
function drawCatalog() {
  $('local').setAttribute('aria-pressed', String(ui.local));
  $('managed').setAttribute('aria-pressed', String(!ui.local));
  views.catalog(ui.local);
  input('catalogFilter').value = ui.catalogQuery;
  filter('catalogFilter', 'catalog', 'tbody tr', (q) => (ui.catalogQuery = q));
  $('catalogFilter').hidden = $('catalog').querySelectorAll('tbody tr').length < 7 && !ui.catalogQuery;
  const retry = Object.keys(model.pending).length > 0;
  $('pull').hidden = !ui.local && !retry;
  $('pull').textContent = retry ? 'Retry sync' : 'Refresh';
  $('managed').textContent = retry ? 'Imported · pending' : 'Imported';
  buttons('[data-open]', (b) => choose(Number(b.dataset.open)));
  buttons('[data-grantees]', (b) => {
    const source = model.local[Number(b.dataset.grantees)];
    const peers = model.peers
      .map((p, i) =>
        p.enabled && p.shared.includes(source.id)
          ? `<button type="button" class="peer" data-open="${i}">${icon('monitor')}${esc(p.name)}</button>`
          : '',
      )
      .join('');
    modal(source.name + ' — Shared with', `<div id="chooser" class="well">${peers}</div>`);
    buttons('#editor [data-open]', (btn) => {
      dialog.close();
      choose(Number(btn.dataset.open));
    });
  });
}
function renderProwlarr() {
  views.prowlarr();
  drawCatalog();
  for (const k of ['url', 'base'] as const)
    input(k).oninput = () => {
      model[k] = input(k).value;
      status();
    };
  for (const id of ['local', 'managed'])
    $(id).onclick = () => {
      ui.local = id === 'local';
      ui.catalogQuery = '';
      drawCatalog();
    };
  const priority = input('priority');
  const update = () => {
    model.priority = priority.valueAsNumber;
    button('resetPriority').disabled = model.priority === 25;
    $('catalog')
      .querySelectorAll('[data-inherited]')
      .forEach((cell) => (cell.textContent = priority.validity.valid ? priority.value : '—'));
    status();
  };
  priority.oninput = update;
  button('resetPriority').disabled = model.priority === 25;
  $('resetPriority').onclick = () => {
    priority.value = '25';
    update();
  };
  input('apiKey').oninput = () => {
    apiKey = input('apiKey').value;
    status();
  };
  $('probe').onclick = () => {
    if (valid())
      void run('Testing connection…', async () => {
        await request('test', payload(model));
        notify('Prowlarr connected');
      });
  };
  $('pull').onclick = () =>
    leave(() =>
      run('Refreshing Prowlarr…', async () => {
        const result = await request('refresh', {});
        replace(result, `Prowlarr refreshed · ${result.local.length} local indexers`);
      }),
    );
  if ($('first'))
    $('first').onclick = () =>
      leave(() => {
        page = 'peers';
        render();
        editPeer(true);
      });
}
function lock(setup: boolean) {
  dialog.close();
  editor.replaceChildren();
  apiKey = '';
  notify();
  $('panel').hidden = true;
  $('body').replaceChildren();
  $('pending').hidden = true;
  $('login').hidden = false;
  $('login').innerHTML =
    `<form class="dialogbody"><div class="row">${icon('padlock', 'big')}<h2>${setup ? 'Create a password' : 'IndexMesh'}</h2></div>
 <label>Admin password<input id="pw" type="password" autocomplete="${setup ? 'new' : 'current'}-password" required></label>
 ${setup ? '<label>Confirm password<input type="password" id="confirm" autocomplete="new-password" required></label>' : ''}
 <button class="primary">${setup ? 'Create password' : 'Unlock'}</button><small role="alert" id="error"></small></form>`;
  input('pw').focus();
  const form = $('login').querySelector('form')!;
  form.oninput = () => ($('error').textContent = '');
  form.onsubmit = async (e) => {
    e.preventDefault();
    form.inert = true;
    try {
      await request(setup ? 'setup' : 'login', {
        password: input('pw').value,
        confirm: input('confirm')?.value,
      });
      show(await request('settings'), setup);
    } catch (err) {
      $('error').textContent = err instanceof Error ? err.message : 'Sign in failed';
    } finally {
      form.inert = false;
    }
  };
}
function show(s: Settings, setup: boolean) {
  $('login').hidden = true;
  $('login').replaceChildren();
  $('panel').hidden = false;
  page = setup || !s.url ? 'prowlarr' : 'peers';
  ui.which = 0;
  ui.local = true;
  ui.peerQuery = ui.feedQuery = ui.catalogQuery = '';
  replace(s);
}
$('lock').onclick = () =>
  leave(() =>
    run('Locking…', async () => {
      await request('logout', {});
      lock(false);
    }),
  );
buttons('[data-view]', (b) => {
  if (page !== b.dataset.view)
    leave(() => {
      page = b.dataset.view!;
      render();
    });
});
$('reset').onclick = () => replace(saved);
$('apply').onclick = () => save();
window.onbeforeunload = (e) => {
  if (!$('panel').hidden && dirty()) e.preventDefault();
};
async function init() {
  try {
    const session = await request<{ setup: boolean; authenticated: boolean; theme: Settings['theme'] }>(
      'session',
    );
    document.documentElement.dataset.theme = session.theme;
    if (session.authenticated) show(await request('settings'), false);
    else lock(session.setup);
  } catch {
    $('login').hidden = false;
    $('login').innerHTML = '<p>Could not load settings.</p><button id="retry">Retry</button>';
    $('retry').onclick = init;
  }
}
void init();

// Refresh connection indicators without replacing focused controls or drafts.
let polling = false;
window.setInterval(async () => {
  if (polling || busy || document.hidden || $('panel').hidden || page !== 'peers' || !peer()) return;
  polling = true;
  const current = model;
  try {
    const result = await request('settings');
    if (current !== model || busy || page !== 'peers' || $('panel').hidden) return;
    model.latency = saved.latency = result.latency;
    document.querySelectorAll<HTMLElement>('#peers .peer').forEach((b) => {
      const p = model.peers[Number(b.dataset.peer)],
        dot = b.querySelector('i')!;
      dot.classList.toggle('online', !!latency(p));
      dot.setAttribute('aria-label', !p.enabled ? 'Disabled' : latency(p) ? 'Connected' : 'Offline');
    });
    const p = peer();
    if (!p.enabled) return;
    const ms = latency(p);
    $('body').querySelector('.meta')!.innerHTML = ms
      ? `<span class="good">Connected</span> · ${ms} ms`
      : 'Offline';
    document
      .querySelectorAll<HTMLInputElement>('[data-pick]')
      .forEach((box) => (box.disabled = !ms && !box.checked));
    const empty = document.querySelector('#imports .empty:not(.no-results)');
    if (empty) empty.textContent = emptyCatalog(p);
  } catch (error) {
    if (!$('panel').hidden && !busy)
      notify(error instanceof Error ? error.message : 'Could not update connections', 'error');
  } finally {
    polling = false;
  }
}, 5000);
