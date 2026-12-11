'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const modulePromise = import('../../docs/accessory-model.js');
const B = (...parts) => Buffer.concat(parts);
const byte = value => Buffer.from([value]);
function u32(value) { const b = Buffer.alloc(4); b.writeUInt32LE(value); return b; }
function float(value) { const b = Buffer.alloc(4); b.writeFloatLE(value); return b; }
function text(value) { const b = Buffer.from(value); return B(u32(b.length), b); }
function interleave(words) {
  const b = Buffer.alloc(words.length * 4);
  for (let i = 0; i < words.length; i++) {
    for (let j = 0; j < 4; j++) b[j * words.length + i] = words[i] >>> ((3 - j) * 8);
  }
  return b;
}
function refs(values) {
  return interleave(values.map((value, i) => {
    const delta = value - (values[i - 1] ?? 0);
    return (delta << 1) ^ (delta >> 31);
  }));
}
function floats(values) {
  return interleave(values.map(value => {
    const word = float(value).readUInt32LE();
    return (word << 1) | (word >>> 31);
  }));
}
const vector = values => B(...values.map(value => floats([value])));
function chunk(tag, payload, packed) {
  return B(Buffer.from(tag), u32(packed?.length ?? 0), u32(payload.length), u32(0), packed ?? payload);
}
function inst(id, name, ...ids) { return chunk('INST', B(u32(id), text(name), byte(0), u32(ids.length), refs(ids))); }
function prop(id, name, type, value) { return chunk('PROP', B(u32(id), text(name), byte(type), value)); }
function model(classes, instanceCount, chunks) {
  return B(Buffer.from('3c726f626c6f782189ff0d0a1a0a0000', 'hex'), u32(classes), u32(instanceCount), Buffer.alloc(8),
    ...chunks, chunk('END\0', Buffer.from('</roblox>')));
}
function parents(ids, links) { return chunk('PRNT', B(byte(0), u32(ids.length), refs(ids), refs(links))); }
const IDENTITY = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
const ANGLE = Math.PI / 6;
const ROTATION = [Math.cos(ANGLE), -Math.sin(ANGLE), 0, Math.sin(ANGLE), Math.cos(ANGLE), 0, 0, 0, 1];
const SHAPE = 2;
function fixture({ kind = 'Part', extraKind, extraProps = [], shape = SHAPE, rotation = 0x0a,
  size = [4, 2, 1.25], names = ['Festival Hat', 'Handle', 'HatAttachment'], parentRefs, prepend = [] } = {}) {
  const ids = [8, 29, 17], links = [17, 8, -1];
  const extra = extraKind ? [inst(3, extraKind, 51)] : [];
  if (extraKind) { ids.unshift(51); links.unshift(8); }
  return model(3 + extra.length, ids.length, [...prepend,
    inst(0, 'Accessory', 17), inst(1, kind, 8), inst(2, 'Attachment', 29), ...extra,
    prop(0, 'Name', 0x01, text(names[0])), prop(1, 'Name', 0x01, text(names[1])), prop(2, 'Name', 0x01, text(names[2])),
    prop(1, 'size', 0x0e, vector(size)), prop(1, 'shape', 0x12, interleave([shape])),
    prop(1, 'Color3uint8', 0x1a, Buffer.from([12, 144, 255])),
    prop(2, 'CFrame', 0x10, B(Array.isArray(rotation) ? B(byte(0), ...rotation.map(float)) : byte(rotation),
      vector([0.5, -0.75, 1.125]))), ...extraProps,
    parents(ids, parentRefs ?? links),
  ]);
}

test('loads the binary File/Blob as a rigid cylinder with a Handle-local attachment', async () => {
  const { parseAccessoryModel } = await modulePromise;
  const b = fixture({ extraProps: [prop(1, 'CFrame', 0x10, B(byte(0x02), vector([100, 200, 300])))] });
  const parsed = await parseAccessoryModel(new File([b], 'hat.rbxm'));
  assert.deepEqual(parsed, {
    name: 'Festival Hat', attachment: 'HatAttachment',
    transform: [0.5, -0.75, 1.125, 0, -1, 0, 1, 0, 0, 0, 0, 1],
    size: [4, 2, 1.25], color: [12 / 255, 144 / 255, 1], shape: 'cylinder',
  });
});

test('reads raw CFrame matrices, float positions, and ball shape from ArrayBuffer', async () => {
  const { parseAccessoryModel } = await modulePromise;
  const data = await parseAccessoryModel(Uint8Array.from(fixture({ rotation: ROTATION, shape: 0 })).buffer);
  assert.deepEqual(data.transform, [0.5, -0.75, 1.125, ...ROTATION.map(Math.fround)]);
  assert.equal(data.shape, 'ball');
});

