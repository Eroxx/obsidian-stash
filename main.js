'use strict';
const { Plugin, ItemView, Notice, Menu, Modal, PluginSettingTab, Setting, setIcon, FuzzySuggestModal } = require('obsidian');

function fmHasTag(fm, tag) {
  if (!fm) return false;
  let t = fm.tags; if (!t) return false;
  if (typeof t === 'string') t = t.split(/[,\s]+/);
  return Array.isArray(t) && t.map(x => String(x).replace(/^#/, '')).includes(tag);
}

const VIEW_TYPE = 'stash-view';
const DATA_PATH = '_05 Donkey Work/_System/Robot Folders/Stash/links.json';
const NO_CAT = 'No Category';

function domainOf(u) { try { return new URL(u).host.replace(/^www\./, ''); } catch (e) { return ''; } }
function openExternal(url) { try { window.open(url, '_blank'); } catch (e) { const a = document.createElement('a'); a.href = url; a.target = '_blank'; a.click(); } }
function hashHue(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h % 360; }
function newId() { return Math.random().toString(36).slice(2, 14); }

// One-field text prompt (tags / new folder), works on mobile.
class TextPromptModal extends Modal {
  constructor(app, title, initial, onSubmit) { super(app); this.title = title; this.initial = initial || ''; this.onSubmit = onSubmit; }
  onOpen() {
    const { contentEl } = this;
    contentEl.createEl('h3', { text: this.title });
    const inp = contentEl.createEl('input', { type: 'text', cls: 'stash-modal-input' });
    inp.value = this.initial;
    setTimeout(() => inp.focus(), 30);
    const submit = () => { this.close(); this.onSubmit((inp.value || '').trim()); };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    const row = contentEl.createDiv({ cls: 'stash-modal-btns' });
    row.createEl('button', { text: 'OK', cls: 'mod-cta' }).onclick = submit;
    row.createEl('button', { text: 'Cancel' }).onclick = () => this.close();
  }
  onClose() { this.contentEl.empty(); }
}

// Two-field add-link modal (capture a link straight from the phone).
class AddLinkModal extends Modal {
  constructor(app, onSubmit) { super(app); this.onSubmit = onSubmit; }
  onOpen() {
    const { contentEl } = this;
    contentEl.createEl('h3', { text: 'Add link' });
    const url = contentEl.createEl('input', { type: 'text', cls: 'stash-modal-input' }); url.placeholder = 'URL';
    const title = contentEl.createEl('input', { type: 'text', cls: 'stash-modal-input' }); title.placeholder = 'Title (optional)';
    setTimeout(() => url.focus(), 30);
    const submit = () => {
      let u = (url.value || '').trim(); if (!u) { this.close(); return; }
      if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
      this.close(); this.onSubmit(u, (title.value || '').trim());
    };
    url.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); title.focus(); } });
    title.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    const row = contentEl.createDiv({ cls: 'stash-modal-btns' });
    row.createEl('button', { text: 'Add', cls: 'mod-cta' }).onclick = submit;
    row.createEl('button', { text: 'Cancel' }).onclick = () => this.close();
  }
  onClose() { this.contentEl.empty(); }
}

// Fuzzy picker over personalproject + ccibase notes, for "Send to project".
class ProjectSuggestModal extends FuzzySuggestModal {
  constructor(app, files, onChoose) {
    super(app); this.files = files; this.onChoose = onChoose;
    this.setPlaceholder('Send link to a project…');
  }
  getItems() { return this.files; }
  getItemText(f) {
    const fm = this.app.metadataCache.getFileCache(f) && this.app.metadataCache.getFileCache(f).frontmatter;
    const kind = fmHasTag(fm, 'ccibase') ? 'CCI' : 'Personal';
    return f.basename + '  ·  ' + kind;
  }
  onChooseItem(f) { this.onChoose(f); }
}

