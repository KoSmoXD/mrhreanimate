// A bounded, data-only subset of the Roblox binary model format (version 0).
// Format reference: https://github.com/rojo-rbx/rbx-dom/blob/master/docs/binary.md
const MAX_FILE = 4 * 1024 * 1024;
const MAX_DECODED = 16 * 1024 * 1024;
const MAX_CLASSES = 256;
const MAX_INSTANCES = 2048;
const MAX_CHUNKS = 4096;
const MAGIC = [60, 114, 111, 98, 108, 111, 120, 33, 137, 255, 13, 10, 26, 10];
const END = [60, 47, 114, 111, 98, 108, 111, 120, 62];
const SHAPES = ['ball', 'box', 'cylinder'];
const IDENTITY = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const floatBits = new DataView(new ArrayBuffer(4));
const SCHEMA = {
  Accessory: new Map([['Name', ['name', 0x01]]]),
  Attachment: new Map([['Name', ['name', 0x01]], ['CFrame', ['transform', 0x10]]]),
  Part: new Map([
    ['Name', ['name', 0x01]],
    ['Size', ['size', 0x0e]], ['size', ['size', 0x0e]],
    ['Color', ['color', 0x0c]], ['Color3uint8', ['color', 0x1a]],
    ['Shape', ['shape', 0x12]], ['shape', ['shape', 0x12]],
    ['Transparency', ['transparency', 0x04]],
    ['MaterialVariant', ['materialVariant', 0x01]],
    ['MaterialVariantSerialized', ['materialVariant', 0x01]],
  ]),
};
const INERT = new Set([
  'Script', 'LocalScript', 'ModuleScript', 'Weld', 'WeldConstraint', 'ManualWeld',
  'ObjectValue', 'BoolValue', 'StringValue', 'IntValue', 'NumberValue', 'Vector3Value',
  'Color3Value', 'CFrameValue', 'BrickColorValue',
]);
const MESHES = new Set(['MeshPart', 'SpecialMesh', 'FileMesh', 'BlockMesh', 'CylinderMesh', 'UnionOperation', 'NegateOperation', 'IntersectOperation']);
const SURFACES = new Set(['Decal', 'Texture', 'SurfaceAppearance', 'SurfaceGui', 'MaterialVariant']);
const LAYERED = new Set(['WrapLayer', 'WrapTarget', 'WrapDeformer', 'Bone']);

function requireModel(condition, message = 'Malformed Roblox binary model.') {
  if (!condition) throw new Error(message);
}

function readName(value, limit, field) {
  requireModel(typeof value === 'string' && value.length > 0 && value.length <= limit &&
    value.trim().length > 0 && !/[\u0000-\u001f\u007f-\u009f\u{202a}-\u{202e}\u{2066}-\u{2069}]/u.test(value),
  `Invalid accessory ${field}.`);
  return value;
}