test('reads original Studio LZ4 Part chunks surrounded by a synthetic accessory hierarchy', async () => {
  const { parseAccessoryModel } = await modulePromise;
  // INST and geometry PROP chunks from rojo-rbx/rbx-test-files, default-inserted-part/binary.rbxm.
  const studioPart = [
    'SU5TVBcAAAAVAAAAAAAAAPAGAAAAAAQAAABQYXJ0AAEAAAAAAAAA',
    'UFJPUBkAAAAXAAAAAAAAAPAIAAAAAAsAAABDb2xvcjN1aW50OBqjoqU=',
    'UFJPUBsAAAAZAAAAAAAAAPAKAAAAAAwAAABUcmFuc3BhcmVuY3kEAAAAAA==',
    'UFJPUBQAAAASAAAAAAAAAPADAAAAAAUAAABzaGFwZRIAAAAB',
    'UFJPUBsAAAAZAAAAAAAAAPAKAAAAAAQAAABzaXplDoEAAAB/AAAAgAAAAA==',
  ].map(bytes => Buffer.from(bytes, 'base64'));
  const file = model(4, 4, [inst(1, 'Accessory', 10), inst(2, 'Attachment', 12), inst(3, 'Model', 22),
    ...studioPart, prop(0, 'Name', 1, text('Handle')), prop(2, 'Name', 1, text('HairAttachment')),
    parents([12, 0, 10, 22], [0, 10, 22, -1])]);
  const data = await parseAccessoryModel(file);
  assert.deepEqual(data, { name: 'Accessory', attachment: 'HairAttachment', transform: IDENTITY,
    size: [4, 1, 2], color: [163 / 255, 162 / 255, 165 / 255], shape: 'box' });
});

test('handles overlapping LZ4 matches while ignoring inert script and source data', async t => {
  const { parseAccessoryModel } = await modulePromise;
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected network request'); });
  const prefix = B(u32(3), text('Source'), byte(1), u32(25), Buffer.from('A'));
  const tail = Buffer.from('tail!');
  // One literal A, a 19-byte offset-1 match, then five final literals.
  const packed = B(byte(0xff), byte(prefix.length - 15), prefix, Buffer.from([1, 0, 0, 0x50]), tail);
  const source = chunk('PROP', B(prefix, Buffer.alloc(19, 'A'), tail), packed);
  const data = await parseAccessoryModel(fixture({ extraKind: 'Script', extraProps: [source] }));
  assert.equal(data.name, 'Festival Hat');
  assert.equal(Object.hasOwn(data, 'Source'), false);
  assert.equal(fetch.mock.callCount(), 0);
});

test('rejects models whose visible geometry cannot be represented without an asset or unsupported shape', async t => {
  const { parseAccessoryModel } = await modulePromise;
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected network request'); });
  await assert.rejects(parseAccessoryModel(fixture({ kind: 'MeshPart',
    extraProps: [prop(1, 'MeshId', 1, text('https://example.invalid/never-fetch'))] })), /mesh asset references/i);
  await assert.rejects(parseAccessoryModel(fixture({ extraKind: 'SpecialMesh' })), /mesh asset references/i);
  await assert.rejects(parseAccessoryModel(fixture({ extraKind: 'WrapLayer' })), /layered or skinned/i);
  await assert.rejects(parseAccessoryModel(fixture({ extraKind: 'Decal' })), /textures or surface assets/i);
  await assert.rejects(parseAccessoryModel(fixture({ shape: 5 })), /Handle shape/i);
  await assert.rejects(parseAccessoryModel(fixture({ extraProps: [prop(1, 'Transparency', 0x04, floats([1]))] })), /transparent/i);
  await assert.rejects(parseAccessoryModel(fixture({ extraProps: [prop(1, 'MaterialVariantSerialized', 1, text('Unsupported'))] })), /material assets/i);
  assert.equal(fetch.mock.callCount(), 0);
});

test('requires a valid unambiguous Accessory, Handle and direct Attachment hierarchy', async () => {
  const { parseAccessoryModel } = await modulePromise;
  await assert.rejects(parseAccessoryModel(fixture({ names: ['Hat', 'NotHandle', 'HatAttachment'] })), /named Handle/);
  await assert.rejects(parseAccessoryModel(fixture({ extraKind: 'Script', parentRefs: [8, 17, 51, -1] })), /one direct Attachment/);
  await assert.rejects(parseAccessoryModel(fixture({ parentRefs: [17, 8, -1, -1] })), /malformed/i);
  await assert.rejects(parseAccessoryModel(fixture({ parentRefs: [29, 8, -1] })), /cyclic/);
  await assert.rejects(parseAccessoryModel(fixture({ parentRefs: [17, 51, -1] })), /parent referent/);
  await assert.rejects(parseAccessoryModel(fixture({ extraKind: 'PointLight' })), /unsupported child/);
  await assert.rejects(parseAccessoryModel(fixture({ rotation: 0x01 })), /rotation ID/);
  await assert.rejects(parseAccessoryModel(fixture({ size: [Infinity, 2, 1] })), /Handle size/);
});

