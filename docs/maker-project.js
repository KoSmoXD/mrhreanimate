/* Local maker drafts; project files are independent of the runtime ZIP exports. */
import {cleanCatalogId, cleanThumbnail, MAX_ACCESSORIES} from './accessory-data.js';
import {validateAccessoryModel} from './accessory-model.js';
import {hasR6Attachment} from './r6-accessories.js';

const MIB = 1048576;
const MAGIC = new TextEncoder().encode('MRHPROJ\n');
const HEADER_BYTES = MAGIC.length + 4;
const VERSION = 1;
const MAX_METADATA = 256 * 1024;
export const MAX_PROJECT_BYTES = 77 * MIB; // Seven 8 MiB tracks, up to 20 MiB music, and the manifest.
const EXTENSION = '.mrhproject';
const ROLES = ['idle', 'walk', 'run', 'jump', 'fall', 'climb', 'sit'];
const SHAPES = {
  dance: {prefix: 'maker', form: 'make-form', panel: 'make-panel', submit: 'maker-convert', tracks: ['model'], musicMax: 25},
  moveset: {prefix: 'moveset', form: 'moveset-form', panel: 'moveset-panel', submit: 'moveset-create', tracks: ROLES, musicMax: 20}
};

function shapeFor(kind) {
  if (typeof kind !== 'string' || !Object.hasOwn(SHAPES, kind)) throw Error('Unknown maker project type.');
  return SHAPES[kind];
}

function plainKeys(object, allowed, message) {
  if (!object || Object.getPrototypeOf(object) !== Object.prototype || Object.keys(object).some(key => !allowed.includes(key))) {
    throw Error(message);
  }
}

function settingsFor(kind, input) {
  const dance = kind === 'dance';
  const invalid = 'Invalid maker project settings.';
  plainKeys(input, ['name', 'description', 'previewLoop', 'previewSpeed', ...(dance ? ['loop'] : ['fade', 'runSpeed'])], invalid);
  const {name, description, previewLoop, previewSpeed} = input;
  if (typeof name !== 'string' || name.length > (dance ? 80 : 64) || /[\r\n\0]/.test(name) ||
      typeof description !== 'string' || description.length > 500 || description.includes('\0') ||
      (previewLoop !== undefined && typeof previewLoop !== 'boolean') ||
      (previewSpeed !== undefined && !['0.5', '1', '2'].includes(previewSpeed))) throw Error(invalid);
  const settings = {name, description};
  if (previewLoop !== undefined) settings.previewLoop = previewLoop;
  if (previewSpeed !== undefined) settings.previewSpeed = previewSpeed;
  if (dance) {
    if (typeof input.loop !== 'boolean') throw Error(invalid);
    settings.loop = input.loop;
  } else {
    const {fade, runSpeed} = input;
    if (!Number.isFinite(fade) || fade < 0.05 || fade > 1.5 || Math.abs(fade * 20 - Math.round(fade * 20)) > 1e-8 ||
        !Number.isInteger(runSpeed) || runSpeed < 4 || runSpeed > 80) throw Error(invalid);
    Object.assign(settings, {fade, runSpeed});
  }
  return settings;
}

function rowsFor(input) {
  if (!Array.isArray(input) || input.length > MAX_ACCESSORIES) throw Error(`Projects can contain up to ${MAX_ACCESSORIES} accessories.`);
  const seen = new Set();
  return input.map(row => {
    const invalid = 'Invalid project accessory.';
    plainKeys(row, ['id', 'name', 'thumbnail', 'model'], invalid);
    const id = typeof row.id === 'string' || typeof row.id === 'number' ? cleanCatalogId(row.id) : '';
    if (!id || seen.has(id) || typeof row.name !== 'string' || row.name.length > 200 || /[\x00-\x1f\x7f]/.test(row.name)) throw Error(invalid);
    seen.add(id);
    const thumbnail = row.thumbnail === undefined || row.thumbnail === '' ? '' : cleanThumbnail(row.thumbnail);
    if (row.thumbnail !== undefined && row.thumbnail !== '' && !thumbnail) throw Error('Invalid project accessory thumbnail.');
    const clean = {id, name: row.name, thumbnail};
    if (row.model !== undefined) {
      clean.model = validateAccessoryModel(row.model);
      if (!hasR6Attachment(clean.model.attachment)) throw Error('Project accessory has no matching R6 attachment.');
    }
    return clean;
  });
}

