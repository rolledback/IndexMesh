import { Sound } from './sound';
import { type DesktopPreview, message, ui } from './ui';

interface Settings {
  api(path: string, method?: string): Promise<{ opened: boolean }>;
  hasChanges(): boolean;
  open(): Promise<void>;
  close(): void;
}

export function mountPortal(settings: Settings) {
  const entry = ui('entry');
  const configure = ui<HTMLButtonElement>('configure');
  const desktop = ui('desktop');
  const program = ui('program');
  const launch = ui<HTMLButtonElement>('launch');
  const replay = ui<HTMLButtonElement>('replay');
  const close = ui<HTMLButtonElement>('close');
  const form = ui('settings');
  const task = ui('task');
  const status = ui('status');
  const error = ui('open-error');
  const sound = new Sound();
  let opened = false;
  let busy = false;
  let clock: number;

  function minimize(hidden: boolean) {
    program.hidden = hidden;
    launch.tabIndex = hidden ? 0 : -1;
    task.setAttribute('aria-pressed', String(!hidden));
    (hidden ? task : program).focus({ preventScroll: true });
  }

  async function setCompletion(value: boolean) {
    const result = await settings.api(value ? 'desktop' : 'desktop/reset', 'POST');
    if (result?.opened !== value) throw new Error('The server did not confirm the change.');
    opened = value;
  }

  async function open() {
    minimize(false);
    if (busy || (!task.hidden && error.hidden)) return;
    task.hidden = false;
    error.hidden = true;
    close.disabled = replay.disabled = busy = true;
    try {
      if (form.hidden) {
        status.className = '';
        status.textContent = 'Loading settings...';
        await settings.open();
        sound.windowOpened();
        ui('window-body').scrollTop = 0;
      }
      if (!opened) await setCompletion(true);
    } catch (cause) {
      if (form.hidden) status.textContent = 'Settings could not be opened.';
      ui('open-message').textContent =
        (form.hidden ? '' : 'Could not remember this visit. ') + message(cause);
      error.hidden = false;
    } finally {
      close.disabled = replay.disabled = busy = false;
    }
  }

  function tick() {
    ui('clock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  const preview: DesktopPreview = (size) => {
    if (!size) {
      desktop.hidden = true;
      desktop.inert = false;
      desktop.style.inset = desktop.style.transform = '';
      return;
    }
    if (desktop.hidden) {
      tick();
      desktop.inert = true;
      desktop.hidden = false;
    }
    // Keep the icon and taskbar inside the visible portion, even on ultrawide displays.
    const w = Math.min(size.width, innerWidth);
    const h = Math.min(size.height, innerHeight);
    const scale = Math.min(1, w / Math.min(innerWidth, 640), h / Math.min(innerHeight, 480));
    desktop.style.inset = `${(innerHeight - h / scale) / 2}px ${(innerWidth - w / scale) / 2}px`;
    desktop.style.transform = `scale(${scale})`;
  };

  function showDesktop() {
    entry.hidden = true;
    desktop.hidden = false;
    tick();
    clock = window.setInterval(tick, 15000);
    if (opened) void open();
    else launch.focus({ preventScroll: true });
  }

  function closeProgram() {
    settings.close();
    task.hidden = program.hidden = true;
    launch.tabIndex = 0;
    launch.focus({ preventScroll: true });
  }

  replay.onclick = async () => {
    if (settings.hasChanges() && !confirm('Discard unsaved connection edits and replay the adventure?'))
      return;
    sound.unlock();
    document.body.inert = true;
    try {
      await setCompletion(false);
    } catch (cause) {
      status.className = 'error';
      status.textContent = `Could not restart the adventure. ${message(cause)}`;
      return;
    } finally {
      document.body.inert = false;
    }
    window.clearInterval(clock);
    closeProgram();
    desktop.hidden = true;
    await enter(true);
  };

  async function enter(start: boolean) {
    configure.disabled = true;
    ui('entry-status').textContent = '';
    try {
      if (start) sound.unlock();
      const response = await settings.api('desktop');
      if (typeof response?.opened !== 'boolean')
        throw new Error('Invalid desktop response from the settings server.');
      opened = response.opened;
      if (opened) return showDesktop();
      if (!start) return;
      const { play } = await import('./game.js');
      entry.hidden = true;
      ui('game').hidden = false;
      try {
        await play(sound, preview);
      } finally {
        ui('game').hidden = true;
        preview(null);
      }
      showDesktop();
    } catch (cause) {
      entry.hidden = false;
      ui('entry-status').textContent = message(cause);
    } finally {
      configure.disabled = false;
    }
  }

  configure.onclick = () => void enter(true);
  launch.onclick = ui('retry').onclick = () => void open();
  ui('minimize').onclick = () => minimize(true);
  task.onclick = () => minimize(!program.hidden);
  ui('maximize').onclick = () => {
    const maximized = program.classList.toggle('maximized');
    ui('maximize').setAttribute('aria-label', maximized ? 'Restore Settings' : 'Maximize Settings');
  };
  close.onclick = () => {
    if (settings.hasChanges() && !confirm('Discard unsaved connection edits and close Settings?')) return;
    closeProgram();
  };
  ui('sound').onclick = () => {
    sound.unlock();
    sound.toggle();
  };
  document.addEventListener('click', (event) => {
    if (!desktop.hidden && event.target instanceof Element && event.target.closest('button,input')) {
      sound.unlock();
      sound.click();
    }
  });
  if (DEVELOPMENT) {
    window.resetTestCompletion = async () => {
      await setCompletion(false);
      location.reload();
    };
  }
  void enter(false);
}
