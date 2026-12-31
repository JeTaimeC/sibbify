// ===== Datenbank (IndexedDB) =====
// Zwei "Tabellen": songs (mit der Audiodatei selbst) und playlists (nur die Lied-IDs).
let db;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('musik', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('songs', { keyPath: 'id', autoIncrement: true });
      req.result.createObjectStore('playlists', { keyPath: 'id', autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Eine Aktion auf einer Tabelle ausführen und auf das Ergebnis warten
function run(store, mode, action) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = action(tx.objectStore(store));
    tx.oncomplete = () => resolve(req.result);
    tx.onabort = () => reject(tx.error);
  });
}
const getAll = store => run(store, 'readonly', s => s.getAll());
const put = (store, obj) => run(store, 'readwrite', s => s.put(obj));
const add = (store, obj) => run(store, 'readwrite', s => s.add(obj));
const remove = (store, id) => run(store, 'readwrite', s => s.delete(id));

// ===== Zustand =====
let songs = [];
let playlists = [];
let view = 'home';     // 'home', 'library', 'design', 'loose' (ohne Playlist) oder eine Playlist-ID
let source = [];       // Lied-IDs in normaler Reihenfolge
let queue = [];        // Lied-IDs in der Reihenfolge, in der sie wirklich laufen
let currentId = null;
let from = '';         // Name der Liste, aus der gerade gespielt wird
let mix = false;       // läuft gerade der Mix aus allen Playlisten?
let shuffle = false;
let repeat = false;
let seeking = false;   // zieht der Finger gerade an der Leiste?
let objectUrl = null;
let recent = JSON.parse(localStorage.getItem('recent') || '[]');

const $ = id => document.getElementById(id);
const audio = $('audio');
const songById = id => songs.find(s => s.id === id);
const songsOf = list => list.songIds.map(songById).filter(Boolean);
// yt-dlp hängt die Video-ID an den Dateinamen: "Titel [abc123...]". Die wollen wir nicht sehen.
const titleOf = song => song.name.replace(/ \[[\w-]{11}\]$/, '');

function looseSongs() {
  const used = new Set(playlists.flatMap(p => p.songIds));
  return songs.filter(s => !used.has(s.id));
}

// Fisher-Yates: jede Reihenfolge ist gleich wahrscheinlich
function shuffled(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ===== Bausteine für die Anzeige =====
// el('button', { className: 'pill', onclick: ... }, 'Text', andereElemente)
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));   // Text bleibt Text, nie HTML
  return node;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}

// --- Covers ---
// Ohne eigenes Bild wird aus dem Namen eines gemacht: gleicher Name = immer gleiches Cover
const COLORS = [['#1db06e', '#073b26', '#b8ffd9'], ['#e0313f', '#4f0a18', '#ffb3a1'], ['#1398a8', '#062f45', '#a6f3ff'],
                ['#e0702b', '#5a1a14', '#ffe0a3'], ['#7a4be0', '#1f1052', '#e0c8ff'], ['#c92f78', '#3f0b3c', '#ffc0dd'],
                ['#3d74e8', '#0c1c57', '#bcd6ff'], ['#c9992b', '#4a2c0a', '#fff0b8']];
function hash(text) {
  let sum = 7;
  for (const c of text) sum = (sum * 31 + c.codePointAt(0)) % 99991;
  return sum;
}
const colorsOf = text => COLORS[hash(text) % COLORS.length];

const coverUrls = new Map();   // merkt sich pro Bild die Adresse, damit nicht ständig neue entstehen
function coverUrl(kind, item) {
  if (!item.cover) return null;
  const key = kind + item.id;
  const old = coverUrls.get(key);
  if (old?.time === item.coverTime) return old.url;
  if (old) URL.revokeObjectURL(old.url);
  const url = URL.createObjectURL(item.cover);
  coverUrls.set(key, { url, time: item.coverTime });
  return url;
}