function readTuple(value, length, min, max, field) {
  const message = `Invalid accessory ${field}.`;
  requireModel(Array.isArray(value) && value.length === length, message);
  const copy = [];
  for (let i = 0; i < length; i++) {
    const n = Object.hasOwn(value, i) ? value[i] : undefined;
    requireModel(Number.isFinite(n) && n >= min && n <= max, message);
    copy.push(n);
  }
  return copy;
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

// Validate at the project-load boundary as well as after decoding. Returns an
// independent, JSON-safe copy, not model data, arbitrary fields, or asset URLs.
export function validateAccessoryModel(value) {
  requireModel(value && typeof value === 'object' && !Array.isArray(value), 'Invalid accessory model.');
  const get = key => Object.hasOwn(value, key) ? value[key] : undefined;
  const name = readName(get('name'), 128, 'name');
  const attachment = readName(get('attachment'), 96, 'attachment name');
  const transform = readTuple(get('transform'), 12, -1024, 1024, 'attachment transform');
  const size = readTuple(get('size'), 3, 0.001, 1024, 'Handle size');
  const color = readTuple(get('color'), 3, 0, 1, 'Handle color');
  const shape = get('shape');
  requireModel(SHAPES.includes(shape), 'Unsupported accessory Handle shape.');
  const rows = [transform.slice(3, 6), transform.slice(6, 9), transform.slice(9, 12)];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const epsilon = 0.002; // Allow ordinary Roblox float32 rotation roundoff.
  requireModel(rows.every((row, i) => Math.abs(dot(row, row) - 1) < epsilon &&
    rows.slice(0, i).every(other => Math.abs(dot(row, other)) < epsilon)) &&
    Math.abs(dot(cross(rows[0], rows[1]), rows[2]) - 1) < epsilon,
  'Invalid accessory attachment rotation.');
  return { name, attachment, transform, size, color, shape };
}

class Reader {
  constructor(bytes) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.pos = 0;
  }

  take(n) {
    requireModel(n >= 0 && n <= this.bytes.length - this.pos, 'Truncated Roblox binary model.');
    const start = this.pos;
    this.pos += n;
    return this.bytes.subarray(start, this.pos);
  }

  u8() { return this.take(1)[0]; }
  u32() { const start = this.pos; this.take(4); return this.view.getUint32(start, true); }
  f32() { const start = this.pos; this.take(4); return this.view.getFloat32(start, true); }
  done() { return this.pos === this.bytes.length; }
  end() { requireModel(this.done()); }

  string(max = 512) {
    const n = this.u32();
    requireModel(n <= max, 'Roblox model contains an oversized name or property.');
    const bytes = this.take(n);
    try { return decoder.decode(bytes); }
    catch { throw new Error('Roblox model contains an invalid UTF-8 property.'); }
  }

  words(n, convert) {
    const b = this.take(n * 4);
    return Array.from({ length: n }, (_, i) => {
      const word = ((b[i] << 24) | (b[n + i] << 16) | (b[n * 2 + i] << 8) | b[n * 3 + i]) >>> 0;
      return convert(word);
    });
  }

  referents(n) {
    let last = 0;
    return this.words(n, word => {
      last += (word >>> 1) ^ -(word & 1);
      requireModel(last >= -1 && last <= 0x7fffffff, 'Invalid Roblox model referent.');
      return last;
    });
  }
}

function matches(bytes, prefix) { return prefix.every((byte, i) => bytes[i] === byte); }

function decompressLz4(input, size) {
  requireModel(!matches(input, [0x28, 0xb5, 0x2f, 0xfd]),
    'Zstandard-compressed Roblox models are unsupported. Use a standard LZ4 .rbxm export.');
  const r = new Reader(input);
  const out = new Uint8Array(size); // Both per-chunk and cumulative sizes have been checked.
  let pos = 0;
  function extended(n) {
    if (n === 15) {
      let extra;
      do {
        extra = r.u8();
        n += extra;
        requireModel(n <= size - pos, 'Invalid LZ4 length in Roblox model.');
      } while (extra === 255);
    }
    return n;
  }
  while (!r.done()) {
    const token = r.u8();
    const length = extended(token >>> 4);
    requireModel(length <= size - pos, 'Invalid LZ4 literal length in Roblox model.');
    out.set(r.take(length), pos);
    pos += length;
    if (r.done()) break;
    const offset = r.u8() | (r.u8() << 8);
    const count = extended(token & 15) + 4;
    requireModel(offset > 0 && offset <= pos && count <= size - pos, 'Invalid LZ4 match in Roblox model.');
    for (let i = 0; i < count; i++, pos++) out[pos] = out[pos - offset];
  }
  requireModel(pos === size, 'Invalid LZ4 output length in Roblox model.');
  return out;
}

function robloxFloat(word) {
  floatBits.setUint32(0, (word >>> 1) | (word << 31));
  return floatBits.getFloat32(0);
}

function triplets(r, n, readChannel) {
  const x = readChannel(r, n), y = readChannel(r, n), z = readChannel(r, n);
  return Array.from({ length: n }, (_, i) => [x[i], y[i], z[i]]);
}

function floatChannel(r, n) { return r.words(n, robloxFloat); }

function rotation(r) {
  const id = r.u8();
  if (!id) return Array.from({ length: 9 }, () => r.f32());
  const x = Math.floor((id - 1) / 6), y = (id - 1) % 6;
  requireModel(x < 6 && x % 3 !== y % 3, 'Invalid Roblox attachment CFrame rotation ID.');
  const axis = index => Array.from({ length: 3 }, (_, i) => i === index % 3 ? (index < 3 ? 1 : -1) : 0);
  const u = axis(x), v = axis(y), w = cross(u, v);
  return [u[0], v[0], w[0] || 0, u[1], v[1], w[1] || 0, u[2], v[2], w[2] || 0];
}

