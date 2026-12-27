(function () {
  'use strict';

  var video = document.getElementById('video');
  var screen = document.getElementById('screen');
  var activateButton = document.getElementById('activateButton');
  var fullscreenButton = document.getElementById('fullscreenButton');
  var retryPlayButton = document.getElementById('retryPlayButton');
  var dismissNoticeButton = document.getElementById('dismissNoticeButton');
  var notice = document.getElementById('notice');
  var subtitleTrack = document.getElementById('subtitleTrack');
  var captions = document.getElementById('captions');
  var captionText = document.getElementById('captionText');
  var subtitleStatus = document.getElementById('subtitleStatus');
  var shortcutButton = document.getElementById('shortcutButton');
  var shortcutHelp = document.getElementById('shortcutHelp');
  var closeShortcutButton = document.getElementById('closeShortcutButton');
  var catalog = document.getElementById('catalog');
  var catalogGrid = document.getElementById('catalogGrid');
  var catalogButton = document.getElementById('catalogButton');
  var closeCatalogButton = document.getElementById('closeCatalogButton');
  var catalogSignature = '';
  var catalogLoading = false;
  var catalogTimer = null;
  var catalogStarting = false;
  var catalogFresh = false;
  var catalogIndex = 0;
  var currentTheme = 'logo';
  var presentation = document.getElementById('presentation');
  var presentationTimer = null;
  var presenting = false;
  var logoPending = false;
  var fadeTimer = null;
  var volumeGoal = 1;
  var token = readToken();
  var receiverId = getReceiverId();
  var active = false;
  var latestState = null;
  var currentMedia = null;
  var lastCommand = 0;
  var lastPlaybackRevision = null;
  var appliedRevision = null;
  var targetRevision = null;
  var pendingSeek = null;
  var wantPlaying = false;
  var isBuffering = false;
  var playbackError = '';
  var networkConnected = false;
  var hideTimer = null;
  var playAttempt = 0;
  var failureCount = 0;
  var destroyed = false;
  var subtitleKey = '';
  var subtitleEnabled = false;
  var subtitleCues = [];
  var subtitleLastEnds = [];
  var subtitleRequest = null;
  var subtitleRetryAt = 0;
  var subtitleLastText = '';
  var nativeVideoFullscreen = false;
  var captionTimer = null;
  var shortcutReturnFocus = null;
  var receiverName = /web0s|webos|netcast|smarttv|lg browser/i.test(navigator.userAgent || '') ? 'Televisor LG' : 'Receptor del televisor';

  function readToken() {
    var parts = window.location.pathname.split('/');
    var i;
    for (i = 0; i < parts.length - 1; i += 1) {
      if (parts[i] === 'tv') {
        try { return decodeURIComponent(parts[i + 1]); } catch (ignore) { return ''; }
      }
    }
    return '';
  }

  function getReceiverId() {
    var saved;
    try { saved = window.sessionStorage.getItem('cine-local-receiver-id'); } catch (ignore) {}
    if (!saved) {
      saved = 'tv-' + new Date().getTime().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
      try { window.sessionStorage.setItem('cine-local-receiver-id', saved); } catch (ignore) {}
    }
    return saved;
  }

  function text(id, value) {
    document.getElementById(id).textContent = value;
  }

  function setBodyClass(name, enabled) {
    var names = document.body.className.split(/\s+/);
    var result = [];
    var i;
    for (i = 0; i < names.length; i += 1) {
      if (names[i] && names[i] !== name) { result.push(names[i]); }
    }
    if (enabled) { result.push(name); }
    document.body.className = result.join(' ');
  }

  function finiteNumber(value, fallback) {
    var result = Number(value);
    return isFinite(result) ? result : fallback;
  }

  // The logo opens every film and dissolves into it: picture and sound rise together.
  function showPresentation() {
    presenting = true;
    presentation.className = 'presentation';
    presentation.hidden = false;
    presentationTimer = window.setTimeout(function () { openFilm(0); }, 3300);
  }

  function openFilm(tries) {
    window.clearTimeout(presentationTimer);
    if (!wantPlaying || playbackError) { hidePresentation(); return; }
    if (video.readyState < 3 && tries < 50) {
      presentationTimer = window.setTimeout(function () { openFilm(tries + 1); }, 100);
      return;
    }
    presenting = false;
    presentation.className = 'presentation is-leaving';
    fadeInSound();
    tryPlay();
    presentationTimer = window.setTimeout(hidePresentation, 1100);
    if (shortcutHelp.hidden && catalog.hidden) { try { video.focus(); } catch (ignore) {} }
  }

  function hidePresentation() {
    window.clearTimeout(presentationTimer);
    presenting = false;
    presentation.hidden = true;
  }

  function fadeInSound() {
    var step = 0;
    window.clearInterval(fadeTimer);
    try { video.volume = 0; } catch (ignore) {}
    fadeTimer = window.setInterval(function () {
      step += 1;
      try { video.volume = Math.min(1, step / 12) * volumeGoal; } catch (ignore) {}
      if (step >= 12) { window.clearInterval(fadeTimer); fadeTimer = null; }
    }, 90);
  }

  function applyTheme(theme) {
    if (!theme || theme === currentTheme || !/^[a-z]+$/.test(theme)) { return; }
    if (currentTheme) { setBodyClass('theme-' + currentTheme, false); }
    currentTheme = theme;
    setBodyClass('theme-' + theme, true);
    setBodyClass('themed', theme !== 'neon');
  }

  function filmTime(seconds) {
    var minutes = Math.max(1, Math.round(seconds / 60));
    return minutes >= 60 ? Math.floor(minutes / 60) + ' h ' + (minutes % 60) + ' min' : minutes + ' min';
  }

  function createFilm(item) {
    var film = document.createElement('button');
    var frame = document.createElement('span');
    var hub = document.createElement('span');
    var details = [];
    var part;
    var resume = item.progress > 30 && item.duration > 0;
    film.type = 'button';
    film.className = 'film';
    film.setAttribute('data-id', item.id);
    film.setAttribute('data-title', item.title);
    film.setAttribute('aria-label', item.title);
    hub.className = 'film-hub';
    frame.className = 'film-frame';
    if (item.poster) {
      part = document.createElement('img');
      part.alt = '';
      part.src = item.poster;
    } else {
      part = document.createElement('span');
      part.className = 'film-fallback';
      part.textContent = item.title;
    }
    frame.appendChild(part);
    if (resume) {
      part = document.createElement('span');
      part.className = 'film-progress';
      part.appendChild(document.createElement('span'));
      part.firstChild.style.width = Math.min(100, item.progress / item.duration * 100) + '%';
      frame.appendChild(part);
    }
    if (resume) { details.push('Continuar · quedan ' + filmTime(item.duration - item.progress)); }
    else {
      if (item.year) { details.push(item.year); }
      if (item.genre) { details.push(item.genre); }
      if (item.duration) { details.push(filmTime(item.duration)); }
    }
    film.setAttribute('data-meta', details.join(' · '));
    film.appendChild(frame);
    film.appendChild(hub);
    film.onfocus = function () { layoutCatalog(filmIndex(film)); };
    film.onclick = function () {
      // With the pointer, the first press brings a film to the front.
      if (film.className.indexOf('film-front') < 0) { layoutCatalog(filmIndex(film)); film.focus(); return; }
      startFilm(item.id, resume);
    };
    return film;
  }

  function filmIndex(film) {
    var i;
    for (i = 0; i < catalogGrid.children.length; i += 1) { if (catalogGrid.children[i] === film) { return i; } }
    return 0;
  }

  function layoutCatalog(index) {
    var films = catalogGrid.children;
    var i;
    var d;
    var near;
    catalogIndex = Math.max(0, Math.min(index, films.length - 1));
    for (i = 0; i < films.length; i += 1) {
      d = i - catalogIndex;
      near = Math.max(-3, Math.min(d, 2));
      films[i].style.transform = 'translate3d(' + (d * 102) + '%,' + (-d * 24) + '%,' + (near * 110) + 'px) rotateZ(-6deg) rotateY(' + (22 - d * 10) + 'deg)';
      films[i].firstChild.style.transform = 'rotate(' + (d * 110) + 'deg)';
      films[i].style.zIndex = String(50 + near);
      films[i].style.visibility = d < -3 || d > 2 ? 'hidden' : 'visible';
      films[i].className = d === 0 ? 'film film-front' : 'film';
    }
    if (films.length) {
      text('filmTitle', films[catalogIndex].getAttribute('data-title'));
      text('filmMeta', films[catalogIndex].getAttribute('data-meta'));
      text('catalogCount', (catalogIndex + 1) + ' / ' + films.length);
    }
  }

  function renderCatalog(items) {
    var films = [];
    var i;
    for (i = 0; i < items.length; i += 1) { if (!items[i].damaged) { films.push(items[i]); } }
    films.sort(function (left, right) { return (right.lastWatched || 0) - (left.lastWatched || 0); });
    var signature = JSON.stringify(films);
    if (signature === catalogSignature) { return; }
    var focused = document.activeElement;
    var hadFocus = !focused || focused === document.body || catalogGrid.contains(focused);
    var focusedId = !catalogFresh && focused && focused.getAttribute ? focused.getAttribute('data-id') : null;
    var target = null;
    catalogSignature = signature;
    catalogFresh = false;
    while (catalogGrid.firstChild) { catalogGrid.removeChild(catalogGrid.firstChild); }
    for (i = 0; i < films.length; i += 1) {
      var film = createFilm(films[i]);
      if (i === 0 || films[i].id === focusedId) { target = film; }
      catalogGrid.appendChild(film);
    }
    layoutCatalog(target ? filmIndex(target) : 0);
    document.getElementById('catalogInfo').hidden = !films.length;
    document.getElementById('catalogCount').hidden = !films.length;
    document.getElementById('catalogMessage').hidden = films.length > 0;
    if (!films.length) { text('catalogMessage', 'Todavía no hay películas. Agrega una desde la laptop y aparecerá aquí.'); }
    if (target && hadFocus) { try { target.focus(); } catch (ignore) {} }
  }

  function refreshCatalog() {
    window.clearTimeout(catalogTimer);
    if (catalog.hidden || destroyed) { return; }
    catalogTimer = window.setTimeout(refreshCatalog, 8000);
    if (catalogLoading || catalogStarting) { return; }
    catalogLoading = true;
    request('GET', '/api/catalog?token=' + encodeURIComponent(token), null, function (error, result) {
      catalogLoading = false;
      if (destroyed || catalog.hidden) { return; }
      if (error) {
        if (!catalogGrid.firstChild) { text('catalogMessage', 'No se pudo cargar el catálogo. Reintentando…'); }
        return;
      }
      renderCatalog(result.library || []);
    });
  }

  function openCatalog() {
    if (!active) { return; }
    if (presenting) { logoPending = true; }
    hidePresentation();
    if (currentMedia) { wantPlaying = false; playAttempt += 1; video.pause(); }
    closeCatalogButton.hidden = !currentMedia;
    catalogSignature = '';
    catalogFresh = true;
    catalog.hidden = false;
    setBodyClass('catalog-open', true);
    refreshCatalog();
    if (catalogGrid.firstChild) { layoutCatalog(0); try { catalogGrid.firstChild.focus(); } catch (ignore) {} }
  }

  function hideCatalog() {
    if (catalog.hidden) { return; }
    window.clearTimeout(catalogTimer);
    catalog.hidden = true;
    setBodyClass('catalog-open', false);
    showChrome();
  }

  function closeCatalog() {
    if (!currentMedia) { return; }
    hideCatalog();
    wantPlaying = true;
    tryPlay();
    try { video.focus(); } catch (ignore) {}
  }

  function startFilm(id, resume) {
    if (catalogStarting) { return; }
    catalogStarting = true;
    text('filmMeta', 'Abriendo…');
    request('POST', '/api/receiver/start?token=' + encodeURIComponent(token), { id: id, resume: resume }, function (error) {
      catalogStarting = false;
      if (error) {
        catalogSignature = '';
        text('filmMeta', 'No se pudo abrir. Si se está preparando su sonido, espera unos minutos; si no, revisa la laptop.');
      }
    });
  }

  function moveInCatalog(key) {
    var films = catalogGrid.children;
    var next;
    if (key === 38 && !closeCatalogButton.hidden) { closeCatalogButton.focus(); return; }
    if (!films.length) { return; }
    next = catalogGrid.contains(document.activeElement) ? catalogIndex + (key === 37 ? -1 : key === 39 ? 1 : 0) : catalogIndex;
    next = Math.max(0, Math.min(next, films.length - 1));
    layoutCatalog(next);
    films[next].focus();
  }

  function closeShortcutHelp() {
    shortcutHelp.hidden = true;
    var target = shortcutReturnFocus;
    if (target && !target.hidden) { try { target.focus(); } catch (ignore) {} }
    showChrome();
  }

  function clearCaption() {
    captions.hidden = true;
    if (subtitleLastText) { captionText.textContent = ''; }
    subtitleLastText = '';
  }

  function updateNativeSubtitleMode() {
    if (!subtitleTrack.track) { return; }
    try {
      subtitleTrack.track.mode = subtitleEnabled ? (nativeVideoFullscreen ? 'showing' : 'hidden') : 'disabled';
    } catch (ignore) {}
  }

  function resetSubtitles() {
    subtitleKey = '';
    subtitleEnabled = false;
    subtitleCues = [];
    subtitleLastEnds = [];
    subtitleRetryAt = 0;
    if (subtitleRequest) { try { subtitleRequest.abort(); } catch (ignore) {} }
    subtitleRequest = null;
    subtitleTrack.removeAttribute('src');
    subtitleStatus.hidden = true;
    updateNativeSubtitleMode();
    clearCaption();
  }

  function subtitleTime(value) {
    var match = String(value).match(/^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/);
    if (!match) { return NaN; }
    return Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number('0.' + (match[4] || '0'));
  }

  function plainCaption(value) {
    var entities = { amp: '&', lt: '<', gt: '>', nbsp: ' ', quot: '"', apos: "'", lrm: '\u200e', rlm: '\u200f' };
    return value.replace(/<[^>]*>/g, '').replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|nbsp|quot|apos|lrm|rlm);/gi, function (match, name) {
      if (name.charAt(0) !== '#') { return entities[name.toLowerCase()] || match; }
      var number = name.charAt(1).toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      if (number <= 0 || number > 1114111 || (number >= 55296 && number <= 57343)) { return '\ufffd'; }
      if (number <= 65535) { return String.fromCharCode(number); }
      number -= 65536;
      return String.fromCharCode(55296 + (number >> 10), 56320 + (number & 1023));
    });
  }

  function parseSubtitles(source) {
    var lines = String(source).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
    var result = [];
    var i = 0;
    var timing;
    var start;
    var end;
    var body;
    while (i < lines.length) {
      if (/^(NOTE(?:\s|$)|STYLE\s*$|REGION\s*$)/.test(lines[i])) {
        while (i < lines.length && lines[i].replace(/\s/g, '') !== '') { i += 1; }
      }
      timing = (lines[i] || '').match(/^\s*(\S+)\s+-->\s+(\S+)(?:\s+.*)?$/);
      i += 1;
      if (!timing) { continue; }
      start = subtitleTime(timing[1]);
      end = subtitleTime(timing[2]);
      body = [];
      while (i < lines.length && lines[i].replace(/\s/g, '') !== '') { body.push(lines[i]); i += 1; }
      if (isFinite(start) && isFinite(end) && start >= 0 && end > start && body.length) {
        result.push({ start: start, end: end, text: plainCaption(body.join('\n')) });
      }
    }
    result.sort(function (left, right) { return left.start - right.start || left.end - right.end; });
    return result;
  }

  function renderCaptions() {
    if (!active || !currentMedia || !subtitleEnabled || nativeVideoFullscreen || video.ended || !notice.hidden || !subtitleCues.length) {
      clearCaption();
      return;
    }
    var position = finiteNumber(video.currentTime, -1);
    var low = 0;
    var high = subtitleCues.length - 1;
    var middle;
    var last = -1;
    var shown = [];
    var cue;
    while (low <= high) {
      middle = Math.floor((low + high) / 2);
      if (subtitleCues[middle].start <= position) { last = middle; low = middle + 1; }
      else { high = middle - 1; }
    }
    while (last >= 0 && subtitleLastEnds[last] > position) {
      cue = subtitleCues[last];
      if (cue.start <= position && cue.end > position && cue.text) { shown.unshift(cue.text); }
      last -= 1;
    }
    var value = shown.join('\n');
    if (!value) { clearCaption(); return; }
    if (value !== subtitleLastText) { captionText.textContent = value; subtitleLastText = value; }
    captions.hidden = false;
  }

  function loadSubtitleFile(url, key) {
    var xhr = new XMLHttpRequest();
    var finished = false;
    var timeout;
    subtitleRequest = xhr;
    function finish(error) {
      if (finished) { return; }
      finished = true;
      window.clearTimeout(timeout);
      if (destroyed || key !== subtitleKey || xhr !== subtitleRequest) { return; }
      subtitleRequest = null;
      if (error) {
        subtitleRetryAt = new Date().getTime() + 5000;
        subtitleStatus.setAttribute('aria-label', 'Reconectando subtítulos automáticos');
        text('subtitleStatusText', 'Reconectando subtítulos…');
        return;
      }
      subtitleCues = parseSubtitles(xhr.responseText);
      subtitleLastEnds = [];
      var latestEnd = 0;
      var i;
      for (i = 0; i < subtitleCues.length; i += 1) {
        latestEnd = Math.max(latestEnd, subtitleCues[i].end);
        subtitleLastEnds.push(latestEnd);
      }
      subtitleRetryAt = 0;
      subtitleStatus.setAttribute('aria-label', 'Subtítulos automáticos activados');
      text('subtitleStatusText', 'Subtítulos');
      renderCaptions();
    }
    try {
      xhr.open('GET', url, true);
      xhr.timeout = 8000;
      xhr.onreadystatechange = function () {
        if (xhr.readyState === 4) { finish(xhr.status < 200 || xhr.status >= 300); }
      };
      xhr.onerror = function () { finish(true); };
      xhr.ontimeout = function () { finish(true); };
      timeout = window.setTimeout(function () { finish(true); try { xhr.abort(); } catch (ignore) {} }, 8500);
      xhr.send(null);
    } catch (ignore) { finish(true); }
  }

  function applySubtitles(subtitles) {
    subtitles = subtitles || {};
    var ready = !!currentMedia && subtitles.status === 'ready' && typeof subtitles.url === 'string' && !!subtitles.url;
    var key = ready ? currentMedia.id + '|' + (subtitles.version || '') + '|' + subtitles.url : '';
    var changed = subtitleKey !== key;
    if (changed) {
      resetSubtitles();
      subtitleKey = key;
      if (ready) {
        subtitleTrack.setAttribute('srclang', 'es');
        subtitleTrack.setAttribute('src', subtitles.url);
        loadSubtitleFile(subtitles.url, key);
      }
    }
    subtitleEnabled = ready && subtitles.enabled === true;
    subtitleStatus.hidden = !subtitleEnabled;
    updateNativeSubtitleMode();
    if (ready && subtitleRetryAt && !subtitleRequest && new Date().getTime() >= subtitleRetryAt) {
      loadSubtitleFile(subtitles.url, key);
    }
    renderCaptions();
  }

  function setConnection(connected, message) {
    networkConnected = connected;
    var element = document.getElementById('connection');
    element.className = 'connection ' + (connected ? 'connected' : 'disconnected');
    text('connectionText', message || (connected ? 'Conectado con la laptop' : 'Reconectando con la laptop…'));
  }

  function updateBuffering() {
    document.getElementById('buffering').hidden = !active || !currentMedia || !isBuffering || !wantPlaying || video.paused || !notice.hidden;
  }

  function updateDetails() {
    var width = video.videoWidth || 0;
    var height = video.videoHeight || 0;
    var dimensions = width && height ? width + ' × ' + height + ' · ' : '';
    text('videoDetails', dimensions + 'Archivo original · Red local');
  }

  function updatePlaybackLabel() {
    if (!currentMedia) { text('playingLabel', 'CONECTA. ELIGE. DISFRUTA.'); }
    else if (playbackError) { text('playingLabel', 'REPRODUCCIÓN NO DISPONIBLE'); }
    else if (video.ended) { text('playingLabel', 'VIDEO FINALIZADO'); }
    else if (!video.paused) { text('playingLabel', 'AHORA EN TU TELEVISOR'); }
    else { text('playingLabel', 'VIDEO EN PAUSA'); }
  }

  function showChrome() {
    setBodyClass('hide-chrome', false);
    window.clearTimeout(hideTimer);
    if (active && currentMedia && shortcutHelp.hidden && !video.paused && notice.hidden) {
      hideTimer = window.setTimeout(function () {
        if (shortcutHelp.hidden && !video.paused && notice.hidden) { setBodyClass('hide-chrome', true); }
      }, 5000);
    }
  }

  function showNotice(kind, title, description) {
    text('noticeKicker', kind === 'error' ? 'ESTE ARCHIVO NO SE PUEDE REPRODUCIR' : 'UNA PULSACIÓN Y EMPEZAMOS');
    text('noticeTitle', title);
    text('noticeDescription', description);
    retryPlayButton.hidden = kind === 'error';
    dismissNoticeButton.hidden = kind !== 'error';
    notice.hidden = false;
    showChrome();
    updateBuffering();
    if (active) {
      try { (kind === 'error' ? dismissNoticeButton : retryPlayButton).focus(); } catch (ignore) {}
    }
  }

  function clearNotice() {
    notice.hidden = true;
    updateBuffering();
  }

  function reportPlaybackError(message) {
    hidePresentation();
    playbackError = message;
    wantPlaying = false;
    isBuffering = false;
    updatePlaybackLabel();
    updateBuffering();
    if (active) { showNotice('error', 'El televisor no pudo abrir este video.', message); }
  }

  function tryPlay() {
    if (!active || !currentMedia || !wantPlaying || playbackError) { return; }
    if (presenting) { return; }
    if (logoPending) { logoPending = false; video.pause(); showPresentation(); return; }
    var attempt = ++playAttempt;
    var playing;
    try {
      playing = video.play();
      if (playing && typeof playing.then === 'function') {
        playing.then(function () {
          if (attempt !== playAttempt) { return; }
          clearNotice();
          updatePlaybackLabel();
          showChrome();
        }, function (error) {
          if (attempt !== playAttempt || !wantPlaying) { return; }
          if (error && (error.name === 'AbortError')) { return; }
          if (error && (error.name === 'NotSupportedError')) {
            reportPlaybackError('El navegador del televisor no admite el formato o los códecs de este archivo. Prueba un MP4 con video H.264 y audio AAC.');
            return;
          }
          isBuffering = false;
          showNotice('play', 'Pulsa reproducir para continuar.', 'El navegador del televisor necesita una pulsación para activar el video y el sonido.');
        });
      }
    } catch (error) {
      isBuffering = false;
      showNotice('play', 'Pulsa reproducir para continuar.', 'Activa la reproducción con el control del televisor.');
    }
  }

  function seekTo(position) {
    pendingSeek = Math.max(0, finiteNumber(position, 0));
    if (!video.readyState) { return; }
    var destination = pendingSeek;
    if (isFinite(video.duration) && video.duration > 0) { destination = Math.min(destination, video.duration); }
    try {
      video.currentTime = destination;
      pendingSeek = null;
    } catch (ignore) {}
  }

  function setVolume(value) {
    var volume = Math.max(0, Math.min(1, finiteNumber(value, 1)));
    volumeGoal = volume;
    if (!fadeTimer) { try { video.volume = volume; } catch (ignore) {} }
  }

  function clearMedia() {
    playAttempt += 1;
    wantPlaying = false;
    currentMedia = null;
    pendingSeek = null;
    isBuffering = false;
    playbackError = '';
    hidePresentation();
    logoPending = false;
    resetSubtitles();
    video.pause();
    video.removeAttribute('src');
    video.load();
    clearNotice();
    setBodyClass('has-media', false);
    text('videoName', 'La pantalla es solo para tu video.');
    text('videoDetails', 'Calidad original · Red local');
    updatePlaybackLabel();
    showChrome();
  }

  function loadMedia(media) {
    if (!media || !media.id || !media.url) {
      if (currentMedia) { clearMedia(); }
      return false;
    }
    if (currentMedia && currentMedia.id === media.id && currentMedia.url === media.url) {
      currentMedia = media;
      return false;
    }
    playAttempt += 1;
    video.pause();
    resetSubtitles();
    currentMedia = media;
    pendingSeek = null;
    playbackError = '';
    isBuffering = false;
    hidePresentation();
    logoPending = true;
    clearNotice();
    video.preload = 'auto';
    video.src = media.url;
    video.load();
    text('videoName', media.title || media.name || 'Video de la laptop');
    setBodyClass('has-media', active);
    updateDetails();
    updatePlaybackLabel();
    showChrome();
    return true;
  }

  function applyDesired(playback) {
    if (!active || !currentMedia) { return; }
    playback = playback || {};
    if (typeof playback.volume !== 'undefined') { setVolume(playback.volume); }
    seekTo(playback.position || 0);
    wantPlaying = playback.playing === true;
    if (wantPlaying) { tryPlay(); }
    else { hidePresentation(); playAttempt += 1; video.pause(); clearNotice(); }
    updatePlaybackLabel();
    updateBuffering();
  }

  function applyCommand(command) {
    if (!command || !active || !currentMedia) { return; }
    if (command.mediaId && command.mediaId !== currentMedia.id) { return; }
    if (command.action === 'play') {
      wantPlaying = true;
      if (typeof command.value === 'number') { seekTo(command.value); }
      tryPlay();
    } else if (command.action === 'pause') {
      wantPlaying = false;
      hidePresentation();
      playAttempt += 1;
      video.pause();
      clearNotice();
    } else if (command.action === 'seek') {
      seekTo(command.value);
    } else if (command.action === 'volume') {
      setVolume(command.value);
    } else if (command.action === 'stop' || command.action === 'load') {
      wantPlaying = false;
      hidePresentation();
      logoPending = true;
      playAttempt += 1;
      video.pause();
      if (command.action === 'load') {
        playbackError = '';
        if (video.error) { video.load(); }
      }
      seekTo(0);
      isBuffering = false;
      clearNotice();
    }
    updatePlaybackLabel();
    updateBuffering();
    showChrome();
  }

  function acceptState(state) {
    latestState = state;
    applyTheme(state.theme);
    text('greeting', state.greeting ? 'Bienvenidos, ' + state.greeting : '');
    var playback = state.playback || {};
    var mediaChanged = loadMedia(state.current);
    applySubtitles(state.current && state.current.subtitles ? state.current.subtitles : state.subtitles);
    var commands = state.commands || (state.command ? [state.command] : []);
    var revisionChanged = lastPlaybackRevision !== playback.revision;
    var newCommands = [];
    var i;
    var command;
    for (i = 0; i < commands.length; i += 1) {
      command = commands[i];
      if (command && finiteNumber(command.id, 0) > lastCommand) {
        newCommands.push(command);
        lastCommand = finiteNumber(command.id, lastCommand);
      }
    }
    if (state.server && state.server.code) {
      text('roomCode', String(state.server.code));
      document.getElementById('room').hidden = false;
    }
    for (i = 0; i < newCommands.length; i += 1) {
      if (/^(play|load)$/.test(newCommands[i].action)) { hideCatalog(); }
    }
    catalogButton.hidden = !active;
    if (active && !currentMedia && catalog.hidden && shortcutHelp.hidden) { openCatalog(); }
    if (active && currentMedia) {
      if (mediaChanged) { hideCatalog(); }
      if (mediaChanged || (revisionChanged && !newCommands.length)) {
        applyDesired(playback);
      } else {
        for (i = 0; i < newCommands.length; i += 1) { applyCommand(newCommands[i]); }
      }
    }
    lastPlaybackRevision = playback.revision;
    targetRevision = playback.revision;
  }

  function updateAppliedRevision() {
    if (active && pendingSeek === null && (!currentMedia || !wantPlaying || (!video.paused && !video.ended))) {
      appliedRevision = targetRevision;
    }
  }

  function request(method, url, data, callback) {
    var xhr = new XMLHttpRequest();
    var complete = false;
    var fallbackTimer;
    function finish(error, result, status) {
      if (complete) { return; }
      complete = true;
      window.clearTimeout(fallbackTimer);
      callback(error, result, status);
    }
    try {
      xhr.open(method, url, true);
      xhr.timeout = 8000;
      if (method === 'POST') { xhr.setRequestHeader('Content-Type', 'application/json'); }
      xhr.onreadystatechange = function () {
        if (xhr.readyState !== 4 || complete) { return; }
        if (xhr.status >= 200 && xhr.status < 300) {
          var result = null;
          try { result = xhr.responseText ? JSON.parse(xhr.responseText) : {}; }
          catch (error) { finish(error, null, xhr.status); return; }
          finish(null, result, xhr.status);
        } else { finish(new Error('HTTP ' + xhr.status), null, xhr.status); }
      };
      xhr.onerror = function () { finish(new Error('network'), null, xhr.status); };
      xhr.ontimeout = function () { finish(new Error('timeout'), null, xhr.status); };
      fallbackTimer = window.setTimeout(function () {
        finish(new Error('timeout'), null, 0);
        try { xhr.abort(); } catch (ignore) {}
      }, 8500);
      xhr.send(data ? JSON.stringify(data) : null);
    } catch (error) { finish(error, null, 0); }
  }

  function heartbeat(callback) {
    updateAppliedRevision();
    request('POST', '/api/receiver?token=' + encodeURIComponent(token), {
      id: receiverId,
      name: receiverName,
      active: active,
      playing: active && !!currentMedia && !video.paused && !video.ended,
      position: finiteNumber(video.currentTime, 0),
      duration: finiteNumber(video.duration, 0),
      width: video.videoWidth || 0,
      height: video.videoHeight || 0,
      error: playbackError,
      mediaId: currentMedia ? currentMedia.id : null,
      buffering: isBuffering,
      appliedRevision: appliedRevision,
      volume: fadeTimer ? volumeGoal : finiteNumber(video.volume, 1)
    }, function () { callback(); });
  }

  function poll() {
    if (destroyed || !token) { return; }
    request('GET', '/api/receiver?token=' + encodeURIComponent(token) + '&id=' + encodeURIComponent(receiverId) + '&after=' + lastCommand, null, function (error, state, status) {
      if (destroyed) { return; }
      if (error) {
        failureCount += 1;
        if (status === 401 || status === 403 || status === 404) {
          setConnection(false, 'El enlace de esta sesión ya no es válido');
          text('welcomeDescription', 'Abre de nuevo la dirección del televisor que aparece en la laptop.');
        } else { setConnection(false, 'Reconectando con la laptop…'); }
        window.setTimeout(poll, Math.min(5000, 1000 + failureCount * 500));
        return;
      }
      failureCount = 0;
      setConnection(true);
      acceptState(state || {});
      heartbeat(function () {
        if (!destroyed) { window.setTimeout(poll, 1000); }
      });
    });
  }

  function activate() {
    active = true;
    activateButton.hidden = true;
    document.getElementById('readyMessage').hidden = false;
    text('welcomeTitle', 'Todo listo. Elige tu video.');
    text('welcomeDescription', 'Desde la laptop, selecciona un archivo y pulsa reproducir.');
    setBodyClass('has-media', !!currentMedia);
    var idle = !currentMedia || !latestState || !latestState.playback || !latestState.playback.playing;
    if (latestState) {
      targetRevision = latestState.playback ? latestState.playback.revision : null;
      applyDesired(latestState.playback);
    }
    if (playbackError) { showNotice('error', 'El televisor no pudo abrir este video.', playbackError); }
    renderCaptions();
    showChrome();
    catalogButton.hidden = false;
    if (idle && !playbackError) { openCatalog(); }
  }

  function requestFullscreen() {
    var fullscreenElement = document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || document.msFullscreenElement;
    var method;
    var target;
    if (fullscreenElement) {
      target = document;
      method = document.exitFullscreen || document.webkitExitFullscreen || document.webkitCancelFullScreen || document.mozCancelFullScreen || document.msExitFullscreen;
    } else {
      target = screen;
      method = screen.requestFullscreen || screen.webkitRequestFullscreen || screen.webkitRequestFullScreen || screen.mozRequestFullScreen || screen.msRequestFullscreen;
    }
    if (method) {
      try {
        var result = method.call(target);
        if (result && typeof result['catch'] === 'function') { result['catch'](fullscreenUnavailable); }
      } catch (ignore) { fullscreenUnavailable(); }
    } else if (currentMedia && video.webkitEnterFullscreen) {
      try { video.webkitEnterFullscreen(); } catch (ignore) { fullscreenUnavailable(); }
    } else { fullscreenUnavailable(); }
    showChrome();
  }

  function fullscreenUnavailable() {
    text('connectionText', 'Usa pantalla completa en el menú del navegador');
    showChrome();
  }

  function updateFullscreenLabel() {
    var fullscreenElement = document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || document.msFullscreenElement;
    nativeVideoFullscreen = fullscreenElement === video || !!video.webkitDisplayingFullscreen;
    updateNativeSubtitleMode();
    renderCaptions();
    fullscreenButton.querySelector('span').textContent = fullscreenElement ? 'Salir de pantalla completa' : 'Pantalla completa';
  }

  activateButton.onclick = activate;
  catalogButton.onclick = openCatalog;
  closeCatalogButton.onclick = closeCatalog;
  shortcutButton.onclick = function () {
    shortcutReturnFocus = document.activeElement;
    shortcutHelp.hidden = false;
    showChrome();
    try { closeShortcutButton.focus(); } catch (ignore) {}
  };
  closeShortcutButton.onclick = closeShortcutHelp;
  fullscreenButton.onclick = requestFullscreen;
  retryPlayButton.onclick = function () {
    clearNotice();
    wantPlaying = true;
    playbackError = '';
    tryPlay();
  };
  dismissNoticeButton.onclick = function () { clearNotice(); };

  video.addEventListener('loadedmetadata', function () {
    if (pendingSeek !== null) { seekTo(pendingSeek); }
    updateDetails();
    updateNativeSubtitleMode();
    renderCaptions();
  });
  video.addEventListener('playing', function () {
    wantPlaying = true;
    isBuffering = false;
    playbackError = '';
    clearNotice();
    updatePlaybackLabel();
    showChrome();
  });
  video.addEventListener('play', function () {
    wantPlaying = true;
    updatePlaybackLabel();
  });
  video.addEventListener('pause', function () {
    isBuffering = false;
    updateBuffering();
    updatePlaybackLabel();
    showChrome();
  });
  video.addEventListener('waiting', function () { isBuffering = true; updateBuffering(); });
  video.addEventListener('seeking', function () { isBuffering = true; updateBuffering(); renderCaptions(); });
  video.addEventListener('seeked', function () { isBuffering = false; updateBuffering(); renderCaptions(); });
  video.addEventListener('timeupdate', renderCaptions);
  video.addEventListener('webkitbeginfullscreen', function () { nativeVideoFullscreen = true; updateNativeSubtitleMode(); renderCaptions(); });
  video.addEventListener('webkitendfullscreen', function () { nativeVideoFullscreen = false; updateNativeSubtitleMode(); renderCaptions(); });
  subtitleTrack.addEventListener('load', updateNativeSubtitleMode);
  video.addEventListener('canplay', function () { isBuffering = false; updateBuffering(); });
  video.addEventListener('ended', function () { wantPlaying = false; isBuffering = false; updatePlaybackLabel(); updateBuffering(); showChrome(); });
  video.addEventListener('error', function () {
    if (!currentMedia || !video.error) { return; }
    var code = video.error.code;
    if (code === 1) { return; }
    if (code === 2) {
      reportPlaybackError('La conexión no pudo cargar el archivo. Revisa que la laptop siga encendida y conectada a la misma red.');
    } else if (code === 3) {
      reportPlaybackError('El televisor no pudo decodificar este archivo. Puede contener un códec no compatible o datos dañados. Prueba un MP4 con H.264 y AAC.');
    } else {
      reportPlaybackError('El navegador del televisor no admite el formato o los códecs de este archivo. Prueba un MP4 con video H.264 y audio AAC.');
    }
  });

  document.addEventListener('mousemove', showChrome);
  document.addEventListener('touchstart', showChrome);
  document.addEventListener('focusin', showChrome);
  document.addEventListener('keydown', function (event) {
    showChrome();
    var key = event.keyCode || event.which;
    var target = event.target || event.srcElement;
    if (!shortcutHelp.hidden) {
      if (key === 27 || key === 461 || key === 10009) { event.preventDefault(); closeShortcutHelp(); }
      else if (key === 9 || (key >= 37 && key <= 40)) { event.preventDefault(); closeShortcutButton.focus(); }
      return;
    }
    if (!catalog.hidden) {
      if (key === 27 || key === 461 || key === 10009) { event.preventDefault(); closeCatalog(); }
      else if (key >= 37 && key <= 40) { event.preventDefault(); moveInCatalog(key); }
      return;
    }
    if ((key === 461 || key === 10009) && active) { event.preventDefault(); openCatalog(); return; }
    if (target === video && key === 38) { event.preventDefault(); try { catalogButton.focus(); } catch (ignore) {} return; }
    if (presenting && (key === 13 || key === 32 || key === 179)) { event.preventDefault(); openFilm(50); return; }
    if (target === video) { return; }
    if (key === 32 && target.tagName !== 'BUTTON' && active && currentMedia) {
      event.preventDefault();
      if (video.paused) { wantPlaying = true; tryPlay(); }
      else { wantPlaying = false; video.pause(); }
    }
    if (key >= 37 && key <= 40) {
      var allButtons = [activateButton, retryPlayButton, dismissNoticeButton, catalogButton, shortcutButton, fullscreenButton];
      var visibleButtons = [];
      var i;
      var index = -1;
      for (i = 0; i < allButtons.length; i += 1) {
        if (!allButtons[i].disabled && allButtons[i].offsetWidth && allButtons[i].offsetHeight) {
          if (allButtons[i] === target) { index = visibleButtons.length; }
          visibleButtons.push(allButtons[i]);
        }
      }
      if (visibleButtons.length) {
        event.preventDefault();
        index = index < 0 ? 0 : (index + (key === 37 || key === 38 ? -1 : 1) + visibleButtons.length) % visibleButtons.length;
        visibleButtons[index].focus();
      }
    }
  });
  document.addEventListener('fullscreenchange', updateFullscreenLabel);
  document.addEventListener('webkitfullscreenchange', updateFullscreenLabel);
  window.addEventListener('beforeunload', function () { destroyed = true; window.clearInterval(captionTimer); hidePresentation(); resetSubtitles(); });
  captionTimer = window.setInterval(renderCaptions, 150);

  if (!token) {
    setConnection(false, 'Falta el enlace del televisor');
    text('welcomeDescription', 'Abre en este televisor la dirección que aparece en la laptop.');
    activateButton.hidden = true;
  } else {
    try { activateButton.focus(); } catch (ignore) {}
    poll();
  }
}());