// item = Lied oder Playlist
function paint(node, name, url) {
  if (url) {
    node.style.background = '';
    node.replaceChildren(el('img', { src: url, alt: '', draggable: false }));
    return node;
  }
  const [light, dark, glow] = colorsOf(name), n = hash(name);
  // zwei Kreise an "zufälligen" Stellen über einem Farbverlauf
  node.style.background = [
    `radial-gradient(circle at ${n % 90}% ${n % 70}%, ${glow}55 0 22%, transparent 23%)`,
    `radial-gradient(circle at ${100 - n % 60}% ${100 - n % 45}%, ${dark}cc 0 38%, transparent 39%)`,
    `linear-gradient(${n % 180}deg, ${light}, ${dark})`].join(', ');
  node.replaceChildren(el('b', {}, [...name.trim()][0]?.toUpperCase() ?? '?'));
  return node;
}
const newCover = () => el('span', { className: 'cover' });
const songCover = song => paint(newCover(), titleOf(song), coverUrl('song', song));
const listCover = list => paint(newCover(), list.name, coverUrl('list', list));
const LOOSE = { id: 0, name: 'Ohne Playlist' };

// Bild quadratisch zuschneiden und verkleinern, Handyfotos wären sonst mehrere MB groß
async function shrinkImage(file) {
  const img = new Image();
  img.src = URL.createObjectURL(file);
  try {
    await img.decode();
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    const canvas = el('canvas', { width: 600, height: 600 });
    canvas.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 600, 600);
    return await new Promise((resolve, reject) =>
      canvas.toBlob(b => b ? resolve(b) : reject(new Error('Bild geht nicht')), 'image/jpeg', 0.85));
  } finally {
    URL.revokeObjectURL(img.src);
  }
}

let coverTarget = null;   // für welches Lied / welche Playlist wird gerade ein Bild gesucht?
function pickCover(store, item) {
  coverTarget = { store, item };
  $('coverInput').click();
}

async function setCover(store, item, cover) {
  item.cover = cover;
  item.coverTime = Date.now();
  await put(store, item);
  render();
  const song = songById(currentId);
  if (song) setupMediaSession(song);
}

$('coverInput').onchange = async event => {
  const file = event.target.files[0], { store, item } = coverTarget;
  event.target.value = '';
  if (!file) return;
  try {
    await setCover(store, item, await shrinkImage(file));
  } catch (err) {
    alert('Dieses Bild geht nicht: ' + err.message);
  }
};

// Menü-Einträge für ein Cover, gleich für Lied und Playlist
const coverItems = (store, item) => [
  [item.cover ? 'Cover ändern' : 'Cover hinzufügen', () => pickCover(store, item)],
  ...(item.cover ? [['Cover entfernen', () => setCover(store, item, null)]] : []),
];

const count = n => n === 1 ? '1 Lied' : n + ' Lieder';

// ===== Seiten =====
function go(newView) {
  view = newView;
  render();
  $('page').scrollTop = 0;
}

function render() {
  const list = playlists.find(p => p.id === view);
  if (typeof view === 'number' && !list) view = 'library';
  $('page').style.setProperty('--tint', list ? colorsOf(list.name)[1] : 'var(--top)');
  $('page').replaceChildren(...(
    view === 'home' ? homePage() : view === 'library' ? libraryPage()
      : view === 'design' ? designPage() : listPage(list)));
  for (const b of document.querySelectorAll('nav button'))
    b.classList.toggle('active', b.dataset.view === (['home', 'design'].includes(view) ? 'home' : 'library'));
  renderPlayer();
}

