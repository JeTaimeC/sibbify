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
let view = null;       // null = "Ohne Playlist", sonst Playlist-ID
let queue = [];        // Lied-IDs, die gerade der Reihe nach laufen
let currentId = null;
let shuffle = false;
let repeat = false;
let objectUrl = null;

const $ = id => document.getElementById(id);
const audio = $('audio');

// ===== Anzeige =====
function button(text, onClick, className) {
  const b = document.createElement('button');
  b.textContent = text;   // textContent statt innerHTML: Dateinamen werden nie als HTML gelesen
  b.onclick = onClick;
  if (className) b.className = className;
  return b;
}

const currentPlaylist = () => playlists.find(p => p.id === view);

function visibleSongs() {
  const list = currentPlaylist();
  if (!list) {
    // Lieder, die schon in einer Playlist sind, tauchen hier nicht mehr auf
    const used = new Set(playlists.flatMap(p => p.songIds));
    return songs.filter(s => !used.has(s.id));
  }
  return list.songIds.map(id => songs.find(s => s.id === id)).filter(Boolean);
}

function render() {
  $('tabs').replaceChildren(
    button('Ohne Playlist', () => { view = null; render(); }, view === null ? 'active' : ''),
    ...playlists.map(p => button(p.name, () => { view = p.id; render(); }, view === p.id ? 'active' : '')),
    button('+ Playlist', createPlaylist)
  );

  const list = currentPlaylist();
  $('listTools').replaceChildren(...(list ? [button('Playlist löschen', () => deletePlaylist(list))] : []));

  const shown = visibleSongs();
  $('songList').replaceChildren(...shown.map(song => {
    const li = document.createElement('li');
    if (song.id === currentId) li.className = 'playing';
    li.append(button(song.name, () => playFromView(song.id), 'name'));
    if (list) {
      li.append(button('Raus', () => removeFromPlaylist(list, song.id)));
    } else {
      li.append(button('+', () => openAddDialog(song.id)), button('🗑', () => deleteSong(song)));
    }
    return li;
  }));

  $('empty').textContent = shown.length ? ''
    : list ? 'Noch leer. Tipp oben auf "+ Lieder", oder geh auf "Ohne Playlist" und tipp auf +.'
    : songs.length ? 'Alle Lieder sind in Playlisten.'
    : 'Noch keine Lieder. Tipp oben auf "+ Lieder" und such dir Dateien am Handy aus.';
}

// ===== Lieder und Playlisten verwalten =====
$('fileInput').onchange = async event => {
  const list = currentPlaylist();   // ist gerade eine Playlist offen?
  try {
    for (const file of event.target.files) {
      const name = file.name.replace(/\.[^.]+$/, '');   // Dateiendung weg
      const id = await add('songs', { name, file });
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

async function createPlaylist() {
  const name = prompt('Name der Playlist?')?.trim();
  if (!name) return;
  view = await add('playlists', { name, songIds: [] });
  playlists = await getAll('playlists');
  render();
}

async function deletePlaylist(list) {
  if (!confirm(`Playlist "${list.name}" löschen? Die Lieder bleiben.`)) return;
  await remove('playlists', list.id);
  playlists = await getAll('playlists');
  view = null;
  render();
}

function openAddDialog(songId) {
  const choices = playlists.map(p => button(p.name, async () => {
    if (!p.songIds.includes(songId)) p.songIds.push(songId);
    await put('playlists', p);
    $('addDialog').close();
    render();
  }));
  if (!choices.length) choices.push(document.createTextNode('Leg zuerst mit "+ Playlist" eine an.'));
  $('addChoices').replaceChildren(...choices);
  $('addDialog').showModal();
}

async function removeFromPlaylist(list, songId) {
  list.songIds = list.songIds.filter(id => id !== songId);
  await put('playlists', list);
  render();
}

async function deleteSong(song) {
  if (!confirm(`"${song.name}" aus der App löschen?`)) return;
  await remove('songs', song.id);
  for (const p of playlists) {
    p.songIds = p.songIds.filter(id => id !== song.id);
    await put('playlists', p);
  }
  queue = queue.filter(id => id !== song.id);
  if (currentId === song.id) {
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    currentId = null;
    $('title').textContent = 'Kein Lied ausgewählt';
    $('now').textContent = $('dur').textContent = '0:00';
    setSeek(0);
  }
  songs = await getAll('songs');
  render();
}

// ===== Abspielen =====
function playFromView(id) {
  queue = visibleSongs().map(s => s.id);
  play(id);
}

function play(id) {
  const song = songs.find(s => s.id === id);
  if (!song) return;
  currentId = id;
  if (objectUrl) URL.revokeObjectURL(objectUrl);   // alten Speicher freigeben
  objectUrl = URL.createObjectURL(song.file);
  audio.src = objectUrl;
  audio.play().catch(() => {});
  $('title').textContent = song.name;
  // Steuerung am Sperrbildschirm
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: song.name });
  render();
}

// direction: +1 = weiter, -1 = zurück
function step(direction, automatic = false) {
  if (!queue.length) return;
  let index = queue.indexOf(currentId) + direction;
  if (shuffle && queue.length > 1) {
    do index = Math.floor(Math.random() * queue.length);
    while (queue[index] === currentId);
  }
  // am Ende der Liste: von selbst nur weiterlaufen, wenn "Wiederholen" an ist
  if (automatic && !repeat && !shuffle && index >= queue.length) return;
  play(queue[(index + queue.length) % queue.length]);
}

function toggle() {
  if (currentId === null) {
    const first = visibleSongs()[0];
    if (first) playFromView(first.id);
  } else if (audio.paused) audio.play();
  else audio.pause();
}

const format = sec => isFinite(sec)
  ? `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}` : '0:00';

$('play').onclick = toggle;
$('next').onclick = () => step(1);
$('prev').onclick = () => step(-1);
$('shuffle').onclick = e => { shuffle = !shuffle; e.currentTarget.classList.toggle('active', shuffle); };
$('repeat').onclick = e => { repeat = !repeat; e.currentTarget.classList.toggle('active', repeat); };
// den schon gespielten Teil der Leiste einfärben (--fill wird in style.css benutzt)
function setSeek(percent) {
  $('seek').value = percent;
  $('seek').style.setProperty('--fill', percent + '%');
}
$('seek').oninput = e => {
  setSeek(e.target.value);
  if (audio.duration) audio.currentTime = e.target.value / 100 * audio.duration;
};

audio.onplay = () => $('play').classList.add('on');
audio.onpause = () => $('play').classList.remove('on');
audio.onended = () => step(1, true);
audio.ontimeupdate = () => {
  $('now').textContent = format(audio.currentTime);
  $('dur').textContent = format(audio.duration);
  setSeek(audio.duration ? audio.currentTime / audio.duration * 100 : 0);
};

if ('mediaSession' in navigator) {
  navigator.mediaSession.setActionHandler('play', () => audio.play());
  navigator.mediaSession.setActionHandler('pause', () => audio.pause());
  navigator.mediaSession.setActionHandler('nexttrack', () => step(1));
  navigator.mediaSession.setActionHandler('previoustrack', () => step(-1));
}

// ===== Start =====
(async () => {
  db = await openDB();
  songs = await getAll('songs');
  playlists = await getAll('playlists');
  render();
  navigator.storage?.persist?.();   // Browser bitten, die Lieder nicht wegzuräumen
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
})();