class StashView extends ItemView {
  constructor(leaf, plugin) { super(leaf); this.plugin = plugin; this.query = ''; this.folder = null; this.sort = 'recent'; }
  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return 'Stash'; }
  getIcon() { return 'bookmark'; }
  async onOpen() { await this.plugin.loadStore(); this.render(); }
  async onClose() {}

  data() { return this.plugin.data; }
  async mutate(fn) { fn(this.plugin.data); await this.plugin.saveStore(); this.render(); }
  findLink(d, l) { return (d.links || []).find(z => (l.id && z.id === l.id) || z.url === l.url); }

  allFolders() {
    const s = new Set();
    (this.data().categories || []).forEach(x => { if (x && x !== NO_CAT) s.add(x); });
    (this.data().links || []).forEach(l => { if (l.category && l.category !== NO_CAT) s.add(l.category); });
    return [...s].sort((a, b) => a.localeCompare(b));
  }

  filteredLinks() {
    let ls = (this.data().links || []).slice();
    if (this.folder) {
      if (this.folder === NO_CAT) ls = ls.filter(l => !l.category || l.category === NO_CAT);
      else ls = ls.filter(l => (l.category || '') === this.folder);
    }
    const q = (this.query || '').trim().toLowerCase();
    if (q) {
      const toks = q.split(/\s+/).filter(Boolean);
      const SC = { unseen: l => !l.seen, seen: l => !!l.seen, pinned: l => !!l.pinned, clipped: l => !!l.clipped, untagged: l => !(l.tags && l.tags.length) };
      const preds = [], words = [], tags = [];
      toks.forEach(t => { if (SC[t]) preds.push(SC[t]); else if (t[0] === '#' && t.length > 1) tags.push(t.slice(1)); else words.push(t); });
      ls = ls.filter(l => {
        if (!preds.every(p => p(l))) return false;
        if (tags.length) { const tg = (l.tags || []).map(x => x.toLowerCase()); if (!tags.every(w => tg.some(x => x.includes(w)))) return false; }
        if (words.length) { const hay = ((l.title || '') + ' ' + (l.url || '') + ' ' + (l.category || '')).toLowerCase(); if (!words.every(w => hay.includes(w))) return false; }
        return true;
      });
    }
    const pinned = l => !!l.pinned;
    ls.sort((a, b) => {
      if (pinned(a) !== pinned(b)) return pinned(a) ? -1 : 1;
      if (this.sort === 'az') return (a.title || a.url).localeCompare(b.title || b.url);
      if (this.sort === 'unseen' && !!a.seen !== !!b.seen) return a.seen ? 1 : -1;
      return (b.added || '') > (a.added || '') ? 1 : -1;
    });
    return ls;
  }

  sortLabel() { return ({ recent: 'Recent', unseen: 'Unseen first', az: 'A–Z' })[this.sort] || 'Recent'; }
  cycleSort() { const o = ['recent', 'unseen', 'az']; this.sort = o[(o.indexOf(this.sort) + 1) % o.length]; this.render(); }

  addLink(url, title) {
    this.mutate(d => {
      d.links = d.links || [];
      const ex = d.links.find(l => l.url === url);
      const now = new Date().toISOString();
      if (ex) { ex.added = now; if (title) ex.title = title; }
      else d.links.unshift({ id: newId(), url, title: title || '', category: NO_CAT, seen: false, pinned: false, tags: [], added: now });
    });
    new Notice('Added to Stash');
  }

  render() {
    const c = this.contentEl; c.empty(); c.addClass('stash-view');
    const head = c.createDiv({ cls: 'stash-head' });

    const srow = head.createDiv({ cls: 'stash-searchrow' });
    const searchWrap = srow.createDiv({ cls: 'stash-searchwrap' });
    setIcon(searchWrap.createSpan({ cls: 'stash-searchicon' }), 'search');
    const search = searchWrap.createEl('input', { cls: 'stash-search', type: 'text' });
    search.placeholder = 'Search links'; search.value = this.query;
    search.addEventListener('input', () => { this.query = search.value; this.renderList(); this.syncClear(); });
    const clear = searchWrap.createSpan({ cls: 'stash-searchclear' + (this.query ? '' : ' hidden') }); setIcon(clear, 'x');
    clear.onclick = () => { this.query = ''; this.render(); };
    this._clearEl = clear; this._searchEl = search;
    const add = srow.createEl('button', { cls: 'stash-add' }); setIcon(add, 'plus'); add.setAttr('aria-label', 'Add link');
    add.onclick = () => new AddLinkModal(this.app, (u, t) => this.addLink(u, t)).open();

    const links = this.data().links || [];
    const chips = head.createDiv({ cls: 'stash-chips' });
    const mkChip = (label, val, count) => {
      const b = chips.createEl('button', { cls: 'stash-chip' + (this.folder === val ? ' on' : '') });
      b.createSpan({ text: label });
      if (count != null) b.createSpan({ cls: 'stash-chipcount', text: String(count) });
      b.onclick = () => { this.folder = (this.folder === val ? null : val); this.render(); };
    };
    mkChip('All', null, links.length);
    const noc = links.filter(l => !l.category || l.category === NO_CAT).length;
    if (noc) mkChip(NO_CAT, NO_CAT, noc);
    this.allFolders().forEach(cat => mkChip(cat, cat, links.filter(l => (l.category || '') === cat).length));

    const bar = head.createDiv({ cls: 'stash-toolbar' });
    bar.createSpan({ cls: 'stash-count' });
    const seg = bar.createDiv({ cls: 'stash-seg' });
    [['recent', 'Recent'], ['unseen', 'Unseen'], ['az', 'A–Z']].forEach(([k, label]) => {
      const b = seg.createEl('button', { cls: 'stash-seg-btn' + (this.sort === k ? ' on' : ''), text: label });
      b.onclick = () => { if (this.sort !== k) { this.sort = k; this.render(); } };
    });

    this.listEl = c.createDiv({ cls: 'stash-list' });
    this.renderList();
  }

  syncClear() { if (this._clearEl) this._clearEl.toggleClass('hidden', !this.query); }

  renderList() {
    const el = this.listEl; if (!el) return; el.empty();
    // keep the count in sync with the active search without a full re-render
    const countEl = this.contentEl.querySelector('.stash-count');
    const ls = this.filteredLinks();
    if (countEl) countEl.textContent = ls.length + (ls.length === 1 ? ' link' : ' links');
    if (!ls.length) {
      const e = el.createDiv({ cls: 'stash-empty' });
      const ic = e.createDiv({ cls: 'stash-empty-ic' }); setIcon(ic, this.query ? 'search-x' : 'bookmark');
      e.createDiv({ text: this.query ? 'No matches.' : 'Nothing here yet.' });
      return;
    }
    ls.forEach(l => {
      const row = el.createDiv({ cls: 'stash-row' + (l.seen ? ' is-seen' : '') + (l.pinned ? ' is-pinned' : '') });
      const main = row.createDiv({ cls: 'stash-main' });
      const dom = domainOf(l.url);
      const av = main.createDiv({ cls: 'stash-av' });
      av.style.setProperty('--h', String(hashHue(dom)));
      av.createSpan({ cls: 'stash-mono', text: (dom[0] || '•').toUpperCase() });
      if (dom) {
        const img = av.createEl('img', { cls: 'stash-fav' });
        img.src = 'https://icons.duckduckgo.com/ip3/' + dom + '.ico';
        img.onload = () => av.addClass('has-fav');
        img.onerror = () => img.remove();
      }
      const body = main.createDiv({ cls: 'stash-body' });
      body.createDiv({ cls: 'stash-title', text: l.title || l.url });
      const bits = [dom];
      if (l.category && l.category !== NO_CAT) bits.push(l.category);
      if (l.tags && l.tags.length) bits.push(l.tags.map(x => '#' + x).join(' '));
      body.createDiv({ cls: 'stash-meta', text: bits.filter(Boolean).join('  ·  ') });
      main.onclick = () => openExternal(l.url);

      const acts = row.createDiv({ cls: 'stash-actions' });
      const seen = acts.createEl('button', { cls: 'stash-act seen' + (l.seen ? ' on' : '') });
      setIcon(seen, l.seen ? 'check-circle-2' : 'circle'); seen.setAttr('aria-label', l.seen ? 'Mark unseen' : 'Mark seen');
      seen.onclick = (e) => { e.stopPropagation(); this.mutate(d => { const x = this.findLink(d, l); if (x) x.seen = !x.seen; }); };
      const pin = acts.createEl('button', { cls: 'stash-act pin' + (l.pinned ? ' on' : '') });
      setIcon(pin, 'star'); pin.setAttr('aria-label', l.pinned ? 'Unpin' : 'Pin');
      pin.onclick = (e) => { e.stopPropagation(); this.mutate(d => { const x = this.findLink(d, l); if (x) x.pinned = !x.pinned; }); };
      const more = acts.createEl('button', { cls: 'stash-act more' });
      setIcon(more, 'more-vertical'); more.setAttr('aria-label', 'More');
      more.onclick = (e) => { e.stopPropagation(); this.openMenu(e, l); };
    });
  }

  openMenu(e, l) {
    const m = new Menu();
    m.addItem(i => i.setTitle('Open').setIcon('external-link').onClick(() => openExternal(l.url)));
    m.addItem(i => i.setTitle('Move to folder…').setIcon('folder').onClick(() => this.moveMenu(e, l)));
    m.addItem(i => i.setTitle('Tags…').setIcon('tag').onClick(() => this.editTags(l)));
    m.addItem(i => i.setTitle('New task from link…').setIcon('folder-symlink').onClick(() => this.sendToProject(l)));
    m.addSeparator();
    m.addItem(i => i.setTitle('Delete').setIcon('trash').onClick(() => this.mutate(d => { d.links = (d.links || []).filter(z => !((l.id && z.id === l.id) || z.url === l.url)); })));
    m.showAtMouseEvent(e);
  }

  // Create a NEW personal-project / CCI note (a "task") seeded from this link, via the
  // Capture plugin: Eric picks pursuit, dates, scope, etc.; title is prefilled from the
  // link and the link is embedded so the note ties back to Stash / the web page.
  sendToProject(l) {
    const capture = this.app.plugins && this.app.plugins.plugins && this.app.plugins.plugins['capture'];
    if (capture && typeof capture.openCaptureWithSeed === 'function') {
      capture.openCaptureWithSeed({ title: (l.title || l.url || ''), url: l.url });
    } else {
      new Notice('Stash: Capture plugin not available — enable it to create tasks from links.');
    }
  }

  moveMenu(e, l) {
    const m = new Menu();
    const set = (cat) => this.mutate(d => {
      const x = this.findLink(d, l); if (x) x.category = cat;
      if (cat !== NO_CAT) { d.categories = d.categories || []; if (!d.categories.includes(cat)) d.categories.push(cat); }
    });
    m.addItem(i => i.setTitle(NO_CAT).onClick(() => set(NO_CAT)));
    this.allFolders().forEach(cat => m.addItem(i => i.setTitle(cat).setChecked((l.category || '') === cat).onClick(() => set(cat))));
    m.addSeparator();
    m.addItem(i => i.setTitle('New folder…').setIcon('plus').onClick(() => new TextPromptModal(this.app, 'New folder (use / to nest)', '', v => { if (v) set(v); }).open()));
    m.showAtMouseEvent(e);
  }

  editTags(l) {
    new TextPromptModal(this.app, 'Tags (space-separated)', (l.tags || []).join(' '), v => {
      const tags = v.split(/[\s,]+/).map(s => s.replace(/^#/, '').trim()).filter(Boolean);
      this.mutate(d => { const x = this.findLink(d, l); if (x) x.tags = tags; });
    }).open();
  }
}

module.exports = class StashPlugin extends Plugin {
  async onload() {
    // NOTE: do NOT name plugin methods load() / save() — Component.load() is the lifecycle
    // method Obsidian calls to invoke onload(); overriding it silently stops the plugin loading.
    this.data = { categories: [], links: [] };
    await this.loadStore();
    this.registerView(VIEW_TYPE, leaf => new StashView(leaf, this));
    this.addRibbonIcon('bookmark', 'Stash', () => this.activate());
    this.addCommand({ id: 'open-stash', name: 'Open Stash', callback: () => this.activate() });
    this.addSettingTab(new StashSettingTab(this.app, this));
    const reload = (f) => { if (f && f.path === DATA_PATH && !this._selfWrite) { this.loadStore().then(() => this.refreshViews()); } };
    this.registerEvent(this.app.vault.on('modify', reload));
    this.registerEvent(this.app.vault.on('create', reload));
  }

  onunload() {}

  async loadStore() {
    try {
      const adp = this.app.vault.adapter;
      if (await adp.exists(DATA_PATH)) { this.data = JSON.parse(await adp.read(DATA_PATH)); }
    } catch (e) { console.error('Stash: load failed', e); }
    if (!this.data) this.data = {};
    if (!Array.isArray(this.data.links)) this.data.links = [];
    if (!Array.isArray(this.data.categories)) this.data.categories = [];
  }

  async saveStore() {
    try {
      this._selfWrite = true;
      await this.app.vault.adapter.write(DATA_PATH, JSON.stringify(this.data, null, 2));
      setTimeout(() => { this._selfWrite = false; }, 1200);
    } catch (e) { new Notice('Stash: save failed'); console.error(e); this._selfWrite = false; }
  }

  refreshViews() { this.app.workspace.getLeavesOfType(VIEW_TYPE).forEach(leaf => { if (leaf.view && leaf.view.render) leaf.view.render(); }); }

  projectFiles() {
    return this.app.vault.getMarkdownFiles().filter(f => {
      const c = this.app.metadataCache.getFileCache(f);
      const fm = c && c.frontmatter;
      return fmHasTag(fm, 'personalproject') || fmHasTag(fm, 'ccibase');
    }).sort((a, b) => a.basename.localeCompare(b.basename));
  }

  async appendLinkToNote(file, l) {
    const title = (l.title || l.url).replace(/[\[\]]/g, '');
    const line = '- [' + title + '](' + l.url + ')';
    const content = await this.app.vault.read(file);
    const heading = '## Links';
    let out;
    if (content.includes(heading)) {
      const idx = content.indexOf(heading);
      const nl = content.indexOf('\n', idx);
      const at = nl === -1 ? content.length : nl + 1;
      out = content.slice(0, at) + line + '\n' + content.slice(at);
    } else {
      out = content.replace(/\s*$/, '') + '\n\n' + heading + '\n' + line + '\n';
    }
    await this.app.vault.modify(file, out);
  }

  async activate() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) { leaf = workspace.getLeaf(true); await leaf.setViewState({ type: VIEW_TYPE, active: true }); }
    workspace.revealLeaf(leaf);
  }
};

class StashSettingTab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    const { containerEl } = this; containerEl.empty();
    containerEl.createEl('h3', { text: 'Stash' });
    containerEl.createEl('p', { text: 'Browse and organize your saved links from inside Obsidian, on desktop and mobile. Reads and writes the same links the Mac Stash app uses (stored in the vault), so edits sync everywhere through Obsidian Sync.' });
    new Setting(containerEl).setName('Open Stash').setDesc('Open the Stash view.').addButton(b => b.setButtonText('Open').setCta().onClick(() => this.plugin.activate()));
    containerEl.createEl('p', { cls: 'setting-item-description', text: 'Data file: ' + DATA_PATH });
  }
}
