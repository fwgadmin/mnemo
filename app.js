'use strict';
const $ = id => document.getElementById(id);
const prefix = 'mnemo:mobile:v1:';
const md = window.markdownit({ html: false, breaks: true }).disable('image');
const body = $('body');
const title = $('title');
let id = null;
let dirty = false;

function warn(message = '') {
  $('warning').textContent = message;
  $('warning').hidden = !message;
}

function list() {
  const query = $('search').value.trim().toLowerCase();
  const notes = [];
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue;
      const note = JSON.parse(localStorage.getItem(key));
      if ((note.title + '\n' + note.body).toLowerCase().includes(query)) notes.push({ ...note, key });
    }
  } catch {
    warn('Could not load all notes. Check browser storage permissions.');
  }
  $('list').replaceChildren();
  for (const note of notes.sort((a, b) => b.updated - a.updated)) {
    const row = document.createElement('button');
    const heading = document.createElement('strong');
    const line = document.createElement('span');
    heading.textContent = note.title || 'Untitled';
    const date = new Date(note.updated).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    line.textContent = date + ' · ' + (note.body.trim().slice(0, 150) || 'Empty note');
    row.append(heading, line);
    row.onclick = () => openNote(note.key, note);
    $('list').append(row);
  }
  if (!notes.length) {
    const empty = document.createElement('p');
    empty.textContent = query ? 'No matching notes.' : 'Write your first note or import a Markdown file.\nNotes stay in this browser.';
    $('list').append(empty);
  }
}

function save() {
  if (!id || !dirty) return true;
  try {
    localStorage.setItem(id, JSON.stringify({title: title.value, body: body.value, updated: Date.now()}));
    dirty = false;
    $('status').textContent = 'Saved';
    warn();
    return true;
  } catch {
    $('status').textContent = 'Unsaved';
    warn('Storage unavailable or full. Export your note before leaving.');
    return false;
  }
}

function changed() {
  dirty = true;
  save();
}

function preview(show) {
  $('preview').hidden = !show;
  $('tools').hidden = body.hidden = title.readOnly = show;
  $('toggle').textContent = show ? 'Edit' : 'Preview';
  if (show) $('preview').innerHTML = md.render(body.value || '*Empty note*');
}

function openNote(key, note) {
  history.pushState({edit:true}, '', '#note');
  id = key;
  dirty = false;
  title.value = note.title;
  body.value = note.body;
  $('status').textContent = note.updated ? 'Saved' : '';
  $('home').hidden = true;
  $('editor').hidden = false;
  preview(false);
  window.scrollTo(0, 0);
  if (!note.updated) title.focus();
}

window.onpopstate = () => {
  if (!save()) {
    history.pushState({edit:true}, '', '#note');
    return;
  }
  id = null;
  $('home').hidden = false;
  $('editor').hidden = true;
  $('search').value = '';
  list();
};
$('back').onclick = () => history.back();
$('search').oninput = list;
$('create').onclick = () => openNote(prefix + crypto.randomUUID(), {title:'',body:''});
$('toggle').onclick = () => preview($('preview').hidden);
body.oninput = title.oninput = changed;
$('delete').onclick = () => {
  if (!confirm('Delete this note from this browser?')) return;
  try {
    localStorage.removeItem(id);
    dirty = false;
    warn();
    history.back();
  } catch { warn('Unable to delete note.'); }
};
$('export').onclick = () => {
  const link = document.createElement('a');
  link.download = (title.value.trim().replace(/[^\p{L}\p{N} ._-]/gu, '_') || 'Untitled') + '.md';
  link.href = URL.createObjectURL(new Blob([body.value], {type:'text/markdown;charset=utf-8'}));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
};
$('import').onclick = () => $('file').click();
$('file').onchange = async () => {
  warn();
  try {
    for (const file of $('file').files) {
      if (file.size > 2000000) throw new Error('File too large');
      const data = {title:file.name.replace(/\.(md|txt|markdown)$/i,''),body:await file.text(),updated:Date.now()};
      localStorage.setItem(prefix + crypto.randomUUID(), JSON.stringify(data));
    }
  } catch { warn('Could not import all files. Check available space and use files under 2 MB.'); }
  $('file').value = '';
  $('search').value = '';
  list();
};
$('tools').onmousedown = event => event.preventDefault();
$('tools').onclick = event => {
  const marker = event.target.closest('button')?.dataset.mark;
  if (!marker) return;
  let a = body.selectionStart;
  let b = body.selectionEnd;
  const value = body.value;
  const selected = value.slice(a,b);
  body.focus();
  if (marker.endsWith(' ')) {
    a = value.slice(0,a).lastIndexOf('\n') + 1;
    const lines = value.slice(a,b).split('\n');
    const remove = lines.every(line => line.startsWith(marker));
    const text = lines.map(line => remove ? line.slice(marker.length) : marker + line).join('\n');
    body.setRangeText(text, a, b, 'end');
  } else {
    const tick = String.fromCharCode(96);
    const width = Math.max(0, ...(selected.match(/\x60+/g) || []).map(run => run.length)) + 1;
    const mark = marker === 'code' ? tick.repeat(width) : marker;
    const pad = marker === 'code' && (selected.startsWith(tick) || selected.endsWith(tick)) ? ' ' : '';
    const left = mark + pad;
    const right = pad + mark;
    const remove = value.slice(0,a).endsWith(left) && value.slice(b).startsWith(right);
    if (remove) {
      body.setRangeText(selected, a-left.length, b+right.length, 'select');
    } else {
      body.setRangeText(left + selected + right, a, b);
      body.setSelectionRange(a+left.length,b+left.length);
    }
  }
  changed();
};
window.addEventListener('storage', () => { if (!id) list(); });
window.addEventListener('beforeunload', event => {
  if (!save()) { event.preventDefault(); event.returnValue = ''; }
});
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').then(() => navigator.serviceWorker.ready)
    .then(() => { $('offline').textContent = 'Ready for offline use.'; })
    .catch(() => { $('offline').textContent = 'Offline access unavailable in this browser.'; });
}
history.replaceState(null, '', './');
list();