function homePage() {
  const hour = new Date().getHours();
  const greeting = hour < 5 ? 'Gute Nacht' : hour < 11 ? 'Guten Morgen' : hour < 18 ? 'Hallo' : 'Guten Abend';
  const page = [el('div', { className: 'top' }, el('h1', {}, greeting),
    el('button', { className: 'icon', ariaLabel: 'Design', onclick: () => go('design') }, icon('palette')))];
  if (!songs.length) return [...page, emptyText('Noch keine Lieder. Leg in der Bibliothek eine Playlist an und tipp dort auf "+ Lieder".')];

  page.push(el('button', { id: 'mix', onclick: startMix },
    el('span', {}, el('b', {}, 'Mix aus allem'), 'Zufällig aus allen deinen Playlisten'),
    el('span', { className: 'round' }, icon('shuffle'))));

  if (playlists.length) page.push(el('div', { className: 'tiles' }, ...playlists.map(p =>
    el('button', { className: 'tile', onclick: () => go(p.id) }, listCover(p), el('span', { className: 'name' }, p.name)))));

  const last = recent.map(songById).filter(Boolean);
  if (last.length) page.push(el('h2', {}, 'Zuletzt gespielt'), el('div', { className: 'recent' }, ...last.map(s =>
    el('button', { onclick: () => start(last.map(x => x.id), s.id, 'Zuletzt gespielt') },
      songCover(s), el('span', { className: 'name' }, titleOf(s))))));
  return page;
}

// ===== Designs =====
const DESIGNS = { marokko: 'Marokko', nacht: 'Nacht', sunset: 'Sunset', gold: 'Gold' };
const iconOf = design => design === 'marokko' ? 'icon-192.png' : `icon-${design}.png`;
let design = localStorage.getItem('design');
if (!(design in DESIGNS)) design = 'marokko';

function setDesign(name) {
  design = name;
  localStorage.setItem('design', name);
  document.documentElement.dataset.design = name;   // die Farben dazu stehen in style.css
  document.querySelector('link[rel=apple-touch-icon]').href = iconOf(name);
}
setDesign(design);

function designPage() {
  return [
    el('div', { className: 'top' }, el('button', { className: 'icon', ariaLabel: 'Zurück', onclick: () => go('home') }, icon('back'))),
    el('h1', {}, 'Design'),
    el('div', { className: 'designs' }, ...Object.entries(DESIGNS).map(([key, name]) =>
      el('button', { className: key === design ? 'active' : '', onclick: () => { setDesign(key); render(); } },
        el('img', { src: iconOf(key), alt: '' }), name))),
    el('p', { className: 'muted' }, 'Sibbify Version 4'),
  ];
}

function libraryPage() {
  const row = (list, n, target) => el('div', { className: 'row' },
    el('button', { className: 'main', onclick: () => go(target) }, listCover(list),
      el('span', {}, el('span', { className: 'name' }, list.name), el('span', { className: 'muted' }, count(n)))));
  const loose = looseSongs();
  return [
    el('div', { className: 'top' }, el('h1', {}, 'Bibliothek'),
      el('button', { className: 'pill red', onclick: createPlaylist }, '+ Playlist')),
    el('h2', {}, 'Playlisten'),
    ...playlists.map(p => row(p, songsOf(p).length, p.id)),
    loose.length ? row(LOOSE, loose.length, 'loose') : '',
    playlists.length || loose.length ? '' : emptyText('Noch nichts da. Tipp oben auf "+ Playlist".'),
  ];
}

function listPage(list) {
  const { name } = list ?? LOOSE;
  const shown = list ? songsOf(list) : looseSongs();
  const ids = shown.map(s => s.id);
  return [
    el('div', { className: 'top' },
      el('button', { className: 'icon', ariaLabel: 'Zurück', onclick: () => go('library') }, icon('back')),
      list && el('button', { className: 'icon', ariaLabel: 'Mehr', onclick: () => playlistMenu(list) }, icon('more'))),
    el('div', { className: 'hero' },
      list ? el('button', { ariaLabel: 'Cover ändern', onclick: () => pickCover('playlists', list) }, listCover(list)) : listCover(LOOSE),
      el('div', {}, el('h1', {}, name), el('span', { className: 'muted' }, count(shown.length)))),
    el('div', { className: 'actions' }, importButton(),
      shown.length && el('button', { className: 'round', ariaLabel: 'Abspielen',
        onclick: () => start(ids, shuffle ? shuffled(ids)[0] : ids[0], name) }, icon('play'))),
    ...shown.map(s => el('div', { className: s.id === currentId ? 'row playing' : 'row' },
      el('button', { className: 'main', onclick: () => start(ids, s.id, name) },
        songCover(s), el('span', { className: 'name' }, titleOf(s))),
      el('button', { className: 'icon', ariaLabel: 'Mehr', onclick: () => songMenu(s, list) }, icon('more')))),
    shown.length ? '' : emptyText('Noch leer. Tipp auf "+ Lieder".'),
  ].filter(Boolean);
}

