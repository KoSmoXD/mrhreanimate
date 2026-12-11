import {cleanCatalogId, cleanThumbnail, MAX_ACCESSORIES} from './accessory-data.js';
import {parseAccessoryModel, validateAccessoryModel} from './accessory-model.js';
import {hasR6Attachment} from './r6-accessories.js';

export function setupAccessories({root, kind, showModels}) {
  const panel = document.createElement('section');
  panel.className = 'maker-accessories';
  panel.setAttribute('aria-labelledby', `${kind}-accessory-heading`);
  panel.innerHTML = `
    <h3 id="${kind}-accessory-heading">Preview accessories</h3>
    <p class="make-note">Use a numeric Roblox catalog accessory ID. Roblox thumbnails are a reference; supported local models can attach to the R6 preview. Accessories are not included in the exported ZIP.</p>
    <label for="${kind}-accessory-id">Catalog accessory ID</label>
    <div class="maker-accessory-actions">
      <input id="${kind}-accessory-id" type="text" inputmode="numeric" autocomplete="off" maxlength="16" placeholder="e.g. 1029025">
      <button type="button" class="action" data-lookup>Preview ID</button>
    </div>
    <p class="make-note" data-status role="status"></p>
    <div class="maker-accessory-card" data-candidate hidden>
      <img alt="Roblox catalog thumbnail" referrerpolicy="no-referrer" hidden>
      <div>
        <p data-label></p><p class="make-note" data-model-status></p>
        <div data-confirm hidden>
          <strong>Is this the right model?</strong>
          <div class="maker-accessory-actions">
            <button type="button" class="primary action" data-yes aria-keyshortcuts="Y">Yes (Y)</button>
            <button type="button" class="action" data-no aria-keyshortcuts="N">No (N)</button>
          </div>
        </div>
        <div class="maker-accessory-actions">
          <button type="button" class="action" data-fallback>Load from .rbxm</button>
          <button type="button" class="action" data-cancel>Cancel</button>
        </div>
      </div>
    </div>
    <input type="file" accept=".rbxm" hidden>
    <ul class="maker-accessory-list" data-list></ul>`;
  root.append(panel);
  const get = selector => panel.querySelector(selector);
  const input = get('input[type=text]'), file = get('input[type=file]'), lookup = get('[data-lookup]');
  const card = get('[data-candidate]'), image = get('img'), prompt = get('[data-confirm]');
  const label = get('[data-label]'), modelStatus = get('[data-model-status]'), list = get('[data-list]');
  const yes = get('[data-yes]'), fallback = get('[data-fallback]');
  let rows = [], pending = null, controller = null, modelRequest = 0;

  function status(text) { get('[data-status]').textContent = text; }
  function displayModels() {
    const models = rows.filter(row => row.id !== pending?.id || !pending.model).flatMap(row => row.model ? [row.model] : []);
    if (pending?.model) models.push(pending.model);
    showModels(models);
  }
  function renderRows() {
    list.replaceChildren(...rows.map(row => {
      const li = document.createElement('li'), title = document.createElement('span');
      title.textContent = `${row.name || 'Accessory'} (#${row.id}) · ${row.model ? 'R6 model' : row.thumbnail ? 'Catalog preview only' : 'Preview unavailable'}`;
      li.append(title);
      const actions = document.createElement('div'); actions.className = 'maker-accessory-actions';
      for (const [text, click] of [['Load from .rbxm', () => {start({...row, model: undefined}); file.click();}],
                                  ['Remove', () => { if (pending?.id === row.id) clearCandidate(); rows = rows.filter(item => item !== row); renderRows(); displayModels(); status(`Removed #${row.id}.`); }]]) {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'action'; button.textContent = text;
        button.setAttribute('aria-label', `${text} for catalog ID ${row.id}`); button.onclick = click; actions.append(button);
      }
      li.append(actions); return li;
    }));
  }
  function clearCandidate() {
    controller?.abort(); controller = null; modelRequest++; pending = null;
    card.hidden = true; prompt.hidden = true; image.removeAttribute('src'); image.hidden = true;
    file.value = ''; fallback.disabled = false; lookup.disabled = false; displayModels();
  }
  function start(row) {
    clearCandidate(); pending = row; card.hidden = false;
    label.textContent = `${row.name || 'Accessory'} (#${row.id})`;
    modelStatus.textContent = 'Load a compatible local model to preview it on the R6 rig.';
  }
  function ask() {
    prompt.hidden = false;
    if (panel.contains(document.activeElement) || document.activeElement === document.body) yes.focus({preventScroll:true});
  }
  function showThumbnail(url) {
    image.onload = () => {
      if (!pending || pending.thumbnail !== url) return;
      image.hidden = false;
      if (!pending.model && !fallback.disabled) ask();
    };
    image.onerror = () => {
      if (!pending || pending.thumbnail !== url) return;
      image.hidden = true;
      if (!pending.model) modelStatus.textContent = 'The Roblox thumbnail could not load. Try a local .rbxm instead.';
    };
    image.src = url;
  }
  async function lookupID() {
    const id = cleanCatalogId(input.value);
    if (!id) { status('Enter a valid numeric Roblox catalog accessory ID.'); return; }
    if (rows.some(row => row.id === id)) { status(`Accessory #${id} is already in this project.`); return; }
    if (rows.length >= MAX_ACCESSORIES) { status(`Remove an accessory before adding more (limit ${MAX_ACCESSORIES}).`); return; }
    start({id, name: '', thumbnail: ''});
    const candidate = pending;
    controller = new AbortController(); lookup.disabled = true;
    status(`Looking up #${id}…`);
    try {
      const res = await fetch('/api/accessories/' + id, {signal: controller.signal, credentials: 'same-origin'});
      const data = await res.json().catch(() => ({}));
      if (pending !== candidate) return;
      if (!res.ok) throw Error(data.error || 'Roblox lookup is unavailable.');
      const name = typeof data.name === 'string' ? data.name.slice(0, 120) : '';
      const thumbnail = cleanThumbnail(data.thumbnail);
      if (cleanCatalogId(data.id) !== id || !name) throw Error('Roblox returned an unexpected catalog item.');
      Object.assign(candidate, {name, thumbnail});
      label.textContent = `${name} (#${id})`;
      if (!candidate.model) modelStatus.textContent = thumbnail ? 'Roblox catalog thumbnail only. Load a local .rbxm to see a compatible model on the rig.' : 'Roblox has no thumbnail for this item. Try a local .rbxm.';
      if (thumbnail) showThumbnail(thumbnail);
      status('');
    } catch (error) {
      if (pending === candidate && error.name !== 'AbortError') status(error.message + ' You can try a local .rbxm for this ID.');
    } finally { if (pending === candidate) {lookup.disabled = false; controller = null;} }
  }
  function respond(accept) {
    if (!pending || prompt.hidden) return;
    const row = pending;
    if (accept) {
      const at = rows.findIndex(item => item.id === row.id);
      if (at === -1) rows.push(row); else rows.splice(at, 1, row);
      if (input.value.trim() === row.id) input.value = '';
    }
    clearCandidate(); renderRows(); input.focus();
    status(accept ? `Saved #${row.id} to this draft.` : `Preview rejected for #${row.id}. Previous accessories were not changed.`);
  }
  lookup.onclick = lookupID;
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') {event.preventDefault(); if (!event.repeat && !lookup.disabled) lookupID();}
  });
  fallback.onclick = () => file.click();
  get('[data-cancel]').onclick = () => {clearCandidate(); input.focus(); status('Accessory preview cancelled.');};
  yes.onclick = () => respond(true);
  get('[data-no]').onclick = () => respond(false);
  document.addEventListener('keydown', event => {
    if (!pending || prompt.hidden || root.closest('[hidden]') || event.target.closest?.('input, textarea, select, [contenteditable]') ||
        event.repeat || event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented) return;
    const key = event.key.toLowerCase();
    if (key === 'y' || key === 'n') {event.preventDefault(); respond(key === 'y');}
  });
  file.onchange = async () => {
    const selected = file.files?.[0], candidate = pending;
    if (!selected || !candidate) return;
    const request = ++modelRequest; file.value = ''; fallback.disabled = true; prompt.hidden = true;
    status(`Reading ${selected.name} locally…`);
    try {
      const model = validateAccessoryModel(await parseAccessoryModel(selected));
      if (!hasR6Attachment(model.attachment)) throw Error(`The bundled R6 rig does not have a ${model.attachment} anchor.`);
      if (pending !== candidate || request !== modelRequest) return;
      candidate.model = model;
      displayModels();
      modelStatus.textContent = `On the R6 rig: ${model.name}. This local model will be linked to #${candidate.id}.`;
      ask();
      status('');
    } catch (error) {
      if (pending === candidate && request === modelRequest) {
        status(error.message);
        if (candidate.model || !image.hidden) prompt.hidden = false;
      }
    } finally { if (pending === candidate && request === modelRequest) fallback.disabled = false; }
  };
  return {
    getAccessories: () => rows,
    setAccessories(restored) {
      clearCandidate(); rows = restored;
      input.value = ''; status(''); renderRows(); displayModels();
    },
  };
}