function property(r, n, type) {
  switch (type) {
    case 0x01: return Array.from({ length: n }, () => r.string());
    case 0x04: return floatChannel(r, n);
    case 0x0c:
    case 0x0e: return triplets(r, n, floatChannel);
    case 0x10: {
      const rotations = Array.from({ length: n }, () => rotation(r));
      return triplets(r, n, floatChannel).map((xyz, i) => xyz.concat(rotations[i]));
    }
    case 0x12: return r.words(n, word => word);
    case 0x1a: return triplets(r, n, (reader, count) => reader.take(count)).map(rgb => rgb.map(n => n / 255));
    default: throw new Error('Unsupported Roblox accessory property type.');
  }
}

function readBinary(bytes) {
  const r = new Reader(bytes);
  requireModel(bytes.length >= 32 && matches(r.take(14), MAGIC), 'Choose a Roblox binary .rbxm model (XML .rbxmx is not supported).');
  requireModel(r.u8() === 0 && r.u8() === 0, 'Unsupported Roblox binary model version.');
  const classCount = r.u32(), instanceCount = r.u32();
  requireModel(classCount > 0 && classCount <= MAX_CLASSES && instanceCount > 0 && instanceCount <= MAX_INSTANCES,
    'Roblox accessory model exceeds the class or instance limit, or is empty.');
  requireModel(r.u32() === 0 && r.u32() === 0);
  const classes = new Map(), classNames = new Set(), instances = new Map();
  let roots, decoded = 0, chunks = 0, ended = false;
  while (!r.done()) {
    requireModel(++chunks <= MAX_CHUNKS, 'Roblox model contains too many chunks.');
    const tag = String.fromCharCode(...r.take(4));
    const compressed = r.u32(), size = r.u32();
    requireModel(r.u32() === 0);
    decoded += size;
    requireModel(size <= MAX_FILE && decoded <= MAX_DECODED, 'Roblox model exceeds the decompressed size limit.');
    const input = r.take(compressed || size);
    if (tag === 'END\0') {
      requireModel(!compressed && size === END.length && matches(input, END) && r.done());
      ended = true;
      break;
    }
    // Metadata and shared strings cannot contribute to this subset of geometry.
    if (tag === 'META' || tag === 'SSTR') continue;
    requireModel(tag === 'INST' || tag === 'PROP' || tag === 'PRNT', 'Unsupported Roblox binary model chunk.');
    requireModel(!roots, 'Roblox model contains chunks after the parent table.');
    const chunk = new Reader(compressed ? decompressLz4(input, size) : input);
    if (tag === 'INST') {
      const id = chunk.u32(), kind = chunk.string(128), service = chunk.u8(), count = chunk.u32();
      requireModel(service === 0, 'Choose a saved accessory model, not a Roblox place or service.');
      requireModel(!classes.has(id) && !classNames.has(kind) && classes.size < classCount && count > 0 &&
        count <= instanceCount - instances.size, 'Invalid Roblox model instance table.');
      const refs = chunk.referents(count);
      chunk.end();
      const members = refs.map(ref => {
        requireModel(ref >= 0 && !instances.has(ref), 'Duplicate or invalid Roblox instance referent.');
        const inst = { kind, props: Object.create(null), children: [] };
        instances.set(ref, inst);
        return inst;
      });
      classes.set(id, { kind, members, seen: new Set() });
      classNames.add(kind);
    } else if (tag === 'PROP') {
      const klass = classes.get(chunk.u32()), key = chunk.string(128), type = chunk.u8();
      requireModel(klass && !klass.seen.has(key), 'Invalid or duplicate Roblox property chunk.');
      klass.seen.add(key);
      if (klass.kind === 'Part' && (key === 'BrickColor' || key === 'brickColor')) {
        for (const member of klass.members) member.props.legacyColor = true;
      }
      const schema = Object.hasOwn(SCHEMA, klass.kind) ? SCHEMA[klass.kind].get(key) : undefined;
      if (!schema) continue; // Includes script source. Never decode it as code or expose it.
      const [field, expectedType] = schema;
      requireModel(expectedType === type, 'Unsupported Roblox accessory property type.');
      requireModel(!Object.hasOwn(klass.members[0].props, field), 'Conflicting Roblox accessory property aliases.');
      const values = property(chunk, klass.members.length, type);
      chunk.end();
      klass.members.forEach((member, i) => { member.props[field] = values[i]; });
    } else {
      requireModel(chunk.u8() === 0 && chunk.u32() === instanceCount && instances.size === instanceCount,
        'Invalid Roblox model parent table.');
      const children = chunk.referents(instanceCount), parents = chunk.referents(instanceCount);
      chunk.end();
      const seen = new Set();
      roots = [];
      children.forEach((ref, i) => {
        const child = instances.get(ref), parent = instances.get(parents[i]);
        requireModel(child && !seen.has(ref) && child !== parent && (parents[i] === -1 || parent),
          'Invalid Roblox model parent referent.');
        seen.add(ref);
        (parent ? parent.children : roots).push(child);
      });
    }
  }
  requireModel(ended && roots && instances.size === instanceCount && classes.size === classCount,
    'Incomplete Roblox binary model.');
  requireModel(roots.length === 1, 'Choose a model containing exactly one rigid Accessory.');
  // One parent per instance: visiting everything from the root also rules out disconnected cycles.
  let visited = 0;
  const pending = roots.slice();
  while (pending.length) {
    const inst = pending.pop();
    visited++;
    requireModel(!LAYERED.has(inst.kind), 'Layered or skinned Roblox accessories are unsupported.');
    requireModel(!MESHES.has(inst.kind), 'Mesh handles and mesh asset references are unsupported; use a primitive Part Handle.');
    requireModel(!SURFACES.has(inst.kind), 'Accessory textures or surface assets are unsupported.');
    pending.push(...inst.children);
  }
  requireModel(visited === instanceCount, 'Invalid or cyclic Roblox model hierarchy.');
  return roots[0];
}