const emptyText = text => el('p', { className: 'empty' }, text);
const importButton = () => el('button', { className: 'pill', onclick: () => $('fileInput').click() }, '+ Lieder');

// ===== Menü von unten =====
// items: [Text, Funktion, 'danger' für rot]
function openSheet(title, items) {
  $('sheetTitle').textContent = title;
  $('sheetItems').replaceChildren(...[...items, ['Abbrechen', () => {}]].map(([text, action, className = '']) =>
    el('button', { className, onclick: () => { $('sheet').close(); action(); } }, text)));
  if (!$('sheet').open) $('sheet').showModal();
}
$('sheet').onclick = e => { if (e.target === $('sheet')) $('sheet').close(); };   // daneben getippt

function songMenu(song, list) {
  openSheet(titleOf(song), [
    ['Zu Playlist hinzufügen', () => addMenu(song)],
    ...coverItems('songs', song),
    ...(list ? [['Aus dieser Playlist entfernen', () => removeFromPlaylist(list, song.id)]] : []),
    ['Lied löschen', () => deleteSong(song), 'danger'],
  ]);
}

function addMenu(song) {
  openSheet('In welche Playlist?', [
    ...playlists.map(p => [p.name, async () => {
      if (!p.songIds.includes(song.id)) p.songIds.push(song.id);
      await put('playlists', p);
      render();
    }]),
    ...(playlists.length ? [] : [['Neue Playlist anlegen', createPlaylist]]),
  ]);
}

function playlistMenu(list) {
  openSheet(list.name, [...coverItems('playlists', list), ['Playlist löschen', () => deletePlaylist(list), 'danger']]);
}

// ===== Lieder und Playlisten verwalten =====
$('fileInput').onchange = async event => {
  const list = playlists.find(p => p.id === view);   // ist gerade eine Playlist offen?
  try {
    for (const original of event.target.files) {
      const name = original.name.replace(/\.[^.]+$/, '');   // Dateiendung weg
      const file = await fixAudioFile(original);
      const id = await add('songs', { name, file, checked: true });
      if (list) {
        list.songIds.push(id);
        await put('playlists', list);
      }
    }
  } catch (err) {
    alert('Speichern hat nicht geklappt: ' + err);
  }
  event.target.value = '';   // damit man dieselbe Datei nochmal wählen kann
  songs = await getAll('songs');
  render();
};

// Lieder reparieren, die schon vor diesem Update in der App waren
async function repairOldSongs() {
  for (const song of songs.filter(s => !s.checked)) {
    const file = await fixAudioFile(song.file);
    if (!songs.includes(song)) continue;   // inzwischen gelöscht
    song.file = file;
    song.checked = true;
    await put('songs', song);
  }
}

async function createPlaylist() {
  const name = prompt('Name der Playlist?')?.trim();
  if (!name) return;
  const id = await add('playlists', { name, songIds: [] });
  playlists = await getAll('playlists');
  go(id);
}

async function deletePlaylist(list) {
  if (!confirm(`Playlist "${list.name}" löschen? Die Lieder bleiben.`)) return;
  await remove('playlists', list.id);
  playlists = await getAll('playlists');
  go('library');
}

async function removeFromPlaylist(list, songId) {
  list.songIds = list.songIds.filter(id => id !== songId);
  await put('playlists', list);
  render();
}