test('enforces input, decoded size, chunk, instance, and selected property limits', async () => {
  const { parseAccessoryModel } = await modulePromise;
  const MiB = 1024 * 1024;
  let read = false;
  await assert.rejects(parseAccessoryModel({ size: 4 * MiB + 1, arrayBuffer() { read = true; } }), /larger than 4 MiB/);
  assert.equal(read, false);
  await assert.rejects(parseAccessoryModel(new Uint8Array(4 * MiB + 1)), /larger than 4 MiB/);
  const fakeChunk = (tag, size) => B(Buffer.from(tag), u32(1), u32(size), u32(0), byte(0));
  await assert.rejects(parseAccessoryModel(fixture({ prepend: [fakeChunk('PROP', 4 * MiB + 1)] })), /decompressed size limit/);
  await assert.rejects(parseAccessoryModel(fixture({ prepend: Array.from({ length: 5 }, () => fakeChunk('META', 4 * MiB)) })), /decompressed size limit/);
  await assert.rejects(parseAccessoryModel(fixture({ prepend: Array.from({ length: 4096 }, () => chunk('META', Buffer.alloc(0))) })), /too many chunks/);
  await assert.rejects(parseAccessoryModel(model(3, 2049, [])), /instance limit/);
  await assert.rejects(parseAccessoryModel(fixture({ names: ['x'.repeat(513), 'Handle', 'HatAttachment'] })), /oversized name/);
  await assert.rejects(parseAccessoryModel(fixture({ extraProps: [prop(1, 'Size', 0x0e, vector([4, 3, 2]))] })), /conflicting/i);
});

test('rejects corrupt/truncated binary and unsupported file encodings', async () => {
  const { parseAccessoryModel } = await modulePromise;
  const b = fixture();
  await assert.rejects(parseAccessoryModel(b.subarray(0, -1)), /truncated/i);
  await assert.rejects(parseAccessoryModel(B(b, byte(0))), /malformed/i);
  await assert.rejects(parseAccessoryModel(Buffer.from('<?xml version="1.0"?><roblox version="4"/>')), /XML .rbxmx is not supported/);
  await assert.rejects(parseAccessoryModel(fixture({ prepend: [chunk('INST', Buffer.alloc(30), Buffer.from([0x10, 65, 0, 0]))] })), /invalid LZ4 match/i);
  await assert.rejects(parseAccessoryModel(fixture({ prepend: [chunk('INST', Buffer.alloc(30), Buffer.from([0x28, 0xb5, 0x2f, 0xfd]))] })), /Zstandard/);
});

test('validates stored project descriptors without returning untrusted geometry or references', async () => {
  const { validateAccessoryModel } = await modulePromise;
  const saved = { name: 'Test', attachment: 'HatAttachment', transform: IDENTITY.slice(),
    size: [1, 2, 3], color: [0, 0.5, 1], shape: 'box' };
  const sanitized = validateAccessoryModel({ ...saved, meshId: 'https://example.invalid/ignored' });
  assert.deepEqual(sanitized, saved);
  assert.notStrictEqual(sanitized.transform, saved.transform);
  assert.notStrictEqual(sanitized.size, saved.size);
  assert.notStrictEqual(sanitized.color, saved.color);
  assert.throws(() => validateAccessoryModel(Object.create(saved)), /name/);
  assert.throws(() => validateAccessoryModel({ ...saved, name: 'X\n' }), /name/);
  assert.throws(() => validateAccessoryModel({ ...saved, size: [1, , 2] }), /Handle size/);
  assert.throws(() => validateAccessoryModel({ ...saved, size: [1, '2', 2] }), /Handle size/);
  assert.throws(() => validateAccessoryModel({ ...saved, color: [0, 0.5, 3] }), /Handle color/);
  assert.throws(() => validateAccessoryModel({ ...saved, shape: 'mesh' }), /Handle shape/);
  const mirror = IDENTITY.slice(); mirror[11] = -1;
  assert.throws(() => validateAccessoryModel({ ...saved, transform: mirror }), /attachment rotation/);
  const oversized = IDENTITY.slice(); oversized[0] = 4e6;
  assert.throws(() => validateAccessoryModel({ ...saved, transform: oversized }), /attachment transform/);
});
