'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const elements = Object.fromEntries(['serverStatus','serverStatusText','searchInput','tvButton','tvDialog','tvClose','addButton','uploadInput','uploadPanel','uploadBar','dropZone','posterInput','posterButton','hero','discRoot','heroHere','heroHereText','heroPlay','heroPlayText','movieHere','movieHereText','localPlayer','localVideo','localPresentation','localSkip','localProblem','localProblemText','localClose','localTitle','localRestart','heroDetails','continueSection','continueList','genreChips','surpriseButton','sortSelect','movieDialog','movieImage','moviePoster','movieClose','movieTitle','movieMeta','movieDamaged','movieSynopsis','movieResume','movieResumeText','moviePlay','moviePlayText','movieFavorite','movieSubtitles','movieSubtitlesText','movieSubtitleStatus','movieEdit','metaForm','metaTitle','metaYear','metaGenre','metaSynopsis','movieRemove','movieFile','nowIcon','uploadProgress','tvStatus','tvDescription','tvAddress','copyButton','openTvButton','networkDetails','networkAddresses','lgShortcutButton','lgShortcutHelp','libraryCount','libraryList','inlineError','pathForm','filePath','pathButton','nowLabel','nowTitle','nowMeta','playButton','playIcon','backButton','forwardButton','stopButton','elapsed','duration','seek','volume','muteButton','qualityBadge','toast','localGreeting','greetingForm','greetingInput','subtitleExport','subtitleExportNote','subtitleImportButton','subtitleImportInput','subtitleDialog','subtitleCloseButton','subtitleDoneButton','subtitleVideoName','subtitleForm','subtitleSettings','subtitleLanguage','subtitleQuality','subtitleQualityHint','subtitleStatusPanel','subtitleStatusIcon','subtitleStatusTitle','subtitleStatusMessage','subtitlePercent','subtitleProgress','subtitleProgressFill','subtitleBackgroundNote','subtitleReadyMeta','subtitleError','subtitleReadyControls','subtitleEnabled','subtitleDownload','subtitleGenerateButton','subtitleGenerateText','subtitleSetupButton','subtitleCancelButton'].map((id) => [id, $(id)]));
  let state = null;
  let librarySignature = '';
  let tvUrl = '';
  let polling = false;
  let toastTimer;
  let previousVolume = 1;
  let seekDragging = false;
  let volumeDragging = false;
  let commandPending = false;
  let failedPolls = 0;
  const cards = [];
  let continueSignature = '';
  let filter = 'all';
  let search = '';
  let movieId = null;
  let view = 'discs';
  try { if (localStorage.getItem('cine-view') === 'grid') view = 'grid'; } catch (_) {}
  let uploading = false;
  let previewTimer;
  const subtitleHistory = new Map();
  let subtitleVideoId = null;
  let subtitleActionPending = false;
  let subtitleRequestError = '';
  let subtitleReturnFocus = null;
  const subtitleBusyStatuses = new Set(['queued','loading','transcribing','translating']);

  function showToast(message, error = false) {
    clearTimeout(toastTimer);
    elements.toast.textContent = message;
    elements.toast.classList.toggle('error', error);
    // Shown in the top layer so an open dialog never covers it.
    if (elements.toast.matches(':popover-open')) elements.toast.hidePopover();
    elements.toast.showPopover();
    toastTimer = setTimeout(() => { elements.toast.hidePopover(); }, error ? 7000 : 4500);
  }

  function showError(message) {
    elements.inlineError.textContent = message;
    elements.inlineError.hidden = false;
    showToast(message, true);
  }

  async function api(path, body) {
    const options = {cache:'no-store'};
    if (body !== undefined) {
      options.method = 'POST';
      options.headers = {'Content-Type':'application/json'};
      options.body = JSON.stringify(body);
    }
    let response;
    try { response = await fetch(path, options); }
    catch (_) { throw new Error('No se puede conectar con la laptop. Comprueba que Cine Local siga abierto.'); }
    let result;
    try { result = await response.json(); }
    catch (_) { throw new Error('El servidor no pudo completar esta acción. Inténtalo otra vez.'); }
    if (!response.ok || result.error) throw new Error(typeof result.error === 'string' ? result.error : (result.message || 'No se pudo completar la acción.'));
    return result;
  }

  function formatTime(seconds) {
    const value = Math.max(0, Math.floor(Number(seconds) || 0));
    const hours = Math.floor(value / 3600);
    const minutes = Math.floor((value % 3600) / 60);
    return hours ? `${hours}:${String(minutes).padStart(2,'0')}:${String(value % 60).padStart(2,'0')}` : `${minutes}:${String(value % 60).padStart(2,'0')}`;
  }

  function formatSize(bytes) {
    const value = Number(bytes) || 0;
    if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2).replace('.', ',')} GB`;
    return `${Math.max(1, Math.round(value / 1024 ** 2))} MB`;
  }

  function resolution(item) {
    if (!item || !Number(item.height)) return 'ORIGINAL';
    // Widescreen films have fewer lines, so the width counts too.
    const height = Math.max(Number(item.height),Math.round((Number(item.width) || 0) * 9 / 16));
    if (height >= 2160) return '4K';
    if (height >= 1440) return '1440p';
    if (height >= 1080) return '1080p';
    if (height >= 720) return '720p';
    return `${height}p`;
  }

  function currentItem() { return state?.library?.find((item) => String(item.id) === String(state.currentId)); }
  function receivers() { return (state?.receivers || []).filter((receiver) => receiver.active); }
  function activeReceiver() { return receivers().find((receiver) => receiver.playing) || receivers()[0]; }
  function position() { return Number(activeReceiver()?.position ?? state?.playback?.position) || 0; }
  function duration() { return Number(activeReceiver()?.duration || currentItem()?.duration) || 0; }

  const playShape = '<path d="m9 6 9 6-9 6Z"/>';
  const pauseShape = '<path d="M7 5h4v14H7zm7 0h4v14h-4z"/>';
  function setRangeFill(element, value, max) {
    const percent = Math.max(0, Math.min(100, (Number(value) / Math.max(1, Number(max))) * 100));
    element.style.background = `linear-gradient(to right, var(--accent) ${percent}%, var(--track) ${percent}%)`;
  }

  const heartShape = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 7.5 2.8C19.500 15.400 12 20 12 20Z"/></svg>';
  const subtitleCaptions = {queued:'Subtítulos en la cola',loading:'Preparando subtítulos',transcribing:'Reconociendo las voces',translating:'Traduciendo al español',error:'No se pudieron generar los subtítulos',cancelled:'Generación de subtítulos cancelada'};
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');

  function movie(id) { return state?.library?.find((item) => item.id === id); }
  function plain(value) { return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase(); }
  // Covers are vertical; the frame taken from the video is the wide backdrop.
  function frameUrl(item) { return item.frame ? `/poster/${item.id}?frame=1` : posterUrl(item); }
  function hasOwnPoster(item) { return Boolean(item.poster) && item.poster !== `${item.id}.jpg`; }
  function posterUrl(item) { return item.poster ? `/poster/${item.id}?v=${item.posterVersion || 0}` : ''; }
  function runtime(seconds) {
    const minutes = Math.round(Number(seconds) / 60);
    return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${Math.max(1,minutes)} min`;
  }
  function describe(item) { return [item.year, item.genre, item.duration ? runtime(item.duration) : '', item.height ? resolution(item) : ''].filter(Boolean).join(' · '); }
  function canResume(item) { return !item.damaged && Number(item.progress) > 30; }
  function setImage(image, url) {
    image.hidden = !url;
    if (url && image.getAttribute('src') !== url) image.src = url;
  }

  function stopPreview() {
    clearTimeout(previewTimer);
    document.querySelectorAll('.card video').forEach((video) => { video.pause(); video.removeAttribute('src'); video.load(); video.remove(); });
  }

  // A silent look at the film while the pointer rests on its card.
  function startPreview(card, item) {
    stopPreview();
    if (calm.matches || item.damaged || !item.duration || !state?.server?.code) return;
    previewTimer = setTimeout(() => {
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.src = `/media/${item.id}?token=${state.server.code}#t=${Math.floor(item.duration * 0.2)}`;
      video.addEventListener('playing', () => video.classList.add('on'));
      video.addEventListener('error', () => video.remove());
      card.querySelector('.card-frame').append(video);
      video.play().catch(() => video.remove());
    }, 700);
  }

  function createCard(item, resume) {
    const card = document.createElement('article');
    card.className = 'card';
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'card-frame';
    open.setAttribute('aria-label', `Ver detalles de ${item.title}`);
    if (item.poster) {
      const image = document.createElement('img');
      image.alt = '';
      image.loading = 'lazy';
      image.src = resume ? frameUrl(item) : posterUrl(item);
      open.append(image);
    } else {
      const fallback = document.createElement('span');
      fallback.className = 'card-fallback';
      fallback.textContent = item.title;
      open.append(fallback);
    }
    if (item.damaged) {
      const badge = document.createElement('span');
      badge.className = 'card-badge';
      badge.textContent = 'Archivo incompleto';
      open.append(badge);
    }
    const bar = document.createElement('span');
    bar.className = 'card-progress';
    bar.append(document.createElement('span'));
    open.append(bar);
    open.addEventListener('click', () => openMovie(item.id));
    const play = document.createElement('button');
    play.type = 'button';
    play.className = 'card-play';
    play.innerHTML = `<svg class="solid" viewBox="0 0 24 24" aria-hidden="true">${playShape}</svg>`;
    play.setAttribute('aria-label', `${resume ? 'Continuar' : 'Ver en la tele'}: ${item.title}`);
    play.hidden = Boolean(item.damaged);
    play.addEventListener('click', () => loadVideo(item.id, play, resume));
    const heart = document.createElement('button');
    heart.type = 'button';
    heart.className = 'card-heart';
    heart.innerHTML = heartShape;
    heart.setAttribute('aria-label', `Favorita: ${item.title}`);
    heart.addEventListener('click', () => toggleFavorite(item.id));
    const title = document.createElement('h3');
    title.textContent = item.title;
    const meta = document.createElement('p');
    card.append(open, play, heart, title, meta);
    card.addEventListener('pointerenter', (event) => { if (event.pointerType === 'mouse') startPreview(card, item); });
    card.addEventListener('pointerleave', stopPreview);
    cards.push({id:item.id,card,heart,meta,resume,bar});
    return card;
  }

  function visibleLibrary() {
    const words = plain(search).split(/\s+/).filter(Boolean);
    const list = (state?.library || []).filter((item) => {
      if (filter === 'favorites' && !item.favorite) return false;
      if (filter.startsWith('genre:') && item.genre !== filter.slice(6)) return false;
      const haystack = plain(`${item.title} ${item.year || ''} ${item.genre || ''} ${item.name}`);
      return words.every((word) => haystack.includes(word));
    });
    const order = elements.sortSelect.value;
    if (order === 'new') list.reverse();
    if (order === 'title') list.sort((a,b) => a.title.localeCompare(b.title,'es',{numeric:true}));
    if (order === 'year') list.sort((a,b) => (b.year || 0) - (a.year || 0));
    if (order === 'short') list.sort((a,b) => (a.duration || Infinity) - (b.duration || Infinity));
    return list;
  }

  function renderChips() {
    const library = state?.library || [];
    const options = [['all','Todas']];
    if (library.some((item) => item.favorite)) options.push(['favorites','Favoritas']);
    [...new Set(library.map((item) => item.genre).filter(Boolean))].sort((a,b) => a.localeCompare(b,'es')).forEach((genre) => options.push([`genre:${genre}`,genre]));
    if (!options.some(([value]) => value === filter)) filter = 'all';
    elements.genreChips.hidden = options.length < 2;
    const focused = document.activeElement?.dataset?.filter;
    elements.genreChips.replaceChildren(...options.map(([value,label]) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip';
      chip.dataset.filter = value;
      chip.textContent = label;
      chip.setAttribute('aria-pressed',String(value === filter));
      chip.addEventListener('click', () => { filter = value; renderLibrary(); });
      return chip;
    }));
    if (focused) Array.from(elements.genreChips.children).find((chip) => chip.dataset.filter === focused)?.focus();
  }

  function emptyMessage(title, detail, label, action) {
    const box = document.createElement('div');
    box.className = 'empty';
    const heading = document.createElement('h3');
    heading.textContent = title;
    const text = document.createElement('p');
    text.textContent = detail;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button primary';
    button.textContent = label;
    button.addEventListener('click', action);
    box.append(heading,text,button);
    return box;
  }

  function dropCards(resume) {
    for (let index = cards.length - 1; index >= 0; index -= 1) if (cards[index].resume === resume) cards.splice(index,1);
  }

  function renderLibrary() {
    const library = state?.library || [];
    // Playback progress must not rebuild cards under the pointer or the focus.
    const key = (item) => [item.id,item.title,item.year,item.genre,item.poster,item.posterVersion,item.frame,item.damaged,item.duration,item.preparing,item.playError];
    const signature = JSON.stringify([library.map((item) => [...key(item),filter === 'favorites' && item.favorite]),library.some((item) => item.favorite),filter,search,elements.sortSelect.value,view]);
    if (signature !== librarySignature) {
      stopPreview();
      renderChips();
      const list = visibleLibrary();
      dropCards(false);
      elements.libraryCount.textContent = library.length ? String(list.length) : '';
      elements.surpriseButton.hidden = library.filter((item) => !item.damaged).length < 2;
      if (!library.length) elements.libraryList.replaceChildren(emptyMessage('Tu catálogo está vacío','Arrastra una película hasta aquí o elígela en tu laptop. Se queda en tu equipo.','Agregar película',selectFiles));
      else if (!list.length) elements.libraryList.replaceChildren(emptyMessage('No hay resultados','Prueba con otra palabra o quita el filtro.','Ver todas', () => { filter = 'all'; search = ''; elements.searchInput.value = ''; renderLibrary(); }));
      else if (view === 'grid') elements.libraryList.replaceChildren(...list.map((item) => createCard(item,false)));
      const discs = view === 'discs' && list.length > 0;
      elements.hero.hidden = !discs;
      elements.libraryList.hidden = discs;
      if (discs) {
        const recent = list.filter((item) => item.lastWatched && !item.damaged).sort((a,b) => b.lastWatched - a.lastWatched)[0];
        carousel.setItems(list.map(discItem),(currentItem() || recent || list.find((item) => !item.damaged) || list[0]).id);
      }
      document.querySelectorAll('[data-view]').forEach((button) => button.setAttribute('aria-pressed',String(button.dataset.view === view)));
      librarySignature = JSON.stringify([library.map((item) => [...key(item),filter === 'favorites' && item.favorite]),library.some((item) => item.favorite),filter,search,elements.sortSelect.value,view]);
    }
    const started = library.filter(canResume).sort((a,b) => (b.lastWatched || 0) - (a.lastWatched || 0)).slice(0,8);
    const nextContinue = JSON.stringify(started.map(key));
    if (nextContinue !== continueSignature) {
      continueSignature = nextContinue;
      dropCards(true);
      elements.continueSection.hidden = !started.length;
      elements.continueList.replaceChildren(...started.map((item) => createCard(item,true)));
    }
    updateCards();
    renderHero();
    renderMovie();
    notifySubtitles();
  }

  function updateCards() {
    cards.forEach((refs) => {
      const item = movie(refs.id);
      if (!item) return;
      const total = Number(item.duration) || 0;
      refs.card.classList.toggle('current',item.id === state.currentId);
      refs.heart.classList.toggle('on',Boolean(item.favorite));
      refs.heart.setAttribute('aria-pressed',String(Boolean(item.favorite)));
      const left = total - Number(item.progress || 0);
      refs.meta.textContent = refs.resume && total ? `Quedan ${runtime(left)}` : describe(item) || formatSize(item.size);
      refs.bar.hidden = !canResume(item) || !total;
      refs.bar.firstChild.style.width = total ? `${Math.min(100,item.progress / total * 100)}%` : '0';
    });
  }

  function discItem(item) {
    const credits = [['Año',item.year],['Género',item.genre],['Duración',item.duration ? runtime(item.duration) : ''],['Calidad',item.height ? resolution(item) : ''],['Subtítulos',item.subtitles?.status === 'ready' ? 'Español' : ''],['Estado',item.damaged ? 'Archivo incompleto' : item.preparing ? 'Preparando sonido' : '']];
    return {id:item.id,title:item.title,src:posterUrl(item) || undefined,credits:credits.filter((row) => row[1]).map(([label,value]) => ({label,value:String(value)}))};
  }

  const carousel = window.CineDiscs(elements.discRoot,{onSelect:(item) => openMovie(item.id),onChange:() => renderHero()});

  function renderHero() {
    const item = !elements.hero.hidden && movie(carousel.activeId());
    if (!item) return;
    elements.heroPlay.hidden = Boolean(item.damaged);
    elements.heroHere.hidden = Boolean(item.damaged);
    elements.heroHereText.textContent = canResume(item) ? `Continuar en ${formatTime(item.progress)}` : 'Ver aquí';
  }

  function openMovie(id) {
    const item = movie(id);
    if (!item) return;
    stopPreview();
    movieId = id;
    elements.movieEdit.open = Boolean(item.damaged);
    elements.metaTitle.value = item.title;
    elements.metaYear.value = item.year || '';
    elements.metaGenre.value = item.genre || '';
    elements.metaSynopsis.value = item.synopsis || '';
    renderMovie();
    if (!elements.movieDialog.open) elements.movieDialog.showModal();
    elements.movieDialog.scrollTop = 0;
  }

  function renderMovie() {
    const item = movieId && movie(movieId);
    if (!item) { if (elements.movieDialog.open) elements.movieDialog.close(); return; }
    setImage(elements.movieImage,frameUrl(item));
    setImage(elements.moviePoster,hasOwnPoster(item) ? posterUrl(item) : '');
    elements.movieTitle.textContent = item.title;
    elements.movieMeta.textContent = describe(item);
    elements.movieDamaged.hidden = !item.damaged;
    elements.movieSynopsis.textContent = item.synopsis || '';
    elements.movieSynopsis.hidden = !item.synopsis;
    elements.movieResume.hidden = !canResume(item);
    elements.movieResumeText.textContent = 'Continuar en la tele';
    elements.movieHere.hidden = Boolean(item.damaged);
    elements.movieHereText.textContent = canResume(item) ? `Continuar en ${formatTime(item.progress)}` : 'Ver aquí';
    elements.moviePlay.hidden = Boolean(item.damaged);
    elements.moviePlayText.textContent = canResume(item) ? 'En la tele desde el inicio' : 'Ver en la tele';
    elements.movieFavorite.textContent = item.favorite ? '♥ Favorita' : '♡ Favorita';
    elements.movieFavorite.setAttribute('aria-pressed',String(Boolean(item.favorite)));
    const sub = item.subtitles || {};
    const busy = subtitleBusyStatuses.has(sub.status);
    elements.movieSubtitles.hidden = Boolean(item.damaged);
    elements.movieSubtitlesText.textContent = busy ? 'Ver progreso' : sub.status === 'ready' ? 'Subtítulos listos' : 'Crear subtítulos';
    const percent = ['transcribing','translating'].includes(sub.status) && Number.isFinite(Number(sub.progress)) ? ` · ${Math.floor(sub.progress)}%` : '';
    elements.movieSubtitleStatus.textContent = subtitleCaptions[sub.status] ? subtitleCaptions[sub.status] + percent : '';
    const audioName = {aac:'AAC',mp3:'MP3',opus:'Opus',vorbis:'Vorbis',flac:'FLAC',ac3:'Dolby Digital',eac3:'Dolby Digital Plus',dts:'DTS',truehd:'Dolby TrueHD'}[item.audioCodec] || String(item.audioCodec || '').toUpperCase();
    elements.movieFile.textContent = [item.name,formatSize(item.size),item.width ? `${item.width} × ${item.height}` : '',item.duration ? `${(item.size * 8 / item.duration / 1e6).toFixed(1).replace('.',',')} Mb/s` : '',item.videoCodec ? String(item.videoCodec).toUpperCase() : '',item.damaged ? '' : item.audioCodec ? `Sonido ${audioName}` : 'Sin sonido',item.damaged ? '' : item.converted ? 'Imagen original sin comprimir, sonido preparado para el navegador' : 'Calidad original, sin comprimir',item.preparing ? `Preparando sonido: ${item.prepareProgress || 0}%` : '',item.playError || ''].filter(Boolean).join(' · ');
  }

  function notifySubtitles() {
    state.library.forEach((item) => {
      const status = item.subtitles?.status || 'none';
      const previous = subtitleHistory.get(item.id);
      if (previous && previous !== status && status === 'ready') showToast(`Subtítulos en español listos: ${item.title}`);
      if (previous && previous !== status && status === 'error' && subtitleVideoId !== item.id) showToast(`No se pudieron generar los subtítulos de ${item.title}. Abre su ficha para ver el detalle.`,true);
      subtitleHistory.set(item.id,status);
    });
  }

  async function toggleFavorite(id) {
    const item = movie(id);
    if (!item) return;
    try { await api('/api/meta',{id,favorite:!item.favorite}); await poll(true); }
    catch (error) { showError(error.message); }
  }

  function applyTheme(theme) {
    if (document.documentElement.dataset.theme !== theme) document.documentElement.dataset.theme = theme;
    document.querySelectorAll('[data-theme-choice]').forEach((button) => button.setAttribute('aria-pressed',String(button.dataset.themeChoice === theme)));
  }

  function subtitleItem() { return state?.library?.find((item) => String(item.id) === String(subtitleVideoId)); }

  function openSubtitles(id, trigger) {
    const item = state?.library?.find((video) => String(video.id) === String(id));
    if (!item) return;
    subtitleVideoId = id;
    subtitleReturnFocus = trigger || document.activeElement;
    const sub = item.subtitles || {};
    elements.subtitleLanguage.value = Array.from(elements.subtitleLanguage.options).some((option) => option.value === sub.sourceLanguage) ? sub.sourceLanguage : 'auto';
    elements.subtitleQuality.value = sub.quality === 'balanced' ? 'balanced' : 'high';
    subtitleRequestError = '';
    elements.subtitleError.hidden = true;
    renderSubtitles();
    if (!elements.subtitleDialog.open) elements.subtitleDialog.showModal();
  }

  function closeSubtitles() { elements.subtitleDialog.close(); }

  function renderSubtitles() {
    if (subtitleVideoId === null) return;
    const item = subtitleItem();
    if (!item) { if (elements.subtitleDialog.open) closeSubtitles(); return; }
    const sub = item.subtitles || {};
    const engine = state?.server?.subtitles || {};
    const busy = subtitleBusyStatuses.has(sub.status);
    const ready = sub.status === 'ready';
    const failed = sub.status === 'error';
    const available = engine.available !== false;
    const preparing = !available && Boolean(engine.installing);
    const engineError = !available && engine.error;
    const focusedControl = document.activeElement;
    const titles = {queued:'En la cola de generación',loading:'Preparando los modelos',transcribing:'Reconociendo las voces',translating:'Traduciendo al español',ready:'Subtítulos en español listos',error:'No se pudieron generar',cancelled:'Generación cancelada'};
    elements.subtitleVideoName.textContent = item.title;
    elements.subtitleVideoName.title = item.name;
    elements.subtitleSettings.disabled = busy || subtitleActionPending || preparing;
    elements.subtitleQualityHint.textContent = elements.subtitleQuality.value === 'balanced' ? 'Usa menos recursos y termina antes; puede cometer más errores.' : 'Prioriza el reconocimiento de las voces y los acentos. Puede tardar más.';
    elements.subtitleStatusPanel.hidden = !busy && !ready && !failed && sub.status !== 'cancelled' && available;
    elements.subtitleStatusPanel.dataset.status = sub.status || (!available ? 'loading' : 'none');
    elements.subtitleStatusIcon.textContent = ready ? '✓' : failed || engineError ? '!' : 'CC';
    elements.subtitleStatusIcon.classList.toggle('working',busy || preparing);
    elements.subtitleStatusTitle.textContent = titles[sub.status] || (!available ? (preparing ? 'Preparando el motor local' : 'Prepara el motor una sola vez') : 'Listo para generar');
    const fallbackMessage = {queued:'Se procesará cuando termine el video anterior.',loading:'La primera descarga puede tardar. Mantén Cine Local abierto.',transcribing:'Analizando el audio y sincronizando las frases con el video.',translating:'Convirtiendo el texto al español y conservando los tiempos.',ready:'Ya puedes verlos sobre el video en tu televisor.',cancelled:'Puedes volver a generar los subtítulos cuando quieras.',error:'Revisa el detalle y vuelve a intentarlo.'};
    elements.subtitleStatusMessage.textContent = sub.message || fallbackMessage[sub.status] || (!available ? (engine.message || 'Instala los componentes necesarios para reconocer las voces en esta laptop.') : '');
    const rawProgress = sub.progress === null || sub.progress === undefined ? null : Number(sub.progress);
    const determinate = busy && ['transcribing','translating'].includes(sub.status) && Number.isFinite(rawProgress);
    const progress = determinate ? Math.floor(Math.max(0,Math.min(100,rawProgress))) : null;
    elements.subtitleProgress.hidden = !busy && !preparing;
    elements.subtitleProgress.classList.toggle('indeterminate',!determinate);
    if (determinate) elements.subtitleProgress.setAttribute('aria-valuenow',String(progress));
    else elements.subtitleProgress.removeAttribute('aria-valuenow');
    elements.subtitleProgress.setAttribute('aria-valuetext',determinate ? `${progress}%` : (preparing ? 'Preparando el motor' : (titles[sub.status] || 'Preparando')));
    elements.subtitleProgressFill.style.width = determinate ? `${progress}%` : '';
    elements.subtitlePercent.textContent = determinate ? `${progress}%` : '';
    elements.subtitleBackgroundNote.hidden = !busy && !preparing;
    elements.subtitleReadyMeta.hidden = !ready;
    const count = Number(sub.cueCount ?? sub.cues?.length ?? sub.count) || 0;
    elements.subtitleReadyMeta.textContent = `Español${count ? ` · ${count} fragmentos sincronizados` : ''}`;
    elements.subtitleReadyControls.hidden = !ready;
    if (ready && !subtitleActionPending) elements.subtitleEnabled.checked = Boolean(sub.enabled);
    elements.subtitleEnabled.disabled = subtitleActionPending;
    elements.subtitleDownload.href = `/api/subtitles/download?id=${encodeURIComponent(item.id)}&format=srt`;
    elements.subtitleDownload.download = `${item.name.replace(/\.[^.]+$/,'')}.es.srt`;
    elements.subtitleImportButton.hidden = busy;
    elements.subtitleImportButton.disabled = subtitleActionPending;
    elements.subtitleGenerateButton.hidden = busy || !available;
    elements.subtitleGenerateButton.disabled = subtitleActionPending;
    elements.subtitleGenerateText.textContent = subtitleActionPending ? 'Un momento…' : ready ? 'Generar de nuevo' : failed || sub.status === 'cancelled' ? 'Volver a intentar' : 'Generar subtítulos';
    elements.subtitleSetupButton.hidden = available || preparing || busy;
    elements.subtitleSetupButton.disabled = subtitleActionPending;
    elements.subtitleCancelButton.hidden = !busy;
    elements.subtitleCancelButton.disabled = subtitleActionPending;
    const errorText = subtitleRequestError || (failed && sub.error ? (typeof sub.error === 'string' ? sub.error : 'No se pudo procesar el audio. Inténtalo otra vez.') : '') || (engineError ? (typeof engineError === 'string' ? engineError : 'No se pudo preparar el motor. Inténtalo otra vez.') : '');
    elements.subtitleError.textContent = errorText;
    elements.subtitleError.hidden = !errorText;
    if (elements.subtitleDialog.open && !subtitleActionPending && focusedControl?.closest('#subtitleDialog') && (focusedControl.hidden || focusedControl.closest('[hidden]'))) {
      if (ready) elements.subtitleEnabled.focus();
      else if (busy) elements.subtitleCancelButton.focus();
      else if (!elements.subtitleGenerateButton.hidden) elements.subtitleGenerateButton.focus();
      else elements.subtitleDoneButton.focus();
    }
  }

  async function subtitleAction(path, body, success) {
    if (subtitleActionPending) return;
    subtitleActionPending = true;
    const trigger = document.activeElement;
    subtitleRequestError = '';
    elements.subtitleError.hidden = true;
    renderSubtitles();
    try {
      await api(path,body);
      await poll(true);
      if (success) showToast(success);
    } catch (error) {
      subtitleRequestError = error.message;
      showToast(error.message,true);
    } finally {
      subtitleActionPending = false;
      renderSubtitles();
      if (elements.subtitleDialog.open && (trigger === elements.subtitleGenerateButton || trigger === elements.subtitleSetupButton)) {
        if (!elements.subtitleCancelButton.hidden) elements.subtitleCancelButton.focus();
        else if (elements.subtitleGenerateButton.hidden) elements.subtitleDoneButton.focus();
      }
    }
  }

  function renderConnections() {
    const server = state.server || {};
    const urls = server.urls || [];
    const localReceiverUrl = server.localUrl && server.code ? `${server.localUrl.replace(/\/$/,'')}/tv/${server.code}` : '';
    tvUrl = urls[0] || localReceiverUrl;
    elements.tvAddress.textContent = tvUrl || 'No se encontró una dirección de red.';
    elements.copyButton.disabled = !tvUrl;
    if (tvUrl) {
      elements.openTvButton.href = tvUrl;
      elements.openTvButton.setAttribute('aria-disabled','false');
    }
    const active = receivers();
    const localOnly = active.length && active.every((receiver) => receiver.isLocal);
    const text = !active.length ? 'Sin conectar' : localOnly ? 'Prueba local conectada' : active.length > 1 ? `${active.length} pantallas conectadas` : 'Pantalla conectada';
    elements.tvStatus.textContent = text;
    elements.tvButton.classList.toggle('connected', Boolean(active.length));
    const receiver = activeReceiver();
    elements.tvDescription.textContent = active.length ? (receiver?.buffering ? 'La pantalla está cargando el video. Un momento…' : (receiver?.width && receiver?.height ? `Video decodificado a ${receiver.width} × ${receiver.height}. La resolución final depende del televisor.` : 'La pantalla está lista. Elige un video de tu biblioteca y pulsa reproducir.')) : (urls.length ? 'Abre el navegador de tu LG e ingresa esta dirección.' : 'Conecta la laptop y tu LG a la misma red. Esta dirección solo permite una prueba en la laptop.');
    const addressesSignature = urls.join('|');
    if (elements.networkAddresses.dataset.urls !== addressesSignature) {
      elements.networkAddresses.dataset.urls = addressesSignature;
      elements.networkAddresses.replaceChildren();
      urls.slice(1).forEach((url) => {
        const link = document.createElement('a');
        link.href = url;
        link.textContent = url;
        link.target = '_blank';
        link.rel = 'noopener';
        elements.networkAddresses.append(link);
      });
    }
    elements.networkDetails.hidden = urls.length < 2;
  }

  function renderPlayback() {
    const item = currentItem();
    const playback = state.playback || {};
    const receiver = activeReceiver();
    const playing = Boolean(playback.playing);
    const total = duration();
    const current = position();
    elements.nowTitle.textContent = item?.title || 'Elige una película';
    document.body.classList.toggle('idle',!item);
    elements.nowIcon.style.backgroundImage = item?.poster ? `url("${frameUrl(item)}")` : '';
    elements.nowIcon.classList.toggle('has-poster',Boolean(item?.poster));
    elements.nowTitle.title = item?.title || '';
    elements.nowMeta.textContent = item ? [resolution(item) === 'ORIGINAL' ? 'Calidad original' : `${item.width} × ${item.height}`, item.duration ? formatTime(item.duration) : null, formatSize(item.size)].filter(Boolean).join(' · ') : '';
    elements.nowMeta.title = item ? `Archivo original: ${item.width && item.height ? `${item.width} × ${item.height}` : 'resolución sin detectar'}.${receiver?.width && receiver?.height ? ` Video decodificado en la pantalla conectada: ${receiver.width} × ${receiver.height}.` : ''}` : '';
    elements.nowLabel.textContent = item ? (receiver ? (playing ? 'En tu tele' : 'En pausa') : 'Esperando a tu televisor') : 'Tu tele';
    elements.qualityBadge.textContent = item ? (resolution(item) === 'ORIGINAL' ? 'ORIGINAL' : `${resolution(item)} ORIGINAL`) : 'ORIGINAL';
    [elements.playButton,elements.backButton,elements.forwardButton,elements.stopButton,elements.seek,elements.volume,elements.muteButton].forEach((element) => { element.disabled = !item; });
    elements.seek.disabled = !item || !total;
    elements.playButton.setAttribute('aria-label', playing ? 'Pausar' : 'Reproducir');
    elements.playButton.title = playing ? 'Pausar' : 'Reproducir';
    elements.playIcon.innerHTML = playing ? pauseShape : playShape;
    elements.playButton.disabled = !item;
    elements.elapsed.textContent = formatTime(seekDragging ? elements.seek.value : current);
    elements.duration.textContent = formatTime(total);
    if (!seekDragging && document.activeElement !== elements.seek) {
      elements.seek.max = String(total || 100);
      elements.seek.value = String(Math.min(current, total || 100));
      setRangeFill(elements.seek, current, total || 100);
    }
    if (!volumeDragging && document.activeElement !== elements.volume) {
      elements.volume.value = String(playback.volume ?? 1);
      setRangeFill(elements.volume, playback.volume ?? 1, 1);
    }
    const muted = Number(playback.volume) === 0;
    elements.muteButton.setAttribute('aria-label', muted ? 'Restaurar volumen' : 'Silenciar');
    elements.muteButton.title = muted ? 'Restaurar volumen' : 'Silenciar';
    if (receiver?.error && elements.inlineError.textContent !== receiver.error) showError(receiver.error);
  }

  let pollAgain = null;
  async function poll(fresh) {
    // After an action, wait for a state that already includes it.
    if (polling) { if (fresh) { await pollAgain; return poll(true); } return; }
    polling = true;
    let done;
    pollAgain = new Promise((resolve) => { done = resolve; });
    try {
      state = await api('/api/state');
      failedPolls = 0;
      elements.serverStatus.hidden = true;
      applyTheme(state.theme || 'logo');
      renderLibrary();
      renderConnections();
      renderPlayback();
      renderSubtitles();
    } catch (error) {
      failedPolls += 1;
      if (failedPolls >= 3) { elements.serverStatusText.textContent = error.message; elements.serverStatus.hidden = false; }
    } finally { polling = false; done(); }
  }

  function selectFiles() { elements.uploadInput.click(); }

  async function command(action, value) {
    if (!currentItem()) return;
    try {
      const payload = {action};
      if (value !== undefined) payload.value = value;
      await api('/api/command', payload);
      await poll(true);
    } catch (error) { showError(error.message); }
  }

  // Plays a film inside the app, on this laptop. The TV keeps its own session.
  let localId = null;
  let localTimer = null;
  let localQuiet = null;
  let localSaved = 0;
  function saveLocal(final = false) {
    const video = elements.localVideo;
    if (!localId || !video.currentTime || (!final && Math.abs(video.currentTime - localSaved) < 10)) return Promise.resolve();
    localSaved = video.currentTime;
    return api('/api/progress',{id:localId,position:video.currentTime,duration:Number.isFinite(video.duration) ? video.duration : 0,final}).catch(() => {});
  }
  function showLocalBar() {
    elements.localPlayer.classList.remove('quiet');
    clearTimeout(localQuiet);
    localQuiet = setTimeout(() => elements.localPlayer.classList.toggle('quiet',!elements.localVideo.paused),3000);
  }
  function startLocalFilm(skipped = false, tries = 0) {
    const video = elements.localVideo;
    clearTimeout(localTimer);
    if (!localId || elements.localPresentation.hidden || elements.localPresentation.classList.contains('leaving')) return;
    if (video.readyState < 3 && !skipped && tries < 50) { localTimer = setTimeout(() => startLocalFilm(false,tries + 1),100); return; }
    // The logo dissolves while picture and sound rise together.
    const goal = video.volume;
    const began = performance.now();
    const fade = () => {
      const amount = Math.min(1,(performance.now() - began) / 1100);
      video.volume = goal * amount;
      if (amount < 1 && localId) setTimeout(fade,50);
      else video.volume = goal;
    };
    fade();
    elements.localPresentation.classList.add('leaving');
    localTimer = setTimeout(() => { elements.localPresentation.hidden = true; },1100);
    video.focus({preventScroll:true});
    video.play().catch(() => {});
    showLocalBar();
  }
  function playHere(id) {
    const item = movie(id);
    if (!item || item.damaged) return;
    if (item.preparing) { showToast(`Se está preparando el sonido de esta película: ${item.prepareProgress || 0}%. Solo se hace una vez.`); return; }
    stopPreview();
    elements.localGreeting.textContent = state.greeting ? `Bienvenidos, ${state.greeting}` : '';
    const video = elements.localVideo;
    const token = encodeURIComponent(state.server.code);
    localId = id;
    localSaved = 0;
    elements.localTitle.textContent = item.title;
    elements.localProblem.hidden = true;
    elements.localRestart.hidden = !canResume(item);
    video.replaceChildren();
    if (item.subtitles?.status === 'ready') {
      const track = document.createElement('track');
      Object.assign(track,{kind:'subtitles',label:'Español',srclang:'es',default:item.subtitles.enabled !== false,src:`/subtitles/${id}.vtt?token=${token}&v=${encodeURIComponent(item.subtitles.version || '')}`});
      video.append(track);
    }
    video.src = `/media/${id}?token=${token}`;
    if (canResume(item)) video.addEventListener('loadedmetadata', () => { video.currentTime = item.progress; },{once:true});
    elements.localPresentation.classList.remove('leaving');
    elements.localPresentation.hidden = false;
    if (elements.movieDialog.open) elements.movieDialog.close();
    if (!elements.localPlayer.open) elements.localPlayer.showModal();
    elements.localSkip.focus({preventScroll:true});
    clearTimeout(localTimer);
    localTimer = setTimeout(startLocalFilm,matchMedia('(prefers-reduced-motion: reduce)').matches ? 1500 : 3300);
  }
  elements.localPlayer.addEventListener('close', () => {
    const video = elements.localVideo;
    clearTimeout(localTimer);
    clearTimeout(localQuiet);
    video.pause();
    const saved = saveLocal(true);
    localId = null;
    video.removeAttribute('src');
    video.replaceChildren();
    video.load();
    saved.then(() => poll(true));
  });
  elements.localClose.addEventListener('click', () => elements.localPlayer.close());
  elements.localSkip.addEventListener('click', () => startLocalFilm(true));
  elements.localRestart.addEventListener('click', () => { elements.localVideo.currentTime = 0; elements.localRestart.hidden = true; });
  elements.localPlayer.addEventListener('pointermove',showLocalBar);
  elements.localPlayer.addEventListener('keydown',showLocalBar);
  elements.localVideo.addEventListener('timeupdate', () => saveLocal());
  elements.localVideo.addEventListener('pause',showLocalBar);
  elements.localVideo.addEventListener('ended', () => saveLocal(true));
  elements.localVideo.addEventListener('error', () => {
    if (!localId) return;
    clearTimeout(localTimer);
    elements.localPresentation.hidden = true;
    elements.localProblemText.textContent = 'Este navegador no puede abrir el video. Suele pasar con archivos MKV o HEVC. Prueba con un MP4 (H.264 y AAC).';
    elements.localProblem.hidden = false;
    elements.localClose.focus();
  });
  window.addEventListener('pagehide', () => { saveLocal(true); });

  async function loadVideo(id, button, resume = false) {
    if (commandPending) return;
    commandPending = true;
    button.disabled = true;
    elements.inlineError.hidden = true;
    try {
      await api('/api/start', {id,resume});
      carousel.show(id);
      await poll(true);
      if (elements.movieDialog.open) elements.movieDialog.close();
      if (!receivers().length) { showToast('Película preparada. Falta conectar la tele.'); if (!elements.tvDialog.open) elements.tvDialog.showModal(); }
      else showToast('Enviada a la tele.');
    } catch (error) { showError(error.message); }
    finally { commandPending = false; button.disabled = false; }
  }

  elements.lgShortcutButton.addEventListener('click', () => {
    const expanded = elements.lgShortcutButton.getAttribute('aria-expanded') !== 'true';
    elements.lgShortcutButton.setAttribute('aria-expanded',String(expanded));
    elements.lgShortcutHelp.hidden = !expanded;
  });
  elements.subtitleCloseButton.addEventListener('click',closeSubtitles);
  elements.subtitleDoneButton.addEventListener('click',closeSubtitles);
  elements.subtitleDialog.addEventListener('close', () => {
    if (subtitleReturnFocus?.isConnected) subtitleReturnFocus.focus({preventScroll:true});
  });
  elements.subtitleDialog.addEventListener('click', (event) => {
    if (event.target !== elements.subtitleDialog) return;
    const bounds = elements.subtitleDialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) closeSubtitles();
  });
  elements.subtitleQuality.addEventListener('change',renderSubtitles);
  elements.subtitleForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const item = subtitleItem();
    if (!item || subtitleBusyStatuses.has(item.subtitles?.status)) return;
    subtitleAction('/api/subtitles/generate',{id:item.id,language:elements.subtitleLanguage.value,quality:elements.subtitleQuality.value,force:item.subtitles?.status === 'ready'},'Generación iniciada. Puedes seguir usando el reproductor.');
  });
  elements.subtitleSetupButton.addEventListener('click', () => subtitleAction('/api/subtitles/setup',{},'Preparación iniciada. Mantén Cine Local abierto.'));
  elements.subtitleCancelButton.addEventListener('click', () => {
    const item = subtitleItem();
    if (item) subtitleAction('/api/subtitles/cancel',{id:item.id},'Generación cancelada.');
  });
  elements.subtitleEnabled.addEventListener('change', () => {
    const item = subtitleItem();
    if (item) subtitleAction('/api/subtitles/toggle',{id:item.id,enabled:elements.subtitleEnabled.checked});
  });
  elements.addButton.addEventListener('click', selectFiles);
  const isSubtitle = (file) => /\.(srt|vtt)$/i.test(file.name);
  const stem = (name) => name.replace(/\.[^.]+$/,'').toLowerCase();
  async function importSubtitle(id, file) {
    const response = await fetch(`/api/subtitles/import?id=${encodeURIComponent(id)}&name=${encodeURIComponent(file.name)}`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:file});
    const answer = await response.json();
    if (!response.ok) throw new Error(answer.error || 'No se pudieron cargar los subtítulos.');
  }

  async function uploadFiles(all) {
    // "Peli.srt" or "Peli.es.srt" goes with "Peli.mp4".
    const captions = all.filter(isSubtitle);
    const files = all.filter((file) => !isSubtitle(file));
    const captionFor = (name) => captions.find((file) => [stem(name),`${stem(name)}.es`,`${stem(name)}.spa`].includes(stem(file.name)));
    if (!files.length && captions.length) {
      try {
        let count = 0;
        for (const item of state.library) { const file = captionFor(item.name); if (file) { await importSubtitle(item.id,file); count += 1; } }
        if (!count) throw new Error('El archivo de subtítulos debe llamarse igual que la película. También puedes cargarlo desde Detalles → Subtítulos.');
        await poll(true);
        showToast('Subtítulos cargados.');
      } catch (error) { showError(error.message); }
      elements.uploadInput.value = '';
      return;
    }
    if (!files.length) return;
    if (uploading) { showToast('Espera a que termine la subida actual.',true); return; }
    uploading = true;
    elements.addButton.disabled = true;
    elements.inlineError.hidden = true;
    elements.uploadPanel.hidden = false;
    let damaged = null;
    try {
      for (let index = 0; index < files.length; index += 1) {
        const file = files[index];
        const label = (percent) => {
          elements.uploadProgress.textContent = percent >= 100 ? `Revisando ${file.name}…` : `Agregando ${files.length > 1 ? `${index + 1} de ${files.length}: ` : ''}${file.name} · ${percent}%`;
          elements.uploadBar.style.width = `${percent}%`;
        };
        label(0);
        const result = await new Promise((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open('POST', `/api/upload?name=${encodeURIComponent(file.name)}`);
          xhr.setRequestHeader('Content-Type', 'application/octet-stream');
          xhr.upload.onprogress = (event) => { if (event.lengthComputable) label(Math.floor(event.loaded / event.total * 100)); };
          xhr.onload = () => {
            let answer;
            try { answer = JSON.parse(xhr.responseText); } catch (_) { reject(new Error('El servidor respondió con un resultado inválido.')); return; }
            if (xhr.status < 200 || xhr.status >= 300 || answer.error) reject(new Error(answer.error || 'No se pudo agregar el video.'));
            else resolve(answer);
          };
          xhr.onerror = () => reject(new Error(`No se pudo agregar ${file.name}. Si todavía se está descargando, espera a que termine.`));
          xhr.send(file);
        });
        if (result.added?.[0]?.damaged) damaged = result.added[0];
        const caption = captionFor(file.name);
        if (caption && result.added?.[0]) await importSubtitle(result.added[0].id,caption);
      }
      await poll(true);
      if (damaged) { openMovie(damaged.id); showToast(`${damaged.name} está incompleto o dañado. Si aún se descargaba, espera y súbelo otra vez.`,true); }
      else showToast(files.length === 1 ? 'Película agregada al catálogo.' : `${files.length} películas agregadas al catálogo.`);
    } catch (error) { showError(error.message); await poll(true); }
    finally {
      uploading = false;
      elements.addButton.disabled = false;
      elements.uploadInput.value = '';
      elements.uploadPanel.hidden = true;
    }
  }
  elements.uploadInput.addEventListener('change', () => uploadFiles(Array.from(elements.uploadInput.files || [])));
  const carriesFiles = (event) => Array.from(event.dataTransfer?.types || []).includes('Files');
  window.addEventListener('dragenter', (event) => { if (carriesFiles(event)) elements.dropZone.hidden = false; });
  window.addEventListener('dragover', (event) => { if (carriesFiles(event)) event.preventDefault(); });
  window.addEventListener('dragleave', (event) => { if (!event.relatedTarget) elements.dropZone.hidden = true; });
  window.addEventListener('drop', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    elements.dropZone.hidden = true;
    uploadFiles(Array.from(event.dataTransfer.files));
  });

  elements.searchInput.addEventListener('input', () => { search = elements.searchInput.value; if (state) renderLibrary(); });
  elements.sortSelect.addEventListener('change', () => { if (state) renderLibrary(); });
  elements.surpriseButton.addEventListener('click', () => {
    if (view !== 'discs' || filter !== 'all' || search) { view = 'discs'; filter = 'all'; search = ''; elements.searchInput.value = ''; renderLibrary(); }
    const options = state.library.filter((item) => !item.damaged && item.id !== carousel.activeId());
    if (!options.length) return;
    carousel.show(options[Math.floor(Math.random() * options.length)].id);
    elements.heroHere.focus({preventScroll:true});
  });
  document.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => {
    view = button.dataset.view;
    try { localStorage.setItem('cine-view',view); } catch (_) {}
    if (state) renderLibrary();
  }));
  elements.heroHere.addEventListener('click', () => playHere(carousel.activeId()));
  elements.movieHere.addEventListener('click', () => playHere(movieId));
  elements.heroPlay.addEventListener('click', () => { const item = movie(carousel.activeId()); if (item) loadVideo(item.id,elements.heroPlay,canResume(item)); });
  elements.heroDetails.addEventListener('click', () => openMovie(carousel.activeId()));
  elements.movieClose.addEventListener('click', () => elements.movieDialog.close());
  elements.movieDialog.addEventListener('close', () => { movieId = null; });
  elements.moviePlay.addEventListener('click', () => loadVideo(movieId,elements.moviePlay));
  elements.movieResume.addEventListener('click', () => loadVideo(movieId,elements.movieResume,true));
  elements.movieFavorite.addEventListener('click', () => toggleFavorite(movieId));
  elements.movieSubtitles.addEventListener('click', () => openSubtitles(movieId,elements.movieSubtitles));
  elements.metaForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      await api('/api/meta',{id:movieId,title:elements.metaTitle.value,year:elements.metaYear.value || null,genre:elements.metaGenre.value,synopsis:elements.metaSynopsis.value});
      await poll(true);
      elements.movieEdit.open = false;
      showToast('Ficha guardada.');
    } catch (error) { showError(error.message); }
  });
  elements.posterButton.addEventListener('click', () => elements.posterInput.click());
  elements.posterInput.addEventListener('change', async () => {
    const file = elements.posterInput.files?.[0];
    const id = movieId;
    elements.posterInput.value = '';
    if (!file || !id) return;
    try {
      const response = await fetch(`/api/poster?id=${id}`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:file});
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      await poll(true);
      showToast('Portada cambiada.');
    } catch (error) { showError(error.message || 'No se pudo cambiar la portada.'); }
  });
  elements.movieRemove.addEventListener('click', async () => {
    const item = movie(movieId);
    if (!item || !window.confirm(`¿Quitar «${item.title}» del catálogo? El archivo de video se queda en tu laptop.`)) return;
    try { await api('/api/remove',{id:item.id}); elements.movieDialog.close(); await poll(true); showToast('Quitada del catálogo. El archivo sigue en tu laptop.'); }
    catch (error) { showError(error.message); }
  });
  elements.tvButton.addEventListener('click', () => elements.tvDialog.showModal());
  elements.tvClose.addEventListener('click', () => elements.tvDialog.close());
  [elements.movieDialog,elements.tvDialog].forEach((dialog) => dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
  }));
  document.querySelectorAll('[data-theme-choice]').forEach((button) => button.addEventListener('click', async () => {
    try { await api('/api/theme',{theme:button.dataset.themeChoice}); applyTheme(button.dataset.themeChoice); await poll(true); }
    catch (error) { showError(error.message); }
  }));
  document.addEventListener('keydown', (event) => {
    if (event.key === '/' && !document.querySelector('dialog[open]') && !/^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) { event.preventDefault(); elements.searchInput.focus(); }
  });
  elements.greetingForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    try { await api('/api/greeting',{greeting:elements.greetingInput.value}); await poll(true); showToast('Saludo guardado.'); }
    catch (error) { showToast(error.message,true); }
  });
  elements.tvButton.addEventListener('click', () => { elements.greetingInput.value = state?.greeting || ''; });
  elements.subtitleImportButton.addEventListener('click', () => elements.subtitleImportInput.click());
  elements.subtitleImportInput.addEventListener('change', async () => {
    const file = elements.subtitleImportInput.files[0];
    elements.subtitleImportInput.value = '';
    if (!file || subtitleVideoId === null) return;
    try { await importSubtitle(subtitleVideoId,file); subtitleRequestError = ''; await poll(true); showToast('Subtítulos cargados.'); }
    catch (error) { showToast(error.message,true); }
  });
  elements.subtitleExport.addEventListener('click', async () => {
    elements.subtitleExport.disabled = true;
    elements.subtitleExport.textContent = 'Guardando…';
    try {
      const saved = await api('/api/export',{id:subtitleVideoId});
      elements.subtitleExportNote.textContent = `Guardada en ${saved.folder}: ${saved.file}`;
      showToast('Película guardada con subtítulos en Descargas.');
    } catch (error) { showToast(error.message,true); }
    finally { elements.subtitleExport.disabled = false; elements.subtitleExport.textContent = 'Guardar película con subtítulos'; }
  });
  elements.pathForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const path = elements.filePath.value.trim().replace(/^"|"$/g,'');
    if (!path) return;
    elements.pathButton.disabled = true;
    elements.pathButton.textContent = 'Agregando…';
    elements.inlineError.hidden = true;
    try { const result = await api('/api/add', {path}); await poll(true); elements.filePath.value = ''; showToast(result.added?.length ? 'Video agregado a tu biblioteca.' : 'El video ya está en tu biblioteca.'); }
    catch (error) { showError(error.message); }
    finally { elements.pathButton.disabled = false; elements.pathButton.textContent = 'Agregar'; }
  });
  elements.copyButton.addEventListener('click', async () => {
    if (!tvUrl) return;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(tvUrl);
      else {
        const area = document.createElement('textarea');
        area.value = tvUrl;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.append(area);
        area.select();
        const copied = document.execCommand('copy');
        area.remove();
        elements.copyButton.focus();
        if (!copied) throw new Error('copy');
      }
      showToast('Dirección copiada. Ábrela en el navegador de tu LG.');
    } catch (_) { showToast('Selecciona la dirección y cópiala manualmente.', true); }
  });
  elements.openTvButton.addEventListener('click', (event) => { if (!tvUrl) event.preventDefault(); });
  elements.playButton.addEventListener('click', async () => {
    if (commandPending) return;
    commandPending = true;
    try { await command(state?.playback?.playing ? 'pause' : 'play'); if (!receivers().length) showToast('Conecta tu LG con la dirección de esta página para ver el video.'); }
    finally { commandPending = false; }
  });
  elements.stopButton.addEventListener('click', () => command('stop'));
  elements.backButton.addEventListener('click', () => command('seek', Math.max(0, position() - 10)));
  elements.forwardButton.addEventListener('click', () => command('seek', Math.min(duration() || Infinity, position() + 10)));
  elements.seek.addEventListener('pointerdown', () => { seekDragging = true; });
  elements.seek.addEventListener('input', () => { seekDragging = true; elements.elapsed.textContent = formatTime(elements.seek.value); setRangeFill(elements.seek,elements.seek.value,elements.seek.max); });
  elements.seek.addEventListener('change', async () => { const value = Number(elements.seek.value); await command('seek', value); seekDragging = false; });
  elements.seek.addEventListener('pointercancel', () => { seekDragging = false; });
  elements.seek.addEventListener('blur', () => { seekDragging = false; });
  elements.volume.addEventListener('pointerdown', () => { volumeDragging = true; });
  elements.volume.addEventListener('input', () => { volumeDragging = true; setRangeFill(elements.volume,elements.volume.value,1); });
  elements.volume.addEventListener('change', async () => { const value = Number(elements.volume.value); if (value > 0) previousVolume = value; await command('volume', value); volumeDragging = false; });
  elements.volume.addEventListener('pointercancel', () => { volumeDragging = false; });
  elements.volume.addEventListener('blur', () => { volumeDragging = false; });
  elements.muteButton.addEventListener('click', () => {
    const value = Number(state?.playback?.volume ?? 1);
    if (value > 0) { previousVolume = value; command('volume',0); }
    else command('volume',previousVolume || 1);
  });
  poll();
  setInterval(() => poll(), 1000);
})();