async function deleteSong(song) {
  if (!confirm(`"${titleOf(song)}" aus der App löschen?`)) return;
  songs = songs.filter(s => s.id !== song.id);
  await remove('songs', song.id);
  for (const p of playlists.filter(p => p.songIds.includes(song.id))) {
    p.songIds = p.songIds.filter(id => id !== song.id);
    await put('playlists', p);
  }
  source = source.filter(id => id !== song.id);
  queue = queue.filter(id => id !== song.id);
  if (currentId === song.id) {
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    currentId = null;
    openPlayer(false);
  }
  render();
}

// ===== Abspielen =====
function start(ids, startId, name) {
  mix = false;
  from = name;
  source = ids;
  buildQueue(startId);
  play(startId);
}

// Bei Zufall wird EINMAL gemischt. So kommt jedes Lied genau einmal dran,
// und "zurück" geht wirklich zum vorigen Lied.
function buildQueue(firstId) {
  queue = shuffle ? [firstId, ...shuffled(source.filter(id => id !== firstId))] : source;
}

function startMix() {
  let ids = [...new Set(playlists.flatMap(p => p.songIds))].filter(songById);
  if (!ids.length) ids = songs.map(s => s.id);
  if (!ids.length) return;
  ids = shuffled(ids);
  if (ids.length > 1 && ids[0] === currentId) ids.push(ids.shift());   // nicht 2x dasselbe Lied hintereinander
  mix = true;
  from = 'Mix aus allem';
  source = queue = ids;
  play(ids[0]);
}

function play(id) {
  const song = songById(id);
  if (!song) return;
  currentId = id;
  seeking = false;
  if (objectUrl) URL.revokeObjectURL(objectUrl);   // alten Speicher freigeben
  objectUrl = URL.createObjectURL(song.file);
  audio.src = objectUrl;
  audio.play().catch(() => {});
  recent = [id, ...recent.filter(x => x !== id)].slice(0, 12);
  localStorage.setItem('recent', JSON.stringify(recent));
  setupMediaSession(song);
  showTime(0, 0);
  render();
}

// direction: +1 = weiter, -1 = zurück
function step(direction, automatic = false) {
  if (!queue.length) return;
  const index = queue.indexOf(currentId) + direction;
  if (mix && index >= queue.length) return startMix();   // Mix hört nie auf
  // am Ende der Liste: von selbst nur weiterlaufen, wenn "Wiederholen" an ist
  if (automatic && !repeat && index >= queue.length) return;
  play(queue[(index + queue.length) % queue.length]);
}

function toggle() {
  if (audio.paused) audio.play().catch(() => {});
  else audio.pause();
}

// Erst springen, wenn der Finger loslässt. Sonst springt das Lied beim Ziehen hunderte Male.
function seekTo(seconds) {
  if (!isFinite(audio.duration)) return;
  audio.currentTime = Math.max(0, Math.min(seconds, audio.duration - 0.5));
}

// ===== Player-Anzeige =====
const format = sec => isFinite(sec)
  ? `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}` : '0:00';

function showTime(now, duration) {
  const part = duration ? now / duration : 0;
  $('now').textContent = format(now);
  $('dur').textContent = format(duration);
  $('seek').value = part * 1000;
  document.body.style.setProperty('--fill', part * 100 + '%');
}

function renderPlayer() {
  const song = songById(currentId);
  $('mini').hidden = !song;
  if (!song) return;
  const title = titleOf(song);
  $('title').textContent = $('miniTitle').textContent = title;
  $('playerFrom').textContent = from;
  for (const id of ['miniCover', 'bigCover']) paint($(id), title, coverUrl('song', song));
  $('shuffle').classList.toggle('active', shuffle || mix);
  $('repeat').classList.toggle('active', repeat);
  renderPlayButtons();
}

function renderPlayButtons() {
  for (const id of ['play', 'miniPlay']) $(id).replaceChildren(icon(audio.paused ? 'play' : 'pause'));
}

function openPlayer(open) {
  $('player').classList.toggle('open', open);
  $('player').inert = !open;
}

