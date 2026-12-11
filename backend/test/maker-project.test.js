'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Browser scripts are ES modules but docs/ has no Node package type. Load the
// real sources (including their browser-only relative imports) on Node 20+.
const docs = path.join(__dirname, '../../docs');
const urls = new Map();
function moduleURL(filename) {
  if (!urls.has(filename)) {
    const source = readFileSync(path.join(docs, filename), 'utf8')
      .replace(/from '\.\/([a-z0-9-]+\.js)'/g, (original, dep) => `from '${moduleURL(dep)}'`);
    urls.set(filename, 'data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  }
  return urls.get(filename);
}
const projectModule = () => import(moduleURL('maker-project.js'));
const danceSettings = {name: 'Moon Walk', description: 'First\nテスト', loop: false, previewLoop: true, previewSpeed: '2'};
const movesetSettings = {name: '', description: 'Draft', fade: 0.35, runSpeed: 21};
const model = {name: 'Local Hat', attachment: 'HatAttachment', transform: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], size: [1, 0.5, 1], color: [0.2, 0.4, 0.6], shape: 'cylinder'};
const accessories = [
  {id: '1029025', name: 'Catalog hat', thumbnail: 'https://tr.rbxcdn.com/abc/150/150/Hat/Png'},
  {id: '42', name: '', thumbnail: '', model}
];
const bytesFile = (name, value, count) => new File([new Uint8Array(count).fill(value)], name);
const danceDraft = () => ({kind: 'dance', settings: danceSettings, files: {
  model: bytesFile('demo.rbxmx', 41, 32), music: bytesFile('beat.mp3', 133, 21)
}, accessories});
const movesetDraft = () => ({kind: 'moveset', settings: movesetSettings, files: {
  climb: bytesFile('climb.anim', 231, 21), walk: bytesFile('some model.rbxm', 23, 35)
}, accessories: []});

function packed(metadata, payload = []) {
  const json = Buffer.from(JSON.stringify(metadata));
  const hdr = Buffer.alloc(12);
  hdr.write('MRHPROJ\n');
  hdr.writeUInt32LE(json.length, 8);
  return new Blob([hdr, json, ...payload]);
}
const validManifest = () => ({version: 1, kind: 'dance', settings: danceSettings, files: {}, accessories: []});

test('maker drafts round trip settings, accessory references and byte-exact files in each role', async () => {
  const {encodeMakerProject: save, decodeMakerProject: open} = await projectModule();
  for (const draft of [danceDraft(), movesetDraft()]) {
    const restored = await open(save(draft), draft.kind);
    assert.deepEqual(restored.settings, draft.settings);
    assert.deepEqual(restored.accessories, draft.accessories);
    assert.deepEqual(Object.keys(restored.files).sort(), Object.keys(draft.files).sort());
    for (const [slot, file] of Object.entries(draft.files)) {
      assert.equal(restored.files[slot].name, file.name);
      assert.deepEqual(await restored.files[slot].arrayBuffer(), await file.arrayBuffer());
    }
  }
  assert.deepEqual((await open(save({...danceDraft(), files: {}}), 'dance')).files, {});
});

test('rejects malformed, incompatible, excessive or unsafe project data', async () => {
  const {encodeMakerProject: save, decodeMakerProject: open, MAX_PROJECT_BYTES} = await projectModule();
  await assert.rejects(open(new Blob(['not a project file']), 'dance'), /not a valid/i);
  await assert.rejects(open(packed({...validManifest(), version: 2}), 'dance'), /version/);
  await assert.rejects(open(packed({...validManifest(), kind: ['dance']})), /type/);
  await assert.rejects(open(save(danceDraft()), 'moveset'), /Dance Maker/);
  await assert.rejects(open(packed({...validManifest(), settings: {...danceSettings, loop: 'false'}}), 'dance'), /settings/);
  await assert.rejects(open(packed({...validManifest(), files: JSON.parse('{"__proto__":{}}')}), 'dance'), /slots/);
  await assert.rejects(open(packed({...validManifest(), files: {model: {name: '../demo.anim', size: 12}}}), 'dance'), /animation/);
  await assert.rejects(open(packed({...validManifest(), files: {model: {name: 'a.anim', size: 12}}}), 'dance'), /incomplete/);
  await assert.rejects(open(packed(validManifest(), ['a']), 'dance'), /unexpected file data/);
  await assert.rejects(open(packed({...validManifest(), accessories: [{...accessories[0], thumbnail: 'https://tr.rbxcdn.com.evil.test/preview'}]}), 'dance'), /thumbnail/);
  await assert.rejects(open(packed({...validManifest(), accessories: [{...accessories[0], id: ['1029025']}]}), 'dance'), /accessory/);
  await assert.rejects(open(packed({...validManifest(), accessories: [{...accessories[0], model: {meshScript: 'anything'}}]}), 'dance'));
  await assert.rejects(open(packed({...validManifest(), accessories: [{...accessories[1], model: {...model, attachment: 'UnknownAttachment'}}]}), 'dance'), /R6 attachment/);
  await assert.rejects(open(packed({...validManifest(), accessories: [{...accessories[1], model: {...model, color: [0, 0, 2]}}]}), 'dance'), /color/);
  await assert.rejects(open(packed({...validManifest(), accessories: Array.from({length: 9}, (_, i) => ({...accessories[0], id: String(i + 1)}))}), 'dance'), /up to 8/);
  await assert.rejects(open(packed({...validManifest(), unknown: 'x'.repeat(256 * 1024)}), 'dance'), /metadata size/);
  // Oversized project must fail before attempting to read or decode its contents.
  const mib = new Blob([new Uint8Array(1048576)]);
  const large = new Blob(Array(Math.ceil(MAX_PROJECT_BYTES / mib.size) + 1).fill(mib));
  large.slice = () => { throw Error('Must not read oversized project'); };
  await assert.rejects(open(large, 'dance'), /too large/);
  assert.throws(() => save({...movesetDraft(), files: {idle: bytesFile('idle.anim', 0, 7)}}), /idle track/);
});

function fakeMaker(kind) {
  const dance = kind === 'dance';
  const fields = new Map();
  const createElement = () => ({
    id: '', checked: false, children: [], events: [], files: [],
    append(...children) { this.children.push(...children); },
    before(el) { this.inserted = el; },
    click() { return this.dispatchEvent(new Event('click')); },
    remove() {}, setAttribute() {}, classList: {toggle() {}, add() {}, remove() {}},
    set value(value) { this._value = value; if (this.type === 'file' && !value) this.files = []; },
    get value() { return this._value ?? ''; },
    listeners: new Map(),
    addEventListener(type, cb) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(cb);
    },
    dispatchEvent(event) {
      this.events.push(event);
      let result;
      for (const listener of this.listeners.get(event.type) ?? []) result = listener(event);
      return result;
    }
  });
  const get = id => {
    if (!fields.has(id)) fields.set(id, createElement());
    return fields.get(id);
  };
  const panel = {querySelector: selector => get(selector.slice(1))};
  const form = get(dance ? 'make-form' : 'moveset-form');
  Object.assign(form, {id: dance ? 'make-form' : 'moveset-form', ownerDocument: {createElement}, querySelector: panel.querySelector, closest: () => panel});
  const prefix = dance ? 'maker' : 'moveset';
  const field = name => get(`${prefix}-${name}`);
  for (const part of dance ? ['model', 'music'] : ['files', 'idle', 'walk', 'run', 'jump', 'fall', 'climb', 'sit', 'music']) field(part).type = 'file';
  return {form, get, field, exportButton: get(dance ? 'maker-convert' : 'moveset-create')};
}

