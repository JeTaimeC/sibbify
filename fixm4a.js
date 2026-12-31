// ===== M4A reparieren =====
// YouTube-M4As bestehen aus vielen kleinen Stücken (fürs Streamen, "fragmentiert").
// Das iPhone zeigt dann oft eine falsche Länge an und verliert beim Spulen den Ton.
// Hier werden die Stücke zu einer normalen M4A mit EINEM Inhaltsverzeichnis zusammengebaut.
// Die Musik selbst bleibt Byte für Byte gleich, nur die Verpackung ist neu.

const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u64 = (b, o) => u32(b, o) * 2 ** 32 + u32(b, o + 4);

// Eine MP4-Datei besteht aus Boxen: 4 Byte Länge, 4 Byte Name, dann Inhalt
function readBoxes(b, start, end) {
  const boxes = [];
  while (start + 8 <= end) {
    let size = u32(b, start), head = 8;
    const type = String.fromCharCode(...b.subarray(start + 4, start + 8));
    if (size === 1) { size = u64(b, start + 8); head = 16; }
    if (size === 0) size = end - start;
    if (size < head || start + size > end) throw new Error('kaputte Box ' + type);
    boxes.push({ type, start, body: start + head, end: start + size });
    start += size;
  }
  return boxes;
}

function writeU32(numbers) {
  const out = new Uint8Array(numbers.length * 4);
  const view = new DataView(out.buffer);
  numbers.forEach((n, i) => view.setUint32(i * 4, n));
  return out;
}

function join(parts) {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let pos = 0;
  for (const p of parts) { out.set(p, pos); pos += p.length; }
  return out;
}

const makeBox = (type, ...parts) => join([
  writeU32([8 + parts.reduce((sum, p) => sum + p.length, 0)]),
  new TextEncoder().encode(type), ...parts,
]);

// Gibt die reparierten Bytes zurück, oder null, wenn nichts zu tun ist
function defragment(b) {
  if (b.length < 12 || String.fromCharCode(...b.subarray(4, 8)) !== 'ftyp') return null;
  const top = readBoxes(b, 0, b.length);
  const moofs = top.filter(x => x.type === 'moof');
  const moov = top.find(x => x.type === 'moov');
  if (!moov || !moofs.length) return null;

  const kids = box => readBoxes(b, box.body, box.end);
  const kid = (box, type) => kids(box).find(x => x.type === type);
  const copy = box => b.slice(box.start, box.end);

  const traks = kids(moov).filter(x => x.type === 'trak');
  if (traks.length !== 1) return null;   // nur reine Audiodateien
  const mdia = kid(traks[0], 'mdia');
  const minf = kid(mdia, 'minf');
  const stbl = kid(minf, 'stbl');
  const trex = kid(kid(moov, 'mvex'), 'trex');
  const defaultDuration = u32(b, trex.body + 12);
  const defaultSize = u32(b, trex.body + 16);

  const sizes = [], durations = [], chunks = [];   // chunk = zusammenhängendes Stück Musik
  for (const moof of moofs) {
    for (const traf of kids(moof).filter(x => x.type === 'traf')) {
      const tfhd = kid(traf, 'tfhd');
      const flags = u32(b, tfhd.body) & 0xffffff;
      let p = tfhd.body + 8, base = moof.start, duration = defaultDuration, size = defaultSize;
      if (flags & 0x01) { base = u64(b, p); p += 8; }
      if (flags & 0x02) p += 4;
      if (flags & 0x08) { duration = u32(b, p); p += 4; }
      if (flags & 0x10) { size = u32(b, p); p += 4; }

      let next = base;
      for (const trun of kids(traf).filter(x => x.type === 'trun')) {
        const f = u32(b, trun.body) & 0xffffff;
        const count = u32(b, trun.body + 4);
        let q = trun.body + 8;
        if (f & 0x01) { next = base + (u32(b, q) | 0); q += 4; }
        if (f & 0x04) q += 4;
        const start = next;
        for (let i = 0; i < count; i++) {
          let d = duration, s = size;
          if (f & 0x100) { d = u32(b, q); q += 4; }
          if (f & 0x200) { s = u32(b, q); q += 4; }
          if (f & 0x400) q += 4;
          if (f & 0x800) q += 4;
          durations.push(d);
          sizes.push(s);
          next += s;
        }
        if (next > b.length) throw new Error('Datei ist abgeschnitten');
        if (count) chunks.push({ start, end: next, count });
      }
    }
  }
  if (!sizes.length) return null;

  // Länge neu ausrechnen und in die Kopf-Boxen schreiben
  const mvhd = copy(kid(moov, 'mvhd')), tkhd = copy(kid(traks[0], 'tkhd')), mdhd = copy(kid(mdia, 'mdhd'));
  const total = durations.reduce((a, d) => a + d, 0);
  const scaleAt = box => box[8] === 1 ? 28 : 20;   // Version 1 hat längere Zeitfelder
  const setDuration = (box, at, value) => {
    const v1 = box[8] === 1;
    box.set(v1 ? writeU32([Math.floor(value / 2 ** 32), value % 2 ** 32]) : writeU32([value]), at);
  };
  const movieTotal = Math.round(total / u32(mdhd, scaleAt(mdhd)) * u32(mvhd, scaleAt(mvhd)));
  setDuration(mdhd, scaleAt(mdhd) + 4, total);
  setDuration(mvhd, scaleAt(mvhd) + 4, movieTotal);
  setDuration(tkhd, tkhd[8] === 1 ? 36 : 28, movieTotal);

  // Tabellen: Dauer (stts), Lieder-Häppchen pro Stück (stsc), Größe (stsz), Position (stco)
  const stts = [];
  for (const d of durations) {
    if (stts.length && stts[stts.length - 1] === d) stts[stts.length - 2]++;
    else stts.push(1, d);
  }
  const stsc = [];
  chunks.forEach((c, i) => {
    if (!i || chunks[i - 1].count !== c.count) stsc.push(i + 1, c.count, 1);
  });

  const buildMoov = offsets => makeBox('moov', mvhd, makeBox('trak', tkhd, makeBox('mdia', mdhd,
    copy(kid(mdia, 'hdlr')),
    makeBox('minf', ...kids(minf).filter(x => x.type !== 'stbl').map(copy), makeBox('stbl',
      copy(kid(stbl, 'stsd')),
      makeBox('stts', writeU32([0, stts.length / 2, ...stts])),
      makeBox('stsc', writeU32([0, stsc.length / 3, ...stsc])),
      makeBox('stsz', writeU32([0, 0, sizes.length]), writeU32(sizes)),
      makeBox('stco', writeU32([0, offsets.length, ...offsets])))))));

  const ftyp = makeBox('ftyp', new TextEncoder().encode('M4A '), writeU32([0]), new TextEncoder().encode('M4A mp42isom'));
  let pos = ftyp.length + buildMoov(chunks.map(() => 0)).length + 8;
  const offsets = chunks.map(c => { const at = pos; pos += c.end - c.start; return at; });
  return join([ftyp, buildMoov(offsets), makeBox('mdat', ...chunks.map(c => b.subarray(c.start, c.end)))]);
}

// Datei rein, reparierte Datei raus. Geht was schief, bleibt das Original.
async function fixAudioFile(file) {
  try {
    const fixed = defragment(new Uint8Array(await file.arrayBuffer()));
    return fixed ? new Blob([fixed], { type: 'audio/mp4' }) : file;
  } catch (err) {
    console.warn('Nicht repariert:', err);
    return file;
  }
}
