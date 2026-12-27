/* Cine Local en línea: hace de servidor dentro del navegador. Los videos nunca salen de la computadora. */
(function () {
  'use strict';
  const APP = 'Descarga la app completa en github.com/fredyaldairo-commits/cine-local.';
  const NO_TV = `Para enviar películas a la tele hace falta la app instalada. ${APP}`;
  const NO_AI = `Aquí puedes cargar un archivo .SRT. Para crear subtítulos con IA hace falta la app instalada. ${APP}`;
  const films = new Map(), files = new Map(), urls = new Map(), handles = new Map();
  const realFetch = window.fetch.bind(window);
  const settings = (() => { try { return JSON.parse(localStorage.getItem('cine-web')) || {}; } catch (_) { return {}; } })();
  const saveSettings = () => { try { localStorage.setItem('cine-web',JSON.stringify(settings)); } catch (_) {} };
  const signature = (file) => [file.name,file.size,file.lastModified].join('|');

  // ---- storage
  let db = null;
  const opened = new Promise((resolve) => {
    try {
      const request = indexedDB.open('cine-local',1);
      request.onupgradeneeded = () => request.result.createObjectStore('films',{keyPath:'id'});
      request.onerror = () => resolve();
      request.onsuccess = () => {
        db = request.result;
        const all = db.transaction('films').objectStore('films').getAll();
        all.onerror = () => resolve();
        all.onsuccess = () => { all.result.sort((a,b) => a.added - b.added).forEach((film) => films.set(film.id,film)); resolve(); };
      };
    } catch (_) { resolve(); }
  });
  const save = (film) => new Promise((resolve) => {
    if (!db) { resolve(); return; }
    try {
      const change = db.transaction('films','readwrite');
      change.objectStore('films').put(film);
      change.oncomplete = change.onerror = change.onabort = () => resolve();
    } catch (_) { resolve(); }
  });
  const forget = (id) => { if (db) db.transaction('films','readwrite').objectStore('films').delete(id); };
  function blobUrl(key, blob) {
    if (!blob) return '';
    const known = urls.get(key);
    if (known && known.blob === blob) return known.url;
    if (known) URL.revokeObjectURL(known.url);
    const url = URL.createObjectURL(blob);
    urls.set(key,{blob,url});
    return url;
  }

  // ---- reading a film
  const text = async (blob) => new TextDecoder('latin1').decode(await blob.arrayBuffer());
  async function header(file) {
    if (!/\.(mp4|m4v|mov|3gp)$/i.test(file.name)) return text(file.slice(0,2 * 1024 * 1024));
    let at = 0;
    while (at + 8 <= file.size) {
      const view = new DataView(await file.slice(at,at + 16).arrayBuffer());
      const type = String.fromCharCode(view.getUint8(4),view.getUint8(5),view.getUint8(6),view.getUint8(7));
      let size = view.getUint32(0);
      if (size === 1 && view.byteLength === 16) size = Number(view.getBigUint64(8));
      if (size === 0) size = file.size - at;
      if (type === 'moov') return text(file.slice(at,at + Math.min(size,64 * 1024 * 1024)));
      if (size < 8) break;
      at += size;
    }
    return '';
  }
  const pick = (source, table) => { const row = table.find(([mark]) => source.includes(mark)); return row ? row[1] : null; };
  const VIDEO = [['avc1','h264'],['avc3','h264'],['hvc1','hevc'],['hev1','hevc'],['av01','av1'],['vp09','vp9'],['V_MPEG4/ISO/AVC','h264'],['V_MPEGH','hevc'],['V_AV1','av1'],['V_VP9','vp9'],['V_VP8','vp8'],['mp4v','mpeg4']];
  const AUDIO = [['mp4a','aac'],['Opus','opus'],['fLaC','flac'],['ec-3','eac3'],['ac-3','ac3'],['dtsc','dts'],['A_AAC','aac'],['A_OPUS','opus'],['A_VORBIS','vorbis'],['A_FLAC','flac'],['A_MPEG/L3','mp3'],['A_EAC3','eac3'],['A_AC3','ac3'],['A_DTS','dts'],['A_TRUEHD','truehd']];

  function inspect(file) {
    return new Promise((resolve) => {
      const video = document.createElement('video');
      const url = URL.createObjectURL(file);
      const result = {width:null,height:null,duration:null,frame:null};
      let ended = false;
      const finish = () => { if (ended) return; ended = true; clearTimeout(limit); video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); resolve(result); };
      const limit = setTimeout(finish,20000);
      video.muted = true;
      video.preload = 'auto';
      video.onerror = finish;
      video.onloadedmetadata = () => {
        Object.assign(result,{width:video.videoWidth || null,height:video.videoHeight || null,duration:Number.isFinite(video.duration) ? video.duration : null});
        video.currentTime = Math.min((result.duration || 0) * 0.12,900);
      };
      video.onseeked = () => {
        if (!video.videoWidth) { finish(); return; }
        const canvas = document.createElement('canvas');
        canvas.width = Math.min(960,video.videoWidth);
        canvas.height = Math.round(canvas.width * video.videoHeight / video.videoWidth);
        canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
        canvas.toBlob((blob) => { result.frame = blob; finish(); },'image/jpeg',0.85);
      };
      video.src = url;
    });
  }
  function guessTitle(name) {
    let title = name.replace(/\.[^.]+$/,'').replace(/[._]+/g,' ');
    const match = title.match(/[[(]((?:19|20)\d{2})[\])]/) || title.match(/\s((?:19|20)\d{2})(?=\s|$)/);
    if (match) title = title.slice(0,match.index);
    title = title.replace(/\b(latino|castellano|subtitulad[ao]|dual|full ?hd|uhd|4k|2160p|1080p|720p|480p|x26[45]|h ?26[45]|hevc|web-?dl|web-?rip|blu-?ray|br-?rip|dvd-?rip|hdrip)\b/gi,'').replace(/[[(]\s*[\])]/g,'').replace(/\s+/g,' ').replace(/^[\s-]+|[\s-]+$/g,'') || name;
    return {title:title[0].toUpperCase() + title.slice(1),year:match ? Number(match[1]) : null};
  }
  async function add(file) {
    const same = [...films.values()].find((film) => film.name === file.name && film.size === file.size);
    const handle = await handles.get(signature(file));
    if (same) {
      files.set(same.id,file);
      if (handle) { same.handle = handle; await save(same); }
      return same;
    }
    const [source,info] = await Promise.all([header(file).catch(() => ''),inspect(file)]);
    const film = {id:crypto.randomUUID().replace(/-/g,'').slice(0,24),added:Date.now(),name:file.name,size:file.size,...guessTitle(file.name),container:file.name.split('.').pop().toUpperCase(),videoCodec:pick(source,VIDEO) || (info.width ? 'video' : null),audioCodec:pick(source,AUDIO),width:info.width,height:info.height,duration:info.duration,frame:info.frame,handle:handle || null};
    if (film.videoCodec && !info.width) film.playError = `Este navegador no puede mostrar este formato de video. ${APP}`;
    else if (['ac3','eac3','dts','truehd'].includes(film.audioCodec)) film.playError = `El sonido Dolby o DTS de esta película no suena en el navegador. La app instalada lo prepara sola. ${APP}`;
    files.set(film.id,file);
    films.set(film.id,film);
    await save(film);
    if (film.playError) setTimeout(() => note(`${film.title}: ${film.playError}`),100);
    return film;
  }
  function note(message) {
    const box = document.getElementById('inlineError');
    box.textContent = message;
    box.hidden = false;
  }

  // ---- subtitles
  function toVtt(source) {
    const body = source.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').trim();
    return /^WEBVTT/.test(body) ? body + '\n' : 'WEBVTT\n\n' + body.replace(/(\d+:\d{2}:\d{2}),(\d{3})/g,'$1.$2') + '\n';
  }
  const toSrt = (vtt) => vtt.replace(/^WEBVTT[^\n]*\n+/,'').replace(/(\d{2}:\d{2})\.(\d{3})/g,'$1,$2');
  async function readText(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
    try { return new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
    catch (_) { return new TextDecoder('windows-1252').decode(bytes); }
  }

  // ---- the API the interface expects
  function publicFilm(film) {
    const {handle,frame,poster,vtt,added,...rest} = film;
    const ready = Boolean(vtt);
    return {...rest,frame:Boolean(frame),poster:poster || frame ? (poster ? 'propia' : `${film.id}.jpg`) : null,damaged:!film.videoCodec,subtitles:{status:ready ? 'ready' : 'none',progress:ready ? 100 : 0,message:ready ? 'Subtítulos cargados con la película.' : NO_AI,error:'',language:'es',enabled:ready && film.subtitlesOn !== false,version:String(film.vttVersion || ''),cueCount:ready ? vtt.split('-->').length - 1 : 0}};
  }
  function need(id) { const film = films.get(id); if (!film) throw new Error('Video no encontrado.'); return film; }
  async function handle(url, body) {
    await opened;
    const path = url.pathname;
    const id = url.searchParams.get('id');
    if (path === '/api/state') return {server:{urls:[],localUrl:'',code:'',port:0,ffprobeAvailable:true,subtitles:{available:false,installing:false,message:NO_AI,error:''}},library:[...films.values()].map(publicFilm),currentId:null,playback:{playing:false,position:0,volume:1,revision:0},receivers:[],revision:0,theme:settings.theme || 'logo',greeting:settings.greeting || ''};
    if (path === '/api/theme') { settings.theme = body.theme; saveSettings(); return {ok:true}; }
    if (path === '/api/greeting') { settings.greeting = String(body.greeting || '').trim().slice(0,80); saveSettings(); return {ok:true}; }
    if (path === '/api/progress') {
      const film = need(body.id), total = film.duration || body.duration, done = total > 0 && body.position >= total * 0.95;
      Object.assign(film,{progress:done ? 0 : Math.round(body.position * 10) / 10,lastWatched:Math.floor(Date.now() / 1000)});
      if (done) film.watched = true;
      await save(film);
      return {ok:true};
    }
    if (path === '/api/meta') {
      const film = need(body.id);
      if ('title' in body && !String(body.title).trim()) throw new Error('Escribe un título.');
      for (const key of ['title','genre','synopsis']) if (key in body) film[key] = String(body[key] || '').trim();
      if ('year' in body) film.year = body.year ? Number(body.year) : null;
      if ('favorite' in body) film.favorite = body.favorite === true;
      await save(film);
      return {ok:true};
    }
    if (path === '/api/poster') { const film = need(id); film.poster = new Blob([body],{type:body.type}); film.posterVersion = Date.now(); await save(film); return {ok:true}; }
    if (path === '/api/remove') { need(body.id); films.delete(body.id); files.delete(body.id); forget(body.id); return {ok:true}; }
    if (path === '/api/subtitles/import') {
      const film = need(id), vtt = toVtt(await readText(body));
      if (!vtt.includes('-->')) throw new Error('Ese archivo no contiene subtítulos legibles.');
      Object.assign(film,{vtt,vttVersion:Date.now(),subtitlesOn:true});
      await save(film);
      return {ok:true};
    }
    if (path === '/api/subtitles/toggle') { const film = need(body.id); film.subtitlesOn = body.enabled; await save(film); return {ok:true}; }
    if (path.startsWith('/api/subtitles/')) throw new Error(NO_AI);
    if (path === '/api/export') throw new Error(`Aquí puedes descargar el .SRT. Para guardarlo dentro de la película hace falta la app instalada. ${APP}`);
    if (path === '/api/add') throw new Error('En la web, usa el botón Agregar.');
    throw new Error(NO_TV);
  }
  window.fetch = async (input, options = {}) => {
    if (typeof input !== 'string' || !input.startsWith('/api/')) return realFetch(input,options);
    let status = 200, answer;
    try { answer = await handle(new URL(input,'http://local'),typeof options.body === 'string' ? JSON.parse(options.body) : options.body); }
    catch (error) { status = 400; answer = {error:error.message}; }
    return new Response(JSON.stringify(answer),{status,headers:{'Content-Type':'application/json'}});
  };
  // The interface "uploads" with XMLHttpRequest; here the file is only opened.
  window.XMLHttpRequest = class {
    constructor() { this.upload = {}; this.status = 0; this.responseText = ''; }
    open() {}
    setRequestHeader() {}
    send(file) {
      this.upload.onprogress?.({lengthComputable:true,loaded:1,total:1});
      opened.then(() => add(file)).then((film) => { this.status = 200; this.responseText = JSON.stringify({ok:true,added:[publicFilm(film)]}); this.onload(); },() => this.onerror());
    }
  };

  // ---- opening films again after closing the page
  async function reopen(film) {
    if (film.handle) {
      try {
        if (await film.handle.queryPermission({mode:'read'}) === 'granted' || await film.handle.requestPermission({mode:'read'}) === 'granted') return await film.handle.getFile();
      } catch (_) {}
      throw new Error(`No se pudo abrir ${film.name}. Agrega el archivo otra vez con el botón Agregar.`);
    }
    return new Promise((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'video/*,.mkv';
      input.onchange = () => {
        const file = input.files[0];
        if (file && file.size === film.size) resolve(file);
        else reject(new Error(`Ese no es el mismo archivo. Elige ${film.name}.`));
      };
      input.click();
    });
  }
  window.CineWeb = {
    ready(id, again) {
      const film = films.get(id);
      if (!film || files.has(id)) return true;
      reopen(film).then((file) => { files.set(id,file); again(); },(error) => note(error.message));
      return false;
    },
    media: (id) => blobUrl(`v${id}`,files.get(id)),
    poster(id, frame) { const film = films.get(id) || {}; return frame || !film.poster ? blobUrl(`f${id}`,film.frame) : blobUrl(`p${id}`,film.poster); },
    subtitles(id, srt) {
      const film = films.get(id);
      if (!film?.vtt) return '#';
      const key = srt ? 'srtBlob' : 'vttBlob';
      const cache = window.CineWeb.cache;
      const name = `${key}${id}${film.vttVersion}`;
      if (!cache.has(name)) cache.set(name,new Blob([srt ? toSrt(film.vtt) : film.vtt],{type:srt ? 'application/x-subrip' : 'text/vtt'}));
      return blobUrl(name,cache.get(name));
    },
    cache:new Map()
  };
  const input = document.getElementById('uploadInput');
  if (window.showOpenFilePicker) {
    // A handle lets the film open again next time without choosing it.
    input.click = async () => {
      let chosen;
      try { chosen = await window.showOpenFilePicker({multiple:true}); } catch (_) { return; }
      const list = new DataTransfer();
      for (const item of chosen) { const file = await item.getFile(); handles.set(signature(file),item); list.items.add(file); }
      input.files = list.files;
      input.dispatchEvent(new Event('change'));
    };
  }
  window.addEventListener('drop',(event) => {
    for (const item of event.dataTransfer?.items || []) {
      const file = item.kind === 'file' && item.getAsFile();
      if (file && item.getAsFileSystemHandle) handles.set(signature(file),item.getAsFileSystemHandle().catch(() => null));
    }
  },true);
})();