test('opening projects restores both forms through existing events and leaves state untouched on invalid open', async () => {
  const {setupMakerProject, encodeMakerProject} = await projectModule();
  const originalTransfer = global.DataTransfer;
  global.DataTransfer = class {
    constructor() { this.files = []; this.items = {add: file => this.files.push(file)}; }
  };
  try {
    for (const draft of [danceDraft(), movesetDraft()]) {
      const {form, field, get, exportButton} = fakeMaker(draft.kind);
      const dance = draft.kind === 'dance';
      let rows = [{id: '7', name: 'Old hat', thumbnail: ''}];
      if (dance) field('model').addEventListener('change', () => { field('name').value = 'Filename Autofill'; });
      else {
        field('idle').files = [bytesFile('old.anim', 0, 8)];
        field('files').files = [bytesFile('old-batch.anim', 0, 8)];
      }
      setupMakerProject({kind: draft.kind, root: form, getAccessories: () => rows, setAccessories: next => { rows = next; }});
      const [save, open, picker, status] = exportButton.inserted.children;
      assert.equal(save.type, 'button');
      assert.equal(open.type, 'button');
      async function choose(parts, filename) {
        picker.files = [new File(parts, filename)];
        await picker.dispatchEvent(new Event('change'));
      }
      await choose([encodeMakerProject(draft)], 'sample.mrhproject');
      assert.match(status.textContent, /Opened sample/);
      assert.equal(field('name').value, draft.settings.name);
      assert.equal(field('description').value, draft.settings.description);
      assert.deepEqual(rows, draft.accessories);
      for (const [slot, file] of Object.entries(draft.files)) {
        assert.equal(field(slot).files[0].name, file.name);
        assert.equal(field(slot).events[0].type, 'change');
      }
      if (dance) {
        assert.equal(field('loop').checked, false);
        assert.equal(get('dance-preview-loop').checked, true);
        assert.equal(get('dance-preview-speed').value, '2');
        await choose([encodeMakerProject({...draft, files: {}})], 'empty.mrhproject');
        assert.deepEqual(field('model').files, []);
        assert.deepEqual(field('music').files, []);
      } else {
        assert.equal(field('fade').value, '0.35');
        assert.equal(field('run-speed').events[0].type, 'input');
        assert.deepEqual(field('idle').files, []);
        assert.deepEqual(field('files').files, []);
        assert.equal(field('climb').events[0].detail.makerProjectIntermediate, true);
        assert.equal(field('walk').events[0].detail, undefined);
      }
      await choose(['broken project'], 'broken.mrhproject');
      assert.match(status.textContent, /not a valid/i);
      assert.equal(field('name').value, draft.settings.name);
      assert.deepEqual(rows, draft.accessories);
    }
  } finally {
    if (originalTransfer) global.DataTransfer = originalTransfer;
    else delete global.DataTransfer;
  }
});