$('miniOpen').onclick = () => openPlayer(true);
$('playerClose').onclick = () => openPlayer(false);
$('playerMore').onclick = () => { const s = songById(currentId); if (s) songMenu(s, null); };
$('play').onclick = $('miniPlay').onclick = toggle;
$('next').onclick = () => step(1);
$('prev').onclick = () => step(-1);
$('repeat').onclick = () => { repeat = !repeat; renderPlayer(); };
$('shuffle').onclick = () => {
  if (mix) return;   // der Mix ist immer Zufall
  shuffle = !shuffle;
  buildQueue(currentId);
  renderPlayer();
};
$('seek').oninput = e => { seeking = true; showTime(e.target.value / 1000 * audio.duration, audio.duration); };
$('seek').onchange = e => { seeking = false; seekTo(e.target.value / 1000 * audio.duration); };
for (const b of document.querySelectorAll('nav button')) b.onclick = () => go(b.dataset.view);

// Player: links = nächstes Lied, rechts = voriges, runter = zuklappen
swipe($('player'), { left: () => slide(1), right: () => slide(-1), down: () => openPlayer(false) },
  { x: $('bigCover'), y: $('player') });
swipe($('mini'), { left: () => step(1), right: () => step(-1), up: () => openPlayer(true) }, { x: $('miniOpen') });
// Seiten: nach rechts wischen = zurück
const PARENT = { home: 'home', library: 'home', design: 'home' };
swipe($('page'), {
  right: () => { if (view !== 'home') go(PARENT[view] ?? 'library'); },
  left: () => { if (view === 'home') go('library'); },
});

// Lied wechseln und das neue Cover von der Seite hereinschieben
function slide(direction) {
  step(direction);
  $('bigCover').animate([{ transform: `translateX(${direction * 100}%)`, opacity: 0 }, { transform: 'none', opacity: 1 }],
    { duration: 220, easing: 'ease-out' });
}

audio.onplay = audio.onpause = renderPlayButtons;
audio.onended = () => step(1, true);
audio.ontimeupdate = () => { if (!seeking) showTime(audio.currentTime, audio.duration); };
audio.onloadedmetadata = audio.onseeked = audio.onratechange = updatePosition;

// ===== Sperrbildschirm und AirPods =====
// AirPods: 1x drücken = Pause, 2x = nexttrack, 3x = previoustrack
function setupMediaSession(song) {
  if (!('mediaSession' in navigator)) return;
  const session = navigator.mediaSession;
  session.metadata = new MediaMetadata({ title: titleOf(song), artist: from, album: 'Sibbify',
    artwork: [song.cover ? { src: coverUrl('song', song), sizes: '600x600', type: 'image/jpeg' }
      : { src: 'icon-512.png', sizes: '512x512', type: 'image/png' }] });
  const actions = {
    play: () => audio.play().catch(() => {}),
    pause: () => audio.pause(),
    nexttrack: () => step(1),
    previoustrack: () => step(-1),
    seekto: e => seekTo(e.seekTime),
    // ausdrücklich aus, sonst kann iOS "10 Sekunden zurück" statt "Lied zurück" nehmen
    seekbackward: null,
    seekforward: null,
  };
  for (const [name, handler] of Object.entries(actions)) {
    try { session.setActionHandler(name, handler); } catch { /* kennt der Browser nicht */ }
  }
}

function updatePosition() {
  if (!isFinite(audio.duration) || !audio.duration) return;
  try {
    navigator.mediaSession?.setPositionState?.({ duration: audio.duration, position: Math.min(audio.currentTime, audio.duration) });
  } catch { /* nicht schlimm, nur Anzeige */ }
}

// Zoomen mit zwei Fingern verhindern (iPhone ignoriert die Einstellung in index.html manchmal)
document.addEventListener('gesturestart', e => e.preventDefault());

// ===== Start =====
(async () => {
  db = await openDB();
  songs = await getAll('songs');
  playlists = await getAll('playlists');
  render();
  navigator.storage?.persist?.();   // Browser bitten, die Lieder nicht wegzuräumen
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js');
  repairOldSongs();
})();