function fileRecord(kind, slot, name, size) {
  const music = slot === 'music';
  const invalid = `Invalid project ${music ? 'music' : slot === 'model' ? 'animation' : slot + ' track'} file.`;
  if (typeof name !== 'string' || !name.length || name.length > 255 || /[\\/:*?"<>|\x00-\x1f\x7f]/.test(name)) throw Error(invalid);
  const extension = name.split('.').at(-1).toLowerCase();
  const raw = extension === 'rbxm' || extension === 'rbxmx';
  if (!(name.lastIndexOf('.') > 0) || (music ? extension !== 'mp3' : !raw && extension !== 'anim')) throw Error(invalid);
  const max = (music ? shapeFor(kind).musicMax : raw ? 4 : 8) * MIB;
  if (!Number.isSafeInteger(size) || size < (music ? 0 : raw ? 32 : 8) || size > max) throw Error(invalid);
  return {name, size};
}

// v1: fixed magic, little-endian uint32 metadata length, then UTF-8 JSON with
// version, maker kind, settings, accessories and per-slot file names/sizes.
// Payloads are raw bytes in maker slot order, with music last; no archive paths.
export function encodeMakerProject({kind, settings, files, accessories}) {
  const slots = [...shapeFor(kind).tracks, 'music'];
  plainKeys(files, slots, 'Invalid project file slots.');
  const records = {};
  const payloads = [];
  let payloadBytes = 0;
  for (const slot of slots) {
    if (!Object.hasOwn(files, slot)) continue;
    const file = files[slot];
    if (!(file instanceof Blob)) throw Error('Invalid project file data.');
    records[slot] = fileRecord(kind, slot, file.name, file.size);
    payloads.push(file);
    payloadBytes += file.size;
  }
  const metadata = new TextEncoder().encode(JSON.stringify({version: VERSION, kind, settings: settingsFor(kind, settings), files: records, accessories: rowsFor(accessories)}));
  if (metadata.length > MAX_METADATA || HEADER_BYTES + metadata.length + payloadBytes > MAX_PROJECT_BYTES) throw Error('Project is too large to save.');
  const header = new Uint8Array(HEADER_BYTES);
  header.set(MAGIC);
  new DataView(header.buffer).setUint32(MAGIC.length, metadata.length, true);
  return new Blob([header, metadata, ...payloads], {type: 'application/octet-stream'});
}

export async function decodeMakerProject(blob, expectedKind) {
  if (!(blob instanceof Blob) || blob.size < HEADER_BYTES) throw Error('Not a valid maker project file.');
  if (blob.size > MAX_PROJECT_BYTES) throw Error('Project is too large to open.');
  const header = await blob.slice(0, HEADER_BYTES).arrayBuffer();
  const magic = new Uint8Array(header, 0, MAGIC.length);
  if (MAGIC.some((byte, position) => byte !== magic[position])) throw Error('Not a valid maker project file.');
  const metadataLength = new DataView(header).getUint32(MAGIC.length, true);
  let offset = HEADER_BYTES + metadataLength;
  if (metadataLength > MAX_METADATA || offset > blob.size) throw Error('Invalid maker project metadata size.');
  let input;
  try {
    input = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(await blob.slice(HEADER_BYTES, offset).arrayBuffer()));
  } catch {
    throw Error('Invalid maker project metadata.');
  }
  plainKeys(input, ['version', 'kind', 'settings', 'files', 'accessories'], 'Invalid maker project metadata.');
  if (input.version !== VERSION) throw Error('This maker project version is not supported.');
  const shape = shapeFor(input.kind);
  if (expectedKind && input.kind !== expectedKind) throw Error(`This project belongs in the ${input.kind === 'dance' ? 'Dance' : 'Moveset'} Maker.`);
  const settings = settingsFor(input.kind, input.settings);
  const accessories = rowsFor(input.accessories);
  const slots = [...shape.tracks, 'music'];
  plainKeys(input.files, slots, 'Invalid project file slots.');
  const files = {};
  for (const slot of slots) {
    if (!Object.hasOwn(input.files, slot)) continue;
    const record = input.files[slot];
    plainKeys(record, ['name', 'size'], 'Invalid project file record.');
    const {name, size} = fileRecord(input.kind, slot, record.name, record.size);
    const end = offset + size;
    if (end > blob.size) throw Error('Project file data is incomplete.');
    files[slot] = new File([blob.slice(offset, end)], name, {type: slot === 'music' ? 'audio/mpeg' : 'application/octet-stream'});
    offset = end;
  }
  if (offset !== blob.size) throw Error('Project contains unexpected file data.');
  return {kind: input.kind, settings, files, accessories};
}

export function setupMakerProject({kind, root, getAccessories, setAccessories}) {
  const shape = shapeFor(kind);
  const form = root.id === shape.form ? root : root.querySelector(`#${shape.form}`);
  if (!form) throw Error('Maker project form not found.');
  const panel = form.closest(`#${shape.panel}`) || root;
  const doc = form.ownerDocument;
  const get = part => form.querySelector(`#${shape.prefix}-${part}`);
  const preview = part => panel.querySelector(`#${kind}-preview-${part}`);
  const fields = {name: get('name'), description: get('description')};
  if (kind === 'dance') fields.loop = get('loop');
  else Object.assign(fields, {fade: get('fade'), runSpeed: get('run-speed')});
  const slots = [...shape.tracks, 'music'];
  const inputs = slots.map(get);
  const zip = form.querySelector(`#${shape.submit}`);
  const toolbar = doc.createElement('div');
  toolbar.className = 'maker-project-tools';
  function action(label) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'action';
    button.textContent = label;
    return button;
  }
  const save = action('Save Project'), open = action('Open Project');
  const picker = doc.createElement('input');
  picker.type = 'file';
  picker.accept = EXTENSION;
  picker.hidden = true;
  const status = doc.createElement('p');
  status.className = 'make-note';
  status.setAttribute('role', 'status');
  toolbar.append(save, open, picker, status);
  zip.before(toolbar);
  function notice(message, error = false) {
    status.textContent = message;
    status.classList.toggle('form-error', error);
  }
  notice('Project files keep an editable draft on this device. ZIP exports are separate.');

  function settingsSnapshot() {
    const settings = {name: fields.name.value, description: fields.description.value};
    if (fields.loop) settings.loop = fields.loop.checked;
    else Object.assign(settings, {fade: Number(fields.fade.value), runSpeed: Number(fields.runSpeed.value)});
    if (preview('loop')) settings.previewLoop = preview('loop').checked;
    if (preview('speed')) settings.previewSpeed = preview('speed').value;
    return settings;
  }
  function apply({settings, files, accessories}) {
    // Prepare everything first, so an invalid file or an unavailable browser
    // API cannot leave the form partially overwritten.
    const transfers = slots.map(slot => {
      if (!files[slot]) return null;
      if (typeof DataTransfer !== 'function') throw Error('This browser cannot restore project file inputs.');
      const transfer = new DataTransfer();
      transfer.items.add(files[slot]);
      return transfer.files;
    });
    for (const [index, input] of inputs.entries()) {
      if (transfers[index]) input.files = transfers[index];
      else input.value = '';
    }
    if (kind === 'moveset') {
      get('files').value = '';
      const preferred = shape.tracks.findIndex(slot => files[slot]);
      const finalTrack = preferred < 0 ? 0 : preferred;
      // All role listeners still update their controls; the preview handles the
      // final role only, rather than converting every raw track on project open.
      shape.tracks.forEach((slot, index) => {
        if (index !== finalTrack) inputs[index].dispatchEvent(new CustomEvent('change', {
          bubbles: true, detail: {makerProjectIntermediate: true}
        }));
      });
      inputs[finalTrack].dispatchEvent(new Event('change', {bubbles: true}));
    } else {
      inputs[0].dispatchEvent(new Event('change', {bubbles: true}));
    }
    inputs.at(-1).dispatchEvent(new Event('change', {bubbles: true}));
    // Restore the exact name after Dance's existing filename autofill handler.
    fields.name.value = settings.name;
    fields.description.value = settings.description;
    if (fields.loop) {
      fields.loop.checked = settings.loop;
      fields.loop.dispatchEvent(new Event('change', {bubbles: true}));
    } else {
      for (const key of ['fade', 'runSpeed']) {
        fields[key].value = String(settings[key]);
        fields[key].dispatchEvent(new Event('input', {bubbles: true}));
      }
    }
    if (preview('loop')) preview('loop').checked = settings.previewLoop ?? settings.loop ?? true;
    if (preview('speed')) {
      preview('speed').value = settings.previewSpeed ?? '1';
      preview('speed').dispatchEvent(new Event('change', {bubbles: true}));
    }
    setAccessories(accessories);
  }
  save.addEventListener('click', () => {
    try {
      const files = {};
      slots.forEach((slot, index) => {
        const file = inputs[index].files?.[0];
        if (file) files[slot] = file;
      });
      const project = encodeMakerProject({kind, settings: settingsSnapshot(), files, accessories: getAccessories()});
      const name = fields.name.value.trim().replace(/[^a-zA-Z0-9._ -]+/g, '_').replace(/^[. ]+|[. ]+$/g, '').slice(0, 80);
      const filename = `${name || kind}-project${EXTENSION}`;
      const url = URL.createObjectURL(project);
      const link = doc.createElement('a');
      link.href = url;
      link.download = filename;
      doc.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 15000);
      notice(`Project saved as ${filename}.`);
    } catch (error) {
      notice(error.message || 'Unable to save the project.', true);
    }
  });
  open.addEventListener('click', () => picker.click());
  picker.addEventListener('change', async () => {
    const file = picker.files?.[0];
    picker.value = '';
    if (!file || open.disabled) return;
    save.disabled = open.disabled = true;
    try {
      const project = await decodeMakerProject(file, kind);
      apply(project);
      notice(`Opened ${file.name}.`);
    } catch (error) {
      notice(error.message || 'Unable to open the project.', true);
    } finally {
      save.disabled = open.disabled = false;
    }
  });
}
