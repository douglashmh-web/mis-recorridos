/* Mis recorridos — registrador de caminatas. Todo corre en tu teléfono.
   Sin servidor, sin analíticas: solo se descargan teselas del mapa. */
(function () {
  'use strict';

  // ---------- Parámetros ----------
  var MAX_ACC = 25;        // m: descartar puntos con peor precisión
  var MIN_MOVE = 4;        // m: ignorar jitter menor a esto
  var MAX_SPEED = 3.5;     // m/s (~12.6 km/h): más rápido no es de a pie
  var SAVE_EVERY = 3000;   // ms
  var K_ACTIVE = 'mr_activa', K_HIST = 'mr_historial', K_LAYER = 'mr_capa';
  var ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/';

  var $ = function (id) { return document.getElementById(id); };

  // ---------- Utilidades ----------
  function hav(a, b) {
    var R = 6371008.8, r = Math.PI / 180;
    var dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
    var x = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.sqrt(x));
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function fmtDur(ms) {
    if (ms == null || !isFinite(ms)) return '—';
    var s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return h ? h + ':' + pad(m) + ':' + pad(x) : m + ':' + pad(x);
  }
  function fmtKm(m) { return (m / 1000).toFixed(2); }
  function paceOf(distM, durMs) {
    if (durMs == null || !isFinite(durMs) || distM < 20) return null;
    var minPerKm = (durMs / 60000) / (distM / 1000);
    if (!isFinite(minPerKm) || minPerKm > 99) return null;
    return minPerKm;
  }
  function fmtPace(p) {
    if (p == null) return '--:--';
    var m = Math.floor(p), s = Math.round((p - m) * 60);
    if (s === 60) { m++; s = 0; }
    return m + ':' + pad(s);
  }
  function fmtDate(t) {
    if (t == null) return '—';
    return new Date(t).toLocaleDateString('es-SV', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  }
  function fmtDateShort(t) {
    return new Date(t).toLocaleDateString('es-SV', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  function fmtTime(t) {
    if (t == null) return '—';
    return new Date(t).toLocaleTimeString('es-SV', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  function fmtHM(t) { return t == null ? '—' : new Date(t).toLocaleTimeString('es-SV', { hour: '2-digit', minute: '2-digit' }); }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

  function stats(points) {
    var dist = 0, dur = 0, haveT = points.length > 1;
    for (var i = 1; i < points.length; i++) {
      var a = points[i - 1], b = points[i];
      if (a.s !== b.s) continue;
      dist += hav(a, b);
      if (a.t == null || b.t == null) haveT = false; else dur += Math.max(0, b.t - a.t);
    }
    return { dist: dist, dur: haveT ? dur : null };
  }
  function segments(points) {
    var segs = [], cur = null, last = null;
    points.forEach(function (p) {
      if (cur === null || p.s !== last) { cur = []; segs.push(cur); last = p.s; }
      cur.push([p.lat, p.lon]);
    });
    return segs;
  }

  // ---------- Almacenamiento ----------
  function readJSON(k, def) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : def; } catch (e) { return def; } }
  function writeJSON(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); return true; }
    catch (e) { toast('No se pudo guardar en tu teléfono (¿sin espacio o modo privado?). Exportá el GPX para no perder la caminata.', 7000); return false; }
  }
  function history() { return readJSON(K_HIST, []); }

  // ---------- Toast y diálogos ----------
  var toastTimer;
  function toast(msg, ms) {
    var t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, ms || 4500);
  }
  function modal(o) {
    return new Promise(function (resolve) {
      $('mTitle').textContent = o.title || '';
      $('mBody').innerHTML = o.html || '';
      var box = $('mBtns'); box.innerHTML = '';
      (o.buttons || [{ text: 'Entendido', value: true, cls: 'primary' }]).forEach(function (b) {
        var el = document.createElement('button');
        el.textContent = b.text; if (b.cls) el.className = b.cls;
        el.addEventListener('click', function () { $('modalWrap').hidden = true; resolve(b.value); });
        box.appendChild(el);
      });
      $('modalWrap').hidden = false;
    });
  }

  // ---------- Mapa ----------
  var map = L.map('map', { zoomControl: false, attributionControl: true, maxZoom: 20 }).setView([13.6929, -89.2182], 15); // San Salvador por defecto
  map.attributionControl.setPrefix(false);
  var sat = L.layerGroup([
    L.tileLayer(ESRI + 'World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 20, maxNativeZoom: 18, attribution: 'Imágenes © Esri, Maxar, Earthstar Geographics' }),
    L.tileLayer(ESRI + 'Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}', { maxZoom: 20, maxNativeZoom: 18 }),
    L.tileLayer(ESRI + 'Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxZoom: 20, maxNativeZoom: 18 })
  ]);
  var osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© colaboradores de OpenStreetMap' });
  var layerName = localStorage.getItem(K_LAYER) === 'osm' ? 'osm' : 'sat';
  function applyLayer() {
    if (map.hasLayer(sat)) map.removeLayer(sat);
    if (map.hasLayer(osm)) map.removeLayer(osm);
    (layerName === 'sat' ? sat : osm).addTo(map);
    $('btnLayer').querySelector('.lbl').textContent = layerName === 'sat' ? 'Calles' : 'Satélite';
    $('btnLayer').querySelector('.ico').textContent = layerName === 'sat' ? '🗺️' : '🛰️';
    try { localStorage.setItem(K_LAYER, layerName); } catch (e) {}
  }
  applyLayer();
  $('btnLayer').addEventListener('click', function () { layerName = layerName === 'sat' ? 'osm' : 'sat'; applyLayer(); });

  var drawn = L.layerGroup().addTo(map);     // ruta y marcadores
  var liveLines = {};                        // seg -> polyline (caminata en curso)
  var meMarker = null, meCircle = null;
  var pinIcon = function (c) { return L.divIcon({ className: '', html: '<div class="pin pin-' + c + '"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }); };
  function addRoute(points, withCasing) {
    segments(points).forEach(function (s) {
      if (s.length < 2) return;
      if (withCasing !== false) L.polyline(s, { color: '#000', weight: 8, opacity: .5, lineJoin: 'round' }).addTo(drawn);
      L.polyline(s, { color: '#ffd400', weight: 5, opacity: 1, lineJoin: 'round' }).addTo(drawn);
    });
  }

  // ---------- Estado ----------
  var mode = 'idle';        // idle | walking | viewing
  var active = null;        // caminata en curso
  var watchId = null, wl = null, follow = true;
  var timers = {};
  var viewing = null;       // { walk, imported, saved }
  var jumpRejects = 0, lastAcceptAt = 0, lastWarnAt = 0, hiddenAt = 0, wlWarned = false;

  function setGps(text, cls) { var g = $('gps'); g.textContent = text; g.className = 'chip' + (cls ? ' ' + cls : ''); }

  function setMode(m) {
    mode = m;
    var b = $('btnMain');
    $('hud').hidden = m !== 'walking';
    b.hidden = m === 'viewing';
    if (m === 'walking') { b.textContent = 'Finalizar'; b.className = 'big stop'; }
    else { b.textContent = 'Iniciar'; b.className = 'big go'; }
    $('btnCenter').hidden = !(m === 'walking' && !follow);
  }

  // ---------- Errores amigables ----------
  function permissionHelp() {
    return modal({
      title: 'Necesitamos tu ubicación',
      html: '<p>El navegador no nos dejó usar tu ubicación. Para activarla:</p>' +
        '<p><b>📱 Android (Chrome)</b></p><ul>' +
        '<li>Tocá el candado (o el ícono de ajustes) a la izquierda de la dirección → <b>Permisos</b> → <b>Ubicación</b> → <b>Permitir</b>.</li>' +
        '<li>Si sigue sin funcionar: <b>Ajustes del teléfono → Aplicaciones → Chrome → Permisos → Ubicación</b> → «Permitir solo mientras se usa la app» y activá «Usar ubicación precisa».</li>' +
        '<li>Revisá que la <b>Ubicación (GPS)</b> esté encendida en el menú rápido del teléfono.</li></ul>' +
        '<p><b>🍎 iPhone (Safari)</b></p><ul>' +
        '<li><b>Ajustes → Privacidad y seguridad → Localización</b>: activá «Localización» y en <b>Safari (sitios web)</b> elegí «Al usar la app».</li>' +
        '<li>En Safari tocá <b>aA</b> junto a la dirección → <b>Ajustes del sitio web → Ubicación → Permitir</b>.</li>' +
        '<li>Si la guardaste en la pantalla de inicio, buscala por su nombre en Ajustes → Privacidad y seguridad → Localización.</li></ul>' +
        '<p>Cuando lo hayas activado, volvé acá y tocá <b>Iniciar</b>.</p>'
    });
  }
  function weakGpsMsg() {
    return 'No logramos una señal GPS buena. Salí a un lugar abierto (lejos de edificios y árboles tupidos), esperá unos segundos y probá de nuevo.';
  }

  // ---------- Wake Lock ----------
  async function acquireWL() {
    if (!navigator.wakeLock || !navigator.wakeLock.request) {
      if (!wlWarned) { wlWarned = true; toast('Tu navegador no permite mantener la pantalla encendida. Desactivá el bloqueo automático de pantalla mientras caminás, o el GPS puede dejar de registrar.', 8000); }
      return;
    }
    try {
      wl = await navigator.wakeLock.request('screen');
      wl.addEventListener('release', function () { wl = null; });
    } catch (e) {
      wl = null;
      if (!wlWarned) { wlWarned = true; toast('No pudimos mantener la pantalla encendida (¿ahorro de batería?). Dejá la pantalla prendida a mano mientras caminás.', 8000); }
    }
  }
  function releaseWL() { try { if (wl) wl.release(); } catch (e) {} wl = null; }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') {
      hiddenAt = Date.now();
      if (mode === 'walking') saveActive();
    } else if (mode === 'walking') {
      if (!wl) acquireWL();
      if (hiddenAt && Date.now() - hiddenAt > 30000) toast('La app estuvo en segundo plano; el teléfono puede haber pausado el GPS. Si ves un tramo recto en el mapa, es por eso. Dejá la app abierta y la pantalla encendida.', 8000);
    }
  });
  window.addEventListener('pagehide', function () { if (mode === 'walking') saveActive(); });

  // ---------- Seguimiento ----------
  function saveActive() {
    if (!active) return;
    active.lastSeen = Date.now();
    writeJSON(K_ACTIVE, active);
  }

  function updateHud() {
    if (!active) return;
    var el = Date.now() - active.start - active.paused;
    $('hTime').textContent = fmtDur(el);
    $('hDist').textContent = fmtKm(active.dist);
    $('hPace').textContent = fmtPace(paceOf(active.dist, el));
  }

  function showMe(lat, lon, acc) {
    var ll = [lat, lon];
    if (!meMarker) {
      meMarker = L.marker(ll, { icon: L.divIcon({ className: '', html: '<div class="me"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }), interactive: false, keyboard: false, zIndexOffset: 1000 }).addTo(map);
      meCircle = L.circle(ll, { radius: acc, color: '#2f7bff', weight: 1, fillOpacity: .12, interactive: false }).addTo(map);
    } else { meMarker.setLatLng(ll); meCircle.setLatLng(ll).setRadius(acc); }
  }
  function clearMe() { if (meMarker) { map.removeLayer(meMarker); map.removeLayer(meCircle); meMarker = meCircle = null; } }

  function drawLive() {
    drawn.clearLayers(); liveLines = {};
    var pts = active.points;
    segments(pts).forEach(function (s, i) { liveLines[i] = L.polyline(s, { color: '#ffd400', weight: 5, lineJoin: 'round' }).addTo(drawn); });
    if (pts.length) L.marker([pts[0].lat, pts[0].lon], { icon: pinIcon('start'), interactive: false }).addTo(drawn);
  }
  var liveSegIdx = -1, liveLast = null;
  function pushLive(p, newSeg) {
    if (newSeg || !liveLines[liveSegIdx]) {
      liveSegIdx++;
      liveLines[liveSegIdx] = L.polyline([[p.lat, p.lon]], { color: '#ffd400', weight: 5, lineJoin: 'round' }).addTo(drawn);
    } else liveLines[liveSegIdx].addLatLng([p.lat, p.lon]);
    if (active.points.length === 1) L.marker([p.lat, p.lon], { icon: pinIcon('start'), interactive: false }).addTo(drawn);
  }

  function onPos(pos) {
    var c = pos.coords, t = pos.timestamp || Date.now();
    var acc = c.accuracy;
    if (mode !== 'walking' || !active) return;
    if (acc > 150) { setGps('GPS débil (±' + Math.round(acc) + ' m)', 'warn'); weakCheck(); return; }
    showMe(c.latitude, c.longitude, acc);
    if (acc > MAX_ACC) { setGps('GPS débil (±' + Math.round(acc) + ' m)', 'warn'); weakCheck(); return; }
    setGps('GPS bueno (±' + Math.round(acc) + ' m)', 'ok');

    var p = { lat: +c.latitude.toFixed(6), lon: +c.longitude.toFixed(6), t: t, a: Math.round(acc * 10) / 10, s: active.seg };
    var last = active.points[active.points.length - 1];
    var newSeg = false;
    if (!last || last.s !== p.s) {
      newSeg = true;
    } else {
      var dt = (t - last.t) / 1000, d = hav(last, p);
      if (dt <= 0) return;
      if (d < MIN_MOVE) return;                       // jitter
      if (d / dt > MAX_SPEED) {                       // salto imposible a pie
        jumpRejects++;
        if (jumpRejects < 5) return;
        active.seg++; p.s = active.seg; newSeg = true; // 5 seguidos: el GPS se reubicó, arrancamos tramo nuevo
      } else active.dist += d;
    }
    jumpRejects = 0; lastAcceptAt = Date.now();
    active.points.push(p);
    pushLive(p, newSeg);
    updateHud();
    if (follow) {
      if (active.points.length === 1) map.setView([p.lat, p.lon], Math.max(map.getZoom(), 18), { animate: false });
      else map.panTo([p.lat, p.lon], { animate: true, duration: .5 });
    }
  }

  function weakCheck() {
    var now = Date.now();
    if (now - Math.max(lastAcceptAt, active ? active.start : 0) > 20000 && now - lastWarnAt > 40000) {
      lastWarnAt = now; toast(weakGpsMsg(), 7000);
    }
  }

  async function onErr(err) {
    if (mode !== 'walking') return;
    if (err.code === 1) { // permiso denegado
      var keep = active && active.points.length >= 2;
      stopTracking();
      if (keep) { await finishWalk(true); }
      else { active = null; try { localStorage.removeItem(K_ACTIVE); } catch (e) {} resetIdle(); }
      setGps('GPS: sin permiso', 'bad');
      await permissionHelp();
    } else if (err.code === 2) {
      setGps('GPS: sin señal', 'bad');
      if (Date.now() - lastWarnAt > 30000) { lastWarnAt = Date.now(); toast('Tu teléfono no puede determinar la ubicación ahora. ' + weakGpsMsg(), 8000); }
    } else { // timeout
      setGps('GPS: buscando…', 'warn');
      if (Date.now() - lastWarnAt > 30000) { lastWarnAt = Date.now(); toast('El GPS está tardando en responder. Salí al aire libre y esperá un momento; seguimos intentando.', 7000); }
    }
  }

  function beginTracking() {
    setMode('walking');
    jumpRejects = 0; lastAcceptAt = 0; lastWarnAt = 0;
    liveSegIdx = -1;
    follow = true; $('btnCenter').hidden = true;
    drawLive();
    liveSegIdx = Object.keys(liveLines).length - 1;
    setGps('GPS: buscando…', 'warn');
    updateHud();
    watchId = navigator.geolocation.watchPosition(onPos, onErr, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
    timers.tick = setInterval(updateHud, 1000);
    timers.save = setInterval(saveActive, SAVE_EVERY);
    timers.watch = setInterval(function () { if (mode === 'walking') weakCheck(); }, 5000);
    acquireWL();
  }

  function stopTracking() {
    if (watchId != null) { try { navigator.geolocation.clearWatch(watchId); } catch (e) {} watchId = null; }
    clearInterval(timers.tick); clearInterval(timers.save); clearInterval(timers.watch);
    releaseWL(); clearMe();
  }

  function resetIdle() {
    drawn.clearLayers(); liveLines = {}; viewing = null;
    $('summary').hidden = true; $('history').hidden = true;
    setMode('idle'); setGps('GPS: apagado', '');
  }

  async function startWalk() {
    if (!('geolocation' in navigator)) {
      await modal({ title: 'Sin ubicación', html: '<p>Este navegador no tiene servicio de ubicación. Probá con Chrome (Android) o Safari (iPhone).</p>' });
      return;
    }
    if (window.isSecureContext === false) {
      await modal({ title: 'Conexión no segura', html: '<p>La ubicación solo funciona abriendo la página con <b>https://</b>.</p>' });
      return;
    }
    drawn.clearLayers(); $('summary').hidden = true; viewing = null;
    var now = Date.now();
    active = { id: uid(), start: now, paused: 0, lastSeen: now, seg: 0, dist: 0, points: [] };
    saveActive();
    beginTracking();
  }

  function buildWalk(a, end) {
    var st = stats(a.points);
    return { id: a.id, start: a.points.length ? Math.min(a.start, a.points[0].t) : a.start, end: end, dur: Math.max(0, end - a.start - a.paused), dist: st.dist, points: a.points };
  }

  async function finishWalk(silent) {
    stopTracking();
    var a = active, end = silent && a.lastSeen ? Math.max(a.lastSeen, a.points.length ? a.points[a.points.length - 1].t : 0) : Date.now();
    active = null;
    try { localStorage.removeItem(K_ACTIVE); } catch (e) {}
    if (!a || a.points.length < 2) {
      resetIdle();
      await modal({ title: 'Caminata muy corta', html: '<p>No se registraron suficientes puntos para guardar el recorrido. ' + weakGpsMsg() + '</p>' });
      return;
    }
    var walk = buildWalk(a, end);
    var h = history(); h.unshift(walk); writeJSON(K_HIST, h);
    showWalk(walk, { imported: false, saved: true, title: 'Caminata terminada 🎉' });
  }

  $('btnMain').addEventListener('click', async function () {
    if (mode === 'idle') return startWalk();
    if (mode === 'walking') {
      var ok = await modal({ title: '¿Finalizar la caminata?', html: '<p>Vamos a guardar el recorrido en tu historial.</p>', buttons: [{ text: 'Sí, finalizar', value: true, cls: 'danger' }, { text: 'Seguir caminando', value: false }] });
      if (ok) await finishWalk(false);
    }
  });

  map.on('dragstart', function () { if (mode === 'walking') { follow = false; $('btnCenter').hidden = false; } });
  $('btnCenter').addEventListener('click', function () {
    follow = true; $('btnCenter').hidden = true;
    var l = active && active.points[active.points.length - 1];
    if (l) map.setView([l.lat, l.lon], Math.max(map.getZoom(), 17));
  });

  // ---------- Ver caminata + resumen ----------
  function showWalk(walk, opts) {
    opts = opts || {};
    drawn.clearLayers(); clearMe();
    $('history').hidden = true;
    viewing = { walk: walk, imported: !!opts.imported, saved: !!opts.saved };
    setMode('viewing');
    setGps('Mostrando recorrido', '');
    addRoute(walk.points);
    var pts = walk.points;
    if (pts.length) {
      L.marker([pts[0].lat, pts[0].lon], { icon: pinIcon('start'), title: 'Inicio', zIndexOffset: 500 }).bindTooltip('Inicio').addTo(drawn);
      var e = pts[pts.length - 1];
      L.marker([e.lat, e.lon], { icon: pinIcon('end'), title: 'Fin', zIndexOffset: 600 }).bindTooltip('Fin').addTo(drawn);
    }
    $('summary').hidden = false;
    fillSummary(walk, opts);
    setTimeout(function () {
      map.invalidateSize();
      if (pts.length) map.fitBounds(L.latLngBounds(pts.map(function (p) { return [p.lat, p.lon]; })), { paddingTopLeft: [30, 70], paddingBottomRight: [30, $('summary').offsetHeight + 20], maxZoom: 19, animate: false });
    }, 30);
  }
  function fillSummary(w, opts) {
    var pace = paceOf(w.dist, w.dur);
    $('sTitle').textContent = opts.title || (opts.imported ? 'Caminata importada' : 'Caminata del ' + fmtDateShort(w.start));
    $('sFecha').textContent = fmtDate(w.start);
    $('sIni').textContent = fmtTime(w.start);
    $('sFin').textContent = fmtTime(w.end);
    $('sDur').textContent = fmtDur(w.dur);
    $('sDist').textContent = fmtKm(w.dist) + ' km';
    $('sPace').textContent = pace == null ? '—' : fmtPace(pace) + ' min/km';
    $('aSave').hidden = !(viewing.imported && !viewing.saved);
    $('aShare').hidden = !navigator.share;
  }
  function closeWalk() { resetIdle(); }
  $('sClose').addEventListener('click', closeWalk);
  $('aClose').addEventListener('click', closeWalk);
  $('aSave').addEventListener('click', function () {
    if (!viewing || viewing.saved) return;
    var h = history(); h.unshift(viewing.walk); if (writeJSON(K_HIST, h)) { viewing.saved = true; $('aSave').hidden = true; toast('Guardada en el historial ✅'); }
  });

  // ---------- Historial ----------
  function renderHistory() {
    var h = history(), ul = $('hList');
    if (!h.length) { ul.innerHTML = '<li class="empty">Todavía no hay caminatas guardadas. Tocá <b>Iniciar</b> para registrar la primera.</li>'; return; }
    ul.innerHTML = h.map(function (w) {
      return '<li data-id="' + esc(w.id) + '"><div class="t">' + esc(fmtDate(w.start)) + ' · ' + esc(fmtHM(w.start)) + '</div>' +
        '<div class="m">' + fmtKm(w.dist) + ' km · ' + fmtDur(w.dur) + ' · ' + fmtPace(paceOf(w.dist, w.dur)) + ' min/km</div>' +
        '<div class="b"><button data-act="ver">🗺️ Ver en el mapa</button><button data-act="del" class="del">🗑️ Borrar</button></div></li>';
    }).join('');
  }
  $('btnHistory').addEventListener('click', function () {
    if (mode === 'viewing') $('summary').hidden = true;
    renderHistory(); $('history').hidden = false;
  });
  $('hClose').addEventListener('click', function () { $('history').hidden = true; if (mode === 'viewing') $('summary').hidden = false; });
  $('hList').addEventListener('click', async function (e) {
    var btn = e.target.closest('button'); if (!btn) return;
    var id = btn.closest('li').getAttribute('data-id');
    var h = history(), w = h.filter(function (x) { return x.id === id; })[0];
    if (!w) return;
    if (btn.getAttribute('data-act') === 'ver') {
      if (mode === 'walking') { toast('Primero finalizá la caminata en curso.'); return; }
      showWalk(w, { imported: false, saved: true });
    } else if (btn.getAttribute('data-act') === 'del') {
      var ok = await modal({ title: '¿Borrar esta caminata?', html: '<p>' + esc(fmtDate(w.start)) + ' · ' + fmtKm(w.dist) + ' km.<br>No se puede deshacer.</p>', buttons: [{ text: 'Sí, borrar', value: true, cls: 'danger' }, { text: 'Cancelar', value: false }] });
      if (!ok) return;
      writeJSON(K_HIST, history().filter(function (x) { return x.id !== id; }));
      if (viewing && viewing.walk.id === id) { viewing.saved = false; }
      renderHistory(); toast('Caminata borrada');
    }
  });
  $('btnHelp').addEventListener('click', function () {
    modal({
      title: 'Ayuda',
      html: '<p><b>¿Cómo se usa?</b> Tocá <b>Iniciar</b>, permití la ubicación y caminá. Al terminar, tocá <b>Finalizar</b>.</p>' +
        '<p><b>🔒 Privacidad:</b> tu ubicación nunca sale del teléfono. No hay cuentas ni analíticas; solo se descargan los mosaicos del mapa.</p>' +
        '<p><b>🔋 Importante:</b> dejá la app abierta y la pantalla encendida mientras caminás. En iPhone (y algunos Android) el GPS se detiene si bloqueás la pantalla o cambiás de app.</p>' +
        '<p><b>📲 Instalarla:</b> en Chrome tocá ⋮ → «Agregar a la pantalla principal»; en Safari tocá Compartir → «Agregar a inicio».</p>' +
        '<p><b>💾 Respaldo:</b> las caminatas viven en este navegador; si borrás los datos del sitio se pierden. Exportá el GPX de las que quieras conservar.</p>'
    });
  });

  // ---------- GPX ----------
  function toGpx(w) {
    var iso = function (t) { return new Date(t).toISOString(); };
    var name = 'Caminata ' + new Date(w.start).toLocaleDateString('sv-SE') + ' ' + new Date(w.start).toTimeString().slice(0, 5);
    var x = '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<gpx version="1.1" creator="Mis recorridos" xmlns="http://www.topografix.com/GPX/1/1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">\n' +
      '  <metadata>\n    <name>' + esc(name) + '</name>\n' + (w.start != null ? '    <time>' + iso(w.start) + '</time>\n' : '') + '  </metadata>\n' +
      '  <trk>\n    <name>' + esc(name) + '</name>\n';
    var cur = null;
    w.points.forEach(function (p) {
      if (cur !== p.s) { if (cur !== null) x += '    </trkseg>\n'; x += '    <trkseg>\n'; cur = p.s; }
      x += '      <trkpt lat="' + p.lat.toFixed(6) + '" lon="' + p.lon.toFixed(6) + '">' + (p.t != null ? '<time>' + iso(p.t) + '</time>' : '') + '</trkpt>\n';
    });
    if (cur !== null) x += '    </trkseg>\n';
    return x + '  </trk>\n</gpx>\n';
  }
  function fileBase(w) { var d = new Date(w.start != null ? w.start : Date.now()); return 'caminata-' + d.toLocaleDateString('sv-SE') + '-' + pad(d.getHours()) + pad(d.getMinutes()); }
  function download(blob, name) {
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 15000);
  }
  function gpxBlob(w) { return new Blob([toGpx(w)], { type: 'application/gpx+xml' }); }

  function parseGpx(text) {
    var doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('xml');
    var q = function (root, n) { return Array.prototype.slice.call(root.getElementsByTagNameNS('*', n)); };
    var pts = [], seg = 0;
    function readPt(el, s) {
      var lat = parseFloat(el.getAttribute('lat')), lon = parseFloat(el.getAttribute('lon'));
      if (!isFinite(lat) || !isFinite(lon)) return;
      var te = q(el, 'time')[0], t = te ? Date.parse(te.textContent.trim()) : NaN;
      pts.push({ lat: lat, lon: lon, t: isFinite(t) ? t : null, a: null, s: s });
    }
    q(doc, 'trkseg').forEach(function (sg) { q(sg, 'trkpt').forEach(function (p) { readPt(p, seg); }); seg++; });
    if (!pts.length) q(doc, 'trkpt').forEach(function (p) { readPt(p, 0); });
    if (!pts.length) q(doc, 'rtept').forEach(function (p) { readPt(p, 0); });
    if (!pts.length) q(doc, 'wpt').forEach(function (p) { readPt(p, 0); });
    if (pts.length < 2) throw new Error('puntos');
    var st = stats(pts);
    var withT = pts.filter(function (p) { return p.t != null; });
    var start = withT.length ? withT[0].t : null, end = withT.length ? withT[withT.length - 1].t : null;
    if (start == null) { var mt = q(doc, 'metadata')[0]; var m = mt && q(mt, 'time')[0]; var mm = m ? Date.parse(m.textContent) : NaN; if (isFinite(mm)) start = mm; }
    return { id: uid(), start: start, end: end, dur: st.dur, dist: st.dist, points: pts };
  }

  $('hImport').addEventListener('click', function () { $('fileGpx').value = ''; $('fileGpx').click(); });
  $('fileGpx').addEventListener('change', async function (e) {
    var f = e.target.files && e.target.files[0]; if (!f) return;
    if (mode === 'walking') { toast('Primero finalizá la caminata en curso.'); return; }
    try { var w = parseGpx(await f.text()); showWalk(w, { imported: true, saved: false, title: 'Caminata importada' }); }
    catch (err) { await modal({ title: 'No pudimos leer el archivo', html: '<p>Parece que no es un GPX válido o no tiene un recorrido con al menos 2 puntos. Probá con otro archivo <b>.gpx</b>.</p>' }); }
  });
  $('aGpx').addEventListener('click', function () { if (viewing) download(gpxBlob(viewing.walk), fileBase(viewing.walk) + '.gpx'); });

  // ---------- Imagen PNG ----------
  function lonX(lon, z) { return (lon + 180) / 360 * 256 * Math.pow(2, z); }
  function latY(lat, z) { var s = Math.sin(lat * Math.PI / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 256 * Math.pow(2, z); }
  function loadTile(url) {
    return new Promise(function (res) {
      var im = new Image(); im.crossOrigin = 'anonymous';
      var to = setTimeout(function () { res(null); }, 9000);
      im.onload = function () { clearTimeout(to); res(im); };
      im.onerror = function () { clearTimeout(to); res(null); };
      im.src = url;
    });
  }
  async function renderPng(w, withTiles) {
    var W = 1080, H = 1350, MH = 980, PAD = 90;
    var cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    var g = cv.getContext('2d');
    g.fillStyle = '#16301f'; g.fillRect(0, 0, W, H);
    var pts = w.points;
    var lats = pts.map(function (p) { return p.lat; }), lons = pts.map(function (p) { return p.lon; });
    var minLat = Math.min.apply(null, lats), maxLat = Math.max.apply(null, lats), minLon = Math.min.apply(null, lons), maxLon = Math.max.apply(null, lons);
    var z = 18;
    for (; z > 3; z--) {
      if (lonX(maxLon, z) - lonX(minLon, z) <= W - 2 * PAD && latY(minLat, z) - latY(maxLat, z) <= MH - 2 * PAD) break;
    }
    var cx = (lonX(minLon, z) + lonX(maxLon, z)) / 2, cy = (latY(minLat, z) + latY(maxLat, z)) / 2;
    var ox = cx - W / 2, oy = cy - MH / 2;
    var n = Math.pow(2, z);
    var tilesOk = 0;
    if (withTiles) {
      var jobs = [];
      for (var tx = Math.floor(ox / 256); tx <= Math.floor((ox + W) / 256); tx++) {
        for (var ty = Math.floor(oy / 256); ty <= Math.floor((oy + MH) / 256); ty++) {
          if (ty < 0 || ty >= n) continue;
          (function (tx, ty) {
            var url = ESRI + 'World_Imagery/MapServer/tile/' + z + '/' + ty + '/' + (((tx % n) + n) % n);
            jobs.push(loadTile(url).then(function (im) { if (im) { g.drawImage(im, Math.round(tx * 256 - ox), Math.round(ty * 256 - oy), 256, 256); tilesOk++; } }));
          })(tx, ty);
        }
      }
      await Promise.all(jobs);
    }
    // Recorte del área del mapa y ruta
    g.save(); g.beginPath(); g.rect(0, 0, W, MH); g.clip();
    var proj = function (p) { return [lonX(p.lon, z) - ox, latY(p.lat, z) - oy]; };
    var line = function (color, width) {
      g.strokeStyle = color; g.lineWidth = width; g.lineJoin = 'round'; g.lineCap = 'round';
      var cur = null;
      g.beginPath();
      pts.forEach(function (p) { var q = proj(p); if (cur !== p.s) { g.moveTo(q[0], q[1]); cur = p.s; } else g.lineTo(q[0], q[1]); });
      g.stroke();
    };
    line('rgba(0,0,0,.55)', 14); line('#ffd400', 8);
    var dot = function (p, c) { var q = proj(p); g.beginPath(); g.arc(q[0], q[1], 17, 0, 7); g.fillStyle = c; g.fill(); g.lineWidth = 6; g.strokeStyle = '#fff'; g.stroke(); };
    dot(pts[0], '#1fb85f'); dot(pts[pts.length - 1], '#e5383b');
    g.restore();
    if (withTiles && tilesOk) { g.fillStyle = 'rgba(0,0,0,.5)'; g.font = '16px sans-serif'; g.textAlign = 'right'; g.fillStyle = 'rgba(255,255,255,.85)'; g.fillText('Imágenes © Esri, Maxar, Earthstar Geographics', W - 12, MH - 10); }
    // Panel de resumen
    g.textAlign = 'left';
    var grad = g.createLinearGradient(0, MH, 0, H); grad.addColorStop(0, '#0f3d24'); grad.addColorStop(1, '#0a2616');
    g.fillStyle = grad; g.fillRect(0, MH, W, H - MH);
    g.fillStyle = '#7ee2a8'; g.font = '700 30px system-ui, sans-serif'; g.fillText('MIS RECORRIDOS', 54, MH + 58);
    g.fillStyle = '#fff'; g.font = '600 34px system-ui, sans-serif';
    var fecha = fmtDate(w.start); fecha = fecha.charAt(0).toUpperCase() + fecha.slice(1);
    g.fillText(fecha, 54, MH + 106);
    g.font = '800 96px system-ui, sans-serif'; g.fillText(fmtKm(w.dist) + ' km', 54, MH + 210);
    var pace = paceOf(w.dist, w.dur);
    var cols = [['Duración', fmtDur(w.dur)], ['Ritmo', pace == null ? '—' : fmtPace(pace) + ' /km'], ['Horario', w.start == null ? '—' : fmtHM(w.start) + ' – ' + fmtHM(w.end)]];
    cols.forEach(function (c, i) {
      var x = [54, 300, 540][i];
      g.fillStyle = '#9fd3b4'; g.font = '600 24px system-ui, sans-serif'; g.fillText(c[0], x, MH + 265);
      g.fillStyle = '#fff'; g.font = '700 34px system-ui, sans-serif'; g.fillText(c[1], x, MH + 312);
    });
    return new Promise(function (res, rej) { cv.toBlob(function (b) { b ? res(b) : rej(new Error('blob')); }, 'image/png'); });
  }
  async function makePng(w) {
    try { return await renderPng(w, true); }
    catch (e) { return await renderPng(w, false); } // canvas "tainted": sin mosaicos
  }
  $('aImg').addEventListener('click', async function () {
    if (!viewing) return;
    var b = $('aImg'); b.disabled = true; var old = b.textContent; b.textContent = 'Generando…';
    try { var blob = await makePng(viewing.walk); download(blob, fileBase(viewing.walk) + '.png'); }
    catch (e) { toast('No se pudo generar la imagen. Probá de nuevo.'); }
    b.disabled = false; b.textContent = old;
  });
  $('aShare').addEventListener('click', async function () {
    if (!viewing) return;
    var w = viewing.walk;
    try {
      var file = new File([gpxBlob(w)], fileBase(w) + '.gpx', { type: 'application/gpx+xml' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: 'Mi caminata', text: fmtKm(w.dist) + ' km' }); return; }
      var png = new File([await makePng(w)], fileBase(w) + '.png', { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [png] })) { await navigator.share({ files: [png], title: 'Mi caminata', text: fmtKm(w.dist) + ' km · ' + fmtDur(w.dur) }); return; }
      toast('Tu navegador no permite compartir archivos. Usá «GPX» o «Imagen» para descargarlos.', 6000);
    } catch (e) { if (e && e.name !== 'AbortError') toast('No se pudo compartir. Usá «GPX» o «Imagen» para descargar.', 6000); }
  });

  // ---------- Recuperar caminata sin terminar ----------
  async function checkRecovery() {
    var a = readJSON(K_ACTIVE, null);
    if (!a || !a.start) return;
    var n = (a.points || []).length;
    var ago = a.lastSeen ? fmtDur(Date.now() - a.lastSeen) : '—';
    var r = await modal({
      title: 'Caminata sin terminar',
      html: '<p>Encontramos una caminata que quedó abierta: <b>' + fmtKm(a.dist || 0) + ' km</b>, ' + n + ' puntos, iniciada el ' + esc(fmtDate(a.start)) + ' a las ' + esc(fmtTime(a.start)) + '.</p><p>Última actividad hace ' + ago + ' (h:min:s).</p>',
      buttons: [{ text: '▶️ Reanudar', value: 'resume', cls: 'primary' }, { text: '✅ Finalizar y guardar', value: 'finish' }, { text: '🗑️ Descartar', value: 'discard', cls: 'danger' }]
    });
    if (r === 'resume') {
      active = a; active.points = a.points || []; active.paused = (a.paused || 0) + Math.max(0, Date.now() - (a.lastSeen || Date.now()));
      active.seg = (a.seg || 0) + 1; active.dist = a.dist || 0;
      beginTracking();
    } else if (r === 'finish') {
      active = a; active.points = a.points || []; active.paused = a.paused || 0;
      mode = 'walking'; await finishWalk(true);
    } else {
      var ok = await modal({ title: '¿Descartar la caminata?', html: '<p>Se va a borrar sin guardarla.</p>', buttons: [{ text: 'Sí, descartar', value: true, cls: 'danger' }, { text: 'Volver', value: false }] });
      if (ok) { try { localStorage.removeItem(K_ACTIVE); } catch (e) {} } else return checkRecovery();
    }
  }

  // ---------- Inicio ----------
  setMode('idle');
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(function () {});
  checkRecovery();
  // Centrar en la posición actual al abrir (si ya hay permiso), sin pedirlo
  if (navigator.permissions && navigator.permissions.query && navigator.geolocation) {
    navigator.permissions.query({ name: 'geolocation' }).then(function (s) {
      if (s.state === 'granted') navigator.geolocation.getCurrentPosition(function (p) { if (mode === 'idle') map.setView([p.coords.latitude, p.coords.longitude], 16); }, function () {}, { timeout: 8000, maximumAge: 60000 });
    }).catch(function () {});
  }
})();