test('Dance project save includes dropped animation and opening an empty draft clears the actual ZIP input', async t => {
  const {setupMakerProject, encodeMakerProject, decodeMakerProject} = await projectModule();
  const {form, get, field, exportButton} = fakeMaker('dance');
  const downloads = [];
  const blobs = [];
  form.ownerDocument.body = {append: link => downloads.push(link)};
  t.mock.method(URL, 'createObjectURL', blob => { blobs.push(blob); return 'blob:project'; });
  t.mock.method(global, 'setTimeout', () => 0);
  const events = [];
  vm.runInNewContext(readFileSync(path.join(docs, 'make.js'), 'utf8'), {
    document: {getElementById: get}, location: {hash: '#make-animation'},
    window: {addEventListener() {}, dispatchEvent: event => { events.push(event); }},
    Event, CustomEvent, DataTransfer: class {
      constructor() { this.files = []; this.items = {add: file => this.files.push(file)}; }
    }
  });
  setupMakerProject({kind: 'dance', root: form, getAccessories: () => [], setAccessories() {}});
  const [save, , picker] = exportButton.inserted.children;
  const file = bytesFile('dropped.anim', 123, 32);
  get('maker-drop').dispatchEvent({type: 'drop', preventDefault() {}, dataTransfer: {files: [file]}});
  assert.equal(get('maker-file-name').textContent, file.name);
  assert.equal(events.at(-1).detail.file, file);
  get('dance-preview-speed').value = '1';
  save.click();
  assert.match(downloads[0].download, /^dropped-project\.mrhproject$/);
  const saved = await decodeMakerProject(blobs[0], 'dance');
  assert.equal(saved.files.model.name, file.name);
  assert.deepEqual(await saved.files.model.arrayBuffer(), await file.arrayBuffer());

  const empty = encodeMakerProject({...danceDraft(), files: {}});
  picker.files = [new File([empty], 'empty.mrhproject')];
  await picker.dispatchEvent(new Event('change'));
  assert.equal(events.at(-1).detail.file, null);
  assert.equal(field('model').files.length, 0);
  await form.dispatchEvent(new Event('submit', {cancelable: true}));
  assert.match(get('maker-error').textContent, /Choose an .anim track or Roblox model/);
});