function requireInert(children) {
  const pending = children.slice();
  while (pending.length) {
    const child = pending.pop();
    requireModel(INERT.has(child.kind), 'Accessory has additional geometry or an unsupported child object.');
    pending.push(...child.children);
  }
}

function onlyChild(parent, type, message) {
  const candidates = parent.children.filter(child => child.kind === type);
  requireModel(candidates.length === 1, message);
  const [target] = candidates;
  requireInert(parent.children.filter(child => child !== target));
  return target;
}

function describeAccessory(root) {
  let accessory = root;
  while ((accessory.kind === 'Folder' || accessory.kind === 'Model') && accessory.children.length === 1) {
    accessory = accessory.children[0];
  }
  requireModel(accessory.kind === 'Accessory', 'Choose a model containing exactly one rigid Accessory.');
  const handle = onlyChild(accessory, 'Part', 'Rigid accessory must have exactly one primitive Part named Handle.');
  requireModel(handle.props.name === 'Handle', 'Rigid accessory must have a primitive Part named Handle.');
  const attachment = onlyChild(handle, 'Attachment', 'Accessory Handle must have exactly one direct Attachment.');
  requireInert(attachment.children);
  requireModel(!handle.props.materialVariant, 'Custom accessory material assets are unsupported.');
  requireModel((handle.props.transparency ?? 0) === 0, 'Transparent accessory Handles are unsupported.');
  requireModel(!handle.props.legacyColor || handle.props.color, 'Legacy BrickColor accessory Handles are unsupported; resave as a current .rbxm.');
  return validateAccessoryModel({
    name: accessory.props.name ?? 'Accessory',
    attachment: attachment.props.name ?? 'Attachment',
    transform: attachment.props.transform ?? IDENTITY,
    size: handle.props.size,
    color: handle.props.color ?? [163 / 255, 162 / 255, 165 / 255],
    shape: SHAPES[handle.props.shape ?? 1],
  });
}

export async function parseAccessoryModel(file) {
  let bytes;
  if (file instanceof ArrayBuffer) {
    requireModel(file.byteLength <= MAX_FILE, 'Accessory model is larger than 4 MiB.');
    bytes = new Uint8Array(file);
  } else if (ArrayBuffer.isView(file)) {
    requireModel(file.byteLength <= MAX_FILE, 'Accessory model is larger than 4 MiB.');
    bytes = new Uint8Array(file.buffer, file.byteOffset, file.byteLength);
  } else {
    requireModel(file && Number.isSafeInteger(file.size) && file.size >= 0 && typeof file.arrayBuffer === 'function',
      'Choose a Roblox binary .rbxm file.');
    requireModel(file.size <= MAX_FILE, 'Accessory model is larger than 4 MiB.');
    const buffer = await file.arrayBuffer();
    requireModel(buffer instanceof ArrayBuffer && buffer.byteLength === file.size && buffer.byteLength <= MAX_FILE,
      'Invalid Roblox model file size.');
    bytes = new Uint8Array(buffer);
  }
  return describeAccessory(readBinary(bytes));
}
