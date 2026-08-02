document.addEventListener('DOMContentLoaded', function() {
    var DEFAULT_FIREBASE_CONFIG = {
        apiKey: "AIzaSyCetvywXWmV3bWlsR3w4DGERcx7lILvRnE",
        authDomain: "todolist-3d4ea.firebaseapp.com",
        databaseURL: "https://todolist-3d4ea-default-rtdb.firebaseio.com",
        projectId: "todolist-3d4ea",
        storageBucket: "todolist-3d4ea.firebasestorage.app",
        messagingSenderId: "258661146885",
        appId: "1:258661146885:web:3dcd344256cfbe1f2e576c",
        measurementId: "G-E00PV7VVD1"
    };
    var DEFAULT_FIREBASE_LIST_ID = 'obra-123';

    var dbRef = null, unsubListener = null, firebaseConnected = false, firebaseListId = null;
    var hasAnnouncedFirstSync = false;
    var applyingRemote = false, syncTimeout = null, lastLocalUpdate = 0;

    var lastAlertedHour = {};
    var lastAlertedMinute2t = {};
    var chartJsLoading = false;

    function generateId(prefix) {
        return prefix + '-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9);
    }

    var DEVICE_ID = localStorage.getItem('deviceId');
    if (!DEVICE_ID) {
        DEVICE_ID = generateId('dev');
        localStorage.setItem('deviceId', DEVICE_ID);
    }

    var REPAIR_ALERT_THRESHOLD = 2;
    var lastActiveTaskEl = null;
    var lastActiveSubEl = null;
    var subTimerIntervals = {};

    function normalizeKey(text) {
        return (text || '').trim().toLowerCase().replace(/\s+/g, ' ');
    }

    function loadScrapRecords() {
        try { return JSON.parse(localStorage.getItem('scrapRecords') || '[]'); }
        catch (e) { return []; }
    }
    
    function saveScrapRecords(list) {
        localStorage.setItem('scrapRecords', JSON.stringify(list));
        syncToFirebase();
        refreshChartsIfOpen();
        renderScrapHistory();
    }

    function loadRepairCounters() {
        try { return JSON.parse(localStorage.getItem('repairCounters') || '{}'); }
        catch (e) { return {}; }
    }
    
    function saveRepairCounters(obj) {
        localStorage.setItem('repairCounters', JSON.stringify(obj));
        syncToFirebase();
    }

    function loadAnomalies() {
        try { return JSON.parse(localStorage.getItem('anomalies') || '[]'); }
        catch (e) { return []; }
    }
    
    function saveAnomalies(list) {
        localStorage.setItem('anomalies', JSON.stringify(list));
        syncToFirebase();
        refreshChartsIfOpen();
    }

    function readPreview(img) {
        if (!img) return null;
        var src = img.getAttribute('src');
        if (!src || src.indexOf('data:') !== 0) return null;
        return src;
    }

    function compressDataUrl(dataUrl, maxSize, quality, done) {
        var img = new Image();
        img.onload = function() {
            try {
                var w = img.naturalWidth || img.width;
                var h = img.naturalHeight || img.height;
                if (!w || !h) { done(dataUrl); return; }
                var scale = Math.min(1, maxSize / Math.max(w, h));
                w = Math.max(1, Math.round(w * scale));
                h = Math.max(1, Math.round(h * scale));
                var canvas = document.createElement('canvas');
                canvas.width = w; canvas.height = h;
                var ctx = canvas.getContext('2d');
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, w, h);
                ctx.drawImage(img, 0, 0, w, h);
                var out = canvas.toDataURL('image/jpeg', quality);
                done(out && out.length < dataUrl.length ? out : dataUrl);
            } catch (e) {
                done(dataUrl);
            }
        };
        img.onerror = function() { done(dataUrl); };
        img.src = dataUrl;
    }

    function compressImageFile(file, maxSize, quality, done) {
        var reader = new FileReader();
        reader.onload = function(e) { compressDataUrl(e.target.result, maxSize, quality, done); };
        reader.onerror = function() { console.warn('No se pudo leer el archivo'); };
        reader.readAsDataURL(file);
    }

    function escapeHtml(text) {
        var div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    var voiceControl = { pause: function() {}, resume: function() {} };

    function speak(text) {
        if (!window.speechSynthesis) return;
        window.speechSynthesis.cancel();
        var u = new SpeechSynthesisUtterance(text);
        u.lang = 'es-ES'; u.rate = 1; u.pitch = 1;
        voiceControl.pause();
        u.onend = function() { voiceControl.resume(); };
        u.onerror = function() { voiceControl.resume(); };
        window.speechSynthesis.speak(u);
    }

    function extractSpokenName(text) {
        var cleanName = (text || '').trim();
        // Quita frases de relleno tipo "mi nombre es", "me llamo", "soy", etc.
        cleanName = cleanName.replace(/^(mi nombre es|me llamo|soy|nombre|yo soy)\s+/i, '');
        // Si el micrófono captó la pregunta completa (p.ej. "quien va a realizar este trabajo miguel"
        // o "va a realizar este trabajo jesus"), quédate solo con lo que viene después de esa frase.
        cleanName = cleanName.replace(/^.*(este trabajo|esta tarea|esta actividad|realizar este trabajo)\s+/i, '');
        cleanName = cleanName.trim();
        // Como red de seguridad extra: si aun así quedaron varias palabras, usa solo la última
        // (los nombres propios casi siempre son una sola palabra).
        var words = cleanName.split(/\s+/).filter(Boolean);
        if (words.length > 2) cleanName = words[words.length - 1];
        return cleanName;
    }

    var taskInput = document.getElementById('task-input');
    var addTaskBtn = document.getElementById('add-task-btn');
    var taskList = document.getElementById('task-list');
    var menuToggle = document.getElementById('menu-toggle');
    var menuOverlay = document.getElementById('menu-overlay');
    var menuDrawer = document.getElementById('menu-drawer');
    var closeMenuBtn = document.getElementById('close-menu');
    var archivePanel = document.getElementById('archive-panel');
    var archiveContent = document.getElementById('archive-content');
    var viewArchiveBtn = document.getElementById('view-archive');
    var connectFirebaseBtn = document.getElementById('connect-firebase');
    var resetShiftBtn = document.getElementById('reset-shift-btn');

    function showMenu() {
        if (menuDrawer) { menuDrawer.classList.add('open'); menuDrawer.setAttribute('aria-hidden', 'false'); }
        if (menuOverlay) menuOverlay.classList.add('open');
    }
    
    function hideMenu() {
        if (menuDrawer) { menuDrawer.classList.remove('open'); menuDrawer.setAttribute('aria-hidden', 'true'); }
        if (menuOverlay) menuOverlay.classList.remove('open');
    }
    
    if (menuToggle) menuToggle.addEventListener('click', showMenu);
    if (closeMenuBtn) closeMenuBtn.addEventListener('click', hideMenu);
    if (menuOverlay) menuOverlay.addEventListener('click', hideMenu);

    // FUNCIÓN DE REINICIO TOTAL (BORRA TODO AL INSTANTE)
    function executeResetShift() {
        localStorage.removeItem('tasks');
        localStorage.removeItem('archives');
        localStorage.removeItem('scrapRecords');
        localStorage.removeItem('repairCounters');
        localStorage.removeItem('anomalies');
        
        if (taskList) taskList.innerHTML = '';
        renderArchivePanel();
        syncToFirebase();
        refreshChartsIfOpen();
        renderScrapHistory();
        
        speak('Sistema borrado. Todo limpio.');
    }

    if (resetShiftBtn) {
        resetShiftBtn.addEventListener('click', function() {
            hideMenu();
            executeResetShift();
        });
    }

    function updateFirebaseStatus(text, ok) {
        var el = document.getElementById('firebase-status');
        if (el) { el.textContent = text; el.style.color = ok ? '#48bb78' : '#f56565'; }
    }

    function updateSyncCodeDisplay(listId) {
        var el = document.getElementById('sync-code-value');
        if (el) el.textContent = listId || DEFAULT_FIREBASE_LIST_ID;
    }

    function connectFirebase(cfg, listId) {
        try {
            if (!firebase.apps || firebase.apps.length === 0) {
                firebase.initializeApp(cfg);
            }
            dbRef = firebase.database().ref('todolists/' + listId);
            firebaseConnected = true;
            firebaseListId = listId;
            localStorage.setItem('firebaseConfig', JSON.stringify(cfg));
            localStorage.setItem('firebaseListId', listId);
            updateFirebaseStatus('Conectado: ' + listId, true);
            updateSyncCodeDisplay(listId);
            speak('Firebase conectado');
            startRealtimeListener();
        } catch (e) {
            updateFirebaseStatus('Error: ' + e.message, false);
        }
    }

    function startRealtimeListener() {
        if (!dbRef) return;
        if (unsubListener) { dbRef.off('value', unsubListener); unsubListener = null; }

        var firstSnapshot = true;

        unsubListener = dbRef.on('value', function(snapshot) {
            try {
                if (firstSnapshot) {
                    firstSnapshot = false;
                    if (!snapshot.exists()) {
                        var localTasks = localStorage.getItem('tasks');
                        if (localTasks && localTasks !== '[]') { syncToFirebase(); }
                        return;
                    }
                }

                if (!snapshot.exists()) return;
                var data = snapshot.val();
                if (!data || !data.state) return;
                var remoteState = data.state;

                if (remoteState.updatedBy && remoteState.updatedBy === DEVICE_ID) {
                    lastLocalUpdate = new Date(remoteState.lastUpdated || Date.now()).getTime();
                    localStorage.setItem('stateLastUpdated', remoteState.lastUpdated || new Date().toISOString());
                    return;
                }

                applyingRemote = true;
                var cleanImg = function(v) { return (v && v.indexOf('data:') === 0) ? v : null; };
                var cleanSubs = function(list) {
                    return (list || []).map(function(st) {
                        var copy = {};
                        for (var k in st) { if (st.hasOwnProperty(k)) copy[k] = st[k]; }
                        copy.requirementImage = cleanImg(st.requirementImage);
                        copy.reviewImage = cleanImg(st.reviewImage);
                        return copy;
                    });
                };
                
                var cleanTasks = (remoteState.tasks || []).map(function(t) {
                    var copy = {};
                    for (var k in t) { if (t.hasOwnProperty(k)) copy[k] = t[k]; }
                    copy.subTasks = cleanSubs(t.subTasks);
                    return copy;
                });
                
                var cleanArchives = (remoteState.archives || []).map(function(a) {
                    var copy = {};
                    for (var k in a) { if (a.hasOwnProperty(k)) copy[k] = a[k]; }
                    copy.subtasks = cleanSubs(a.subtasks);
                    return copy;
                });

                try {
                    localStorage.setItem('tasks', JSON.stringify(cleanTasks));
                    localStorage.setItem('archives', JSON.stringify(cleanArchives));
                    localStorage.setItem('scrapRecords', JSON.stringify(remoteState.scrapRecords || []));
                    localStorage.setItem('repairCounters', JSON.stringify(remoteState.repairCounters || {}));
                    localStorage.setItem('anomalies', JSON.stringify(remoteState.anomalies || []));
                    localStorage.setItem('stateLastUpdated', remoteState.lastUpdated);
                    lastLocalUpdate = new Date(remoteState.lastUpdated || Date.now()).getTime();

                    taskList.innerHTML = '';
                    loadTasks();
                    renderArchivePanel();
                    updateDeadlines();
                    refreshChartsIfOpen();
                    renderScrapHistory();

                    if (!hasAnnouncedFirstSync) {
                        hasAnnouncedFirstSync = true;
                        speak('Datos sincronizados');
                    }
                } finally {
                    setTimeout(function() { applyingRemote = false; }, 600);
                }
            } catch (e) {
                updateFirebaseStatus('Error sync: ' + e.message, false);
            }
        });
    }

    function syncToFirebase() {
        if (!firebaseConnected || applyingRemote || !dbRef) return;
        if (syncTimeout) clearTimeout(syncTimeout);
        syncTimeout = setTimeout(function() { _doSync(); }, 200);
    }

    function _doSync() {
        if (!firebaseConnected || applyingRemote || !dbRef) return;
        var tasks = JSON.parse(localStorage.getItem('tasks') || '[]');
        var archives = JSON.parse(localStorage.getItem('archives') || '[]');
        var scrapRecords = loadScrapRecords();
        var repairCounters = loadRepairCounters();
        var anomalies = loadAnomalies();
        var now = new Date().toISOString();

        var state = {
            tasks: tasks,
            archives: archives,
            scrapRecords: scrapRecords,
            repairCounters: repairCounters,
            anomalies: anomalies,
            lastUpdated: now,
            updatedBy: DEVICE_ID
        };

        dbRef.set({ state: state }).then(function() {
            updateFirebaseStatus('Sincronizado: ' + firebaseListId, true);
        }).catch(function(e) {
            updateFirebaseStatus('Error al sincronizar', false);
        });
    }

    function tryAutoReconnect() {
        var cfgRaw = localStorage.getItem('firebaseConfig');
        var listId = localStorage.getItem('firebaseListId');
        if (cfgRaw && listId) {
            try { connectFirebase(JSON.parse(cfgRaw), listId); return; } catch (e) {}
        }
        connectFirebase(DEFAULT_FIREBASE_CONFIG, DEFAULT_FIREBASE_LIST_ID);
    }

    if (connectFirebaseBtn) connectFirebaseBtn.addEventListener('click', function() {
        var modal = document.getElementById('firebase-modal');
        var configInput = document.getElementById('firebase-config-input');
        var listIdInput = document.getElementById('firebase-list-id');
        var connectBtn = document.getElementById('firebase-modal-connect');
        var defaultBtn = document.getElementById('firebase-modal-default');
        var cancelBtn = document.getElementById('firebase-modal-cancel');

        if (!modal || !listIdInput) return;
        
        configInput.value = localStorage.getItem('firebaseConfig') || '';
        listIdInput.value = localStorage.getItem('firebaseListId') || DEFAULT_FIREBASE_LIST_ID;
        modal.hidden = false;

        var closeModal = function() { modal.hidden = true; };
        if (connectBtn) connectBtn.onclick = function() {
            var cfgRaw = configInput.value.trim();
            var listId = listIdInput.value.trim();
            if (!listId) return;
            if (cfgRaw) {
                try { connectFirebase(JSON.parse(cfgRaw), listId); } catch (e) { alert('JSON invalido'); return; }
            } else { connectFirebase(DEFAULT_FIREBASE_CONFIG, listId); }
            closeModal();
        };
        if (defaultBtn) defaultBtn.onclick = function() {
            connectFirebase(DEFAULT_FIREBASE_CONFIG, DEFAULT_FIREBASE_LIST_ID);
            closeModal();
        };
        if (cancelBtn) cancelBtn.onclick = closeModal;
        hideMenu();
    });

    function askWorkerName(title, label, callback) {
        var modal = document.getElementById('completion-modal');
        var input = document.getElementById('completion-name-input');
        var confirmBtn = document.getElementById('completion-modal-confirm');
        var cancelBtn = document.getElementById('completion-modal-cancel');
        if (!modal || !input) { callback(null); return; }
        
        input.value = '';
        modal.hidden = false;
        setTimeout(function() { input.focus(); }, 50);
        speak('¿Quién va a realizar este trabajo?');

        var cleanup = function() {
            modal.hidden = true;
            confirmBtn.onclick = null;
            cancelBtn.onclick = null;
        };

        var confirm = function() {
            var name = input.value.trim();
            if (!name) { input.focus(); return; }
            localStorage.setItem('workerName', name);
            cleanup();
            callback(name);
        };
        confirmBtn.onclick = confirm;
        cancelBtn.onclick = function() { cleanup(); callback(null); };
    }

    function setCompletedByBadge(subEl, name) {
        var existing = subEl.querySelector('.completed-by-badge');
        if (existing) existing.remove();
        subEl.dataset.completedBy = name || '';
        if (name) {
            var badge = document.createElement('div');
            badge.className = 'completed-by-badge';
            badge.textContent = '\u2705 Completado por: ' + name;
            subEl.querySelector('.sub-task-row').insertAdjacentElement('afterend', badge);
        }
    }

    function maybeAutoArchive(taskEl) {
        if (applyingRemote || !taskEl || !document.body.contains(taskEl)) return;
        var checkboxes = taskEl.querySelectorAll('.sub-tasks input[type="checkbox"]');
        if (checkboxes.length === 0) return;
        for (var i = 0; i < checkboxes.length; i++) { if (!checkboxes[i].checked) return; }
        setTimeout(function() { if (document.body.contains(taskEl)) archiveTask(taskEl); }, 800);
    }

    function addTask(taskText, subTasks, taskId) {
        var id = taskId || generateId('task');
        var taskEl = document.createElement('div');
        taskEl.className = 'task';
        taskEl.id = id;
        taskEl.dataset.taskId = id;
        
        taskEl.innerHTML = '<div class="task-header"><h3>' + escapeHtml(taskText) + '</h3><div class="task-controls"><button class="archive-task-btn" title="Archivar">&#128230;</button></div></div><div class="progress-bar-container"><div class="progress-bar"></div></div><div class="sub-tasks"></div><div class="input-group"><input type="text" class="sub-task-input" placeholder="Añadir sub-tarea..."><button class="add-sub-task-btn">Añadir</button></div>';
        taskList.appendChild(taskEl);

        taskEl.addEventListener('click', function() { lastActiveTaskEl = taskEl; }, true);
        lastActiveTaskEl = taskEl;

        taskEl.querySelector('.archive-task-btn').addEventListener('click', function() { archiveTask(taskEl); });

        var addSubBtn = taskEl.querySelector('.add-sub-task-btn');
        var subInput = taskEl.querySelector('.sub-task-input');
        addSubBtn.addEventListener('click', function() {
            var text = subInput.value.trim();
            if (text) {
                addSubTask(taskEl, { text: text, checked: false });
                subInput.value = ''; subInput.focus();
                saveTasks();
                speak('Sub tarea agregada');
            }
        });
        subInput.addEventListener('keydown', function(e) { if (e.key === 'Enter') addSubBtn.click(); });

        if (subTasks && subTasks.length) subTasks.forEach(function(st) { addSubTask(taskEl, st); });
        updateProgress(taskEl);
    }

    function formatDuration(ms) {
        var totalSec = Math.max(0, Math.round(ms / 1000));
        var h = Math.floor(totalSec / 3600);
        var m = Math.floor((totalSec % 3600) / 60);
        var s = totalSec % 60;
        if (h > 0) return h + 'h ' + (m < 10 ? '0' : '') + m + 'm';
        return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
    }

    function stopSubTimer(subId) {
        if (subTimerIntervals[subId]) {
            clearInterval(subTimerIntervals[subId]);
            delete subTimerIntervals[subId];
        }
    }

    function startSubTimer(subEl, subId, timerBadge) {
        stopSubTimer(subId);
        var startedAt = parseInt(subEl.dataset.startedAt, 10) || Date.now();
        var tick = function() {
            if (!document.body.contains(subEl)) { stopSubTimer(subId); return; }
            timerBadge.textContent = '\u23F1\uFE0F ' + formatDuration(Date.now() - startedAt);
        };
        tick();
        subTimerIntervals[subId] = setInterval(tick, 1000);
    }

    function renderRepairBadge(repairBadge, text) {
        if (!repairBadge) return;
        var count = loadRepairCounters()[normalizeKey(text)] || 0;
        if (count > 0) {
            repairBadge.style.display = '';
            repairBadge.textContent = '\uD83D\uDD01 Reparado ' + count + (count === 1 ? ' vez' : ' veces');
            repairBadge.className = 'repair-count-badge' + (count > REPAIR_ALERT_THRESHOLD ? ' repair-alert' : '');
        } else {
            repairBadge.style.display = 'none';
        }
    }

    function registerRepair(subEl, taskEl, text, reqImage, revImage) {
        var key = normalizeKey(text);
        var counters = loadRepairCounters();
        counters[key] = (counters[key] || 0) + 1;
        saveRepairCounters(counters);

        var repairBadge = subEl.querySelector('.repair-count-badge');
        renderRepairBadge(repairBadge, text);

        if (counters[key] > REPAIR_ALERT_THRESHOLD) {
            var record = {
                id: generateId('anom'),
                subtaskText: text,
                taskName: taskEl.querySelector('h3').textContent,
                count: counters[key],
                resolvedBy: subEl.dataset.startedBy || subEl.dataset.completedBy || null,
                resolvedAt: new Date().toISOString(),
                evidenceRequirement: reqImage || null,
                evidenceReview: revImage || null,
                timestamp: new Date().toISOString()
            };
            var anomalies = loadAnomalies();
            anomalies.push(record);
            saveAnomalies(anomalies);
        }
    }

    function compareImages(srcA, srcB) {
        return new Promise(function(resolve) {
            var imageA = new Image();
            var imageB = new Image();
            var loaded = 0;
            var onLoad = function() {
                loaded += 1;
                if (loaded < 2) return;
                var width = 200, height = 200;
                var canvas = document.createElement('canvas');
                canvas.width = width; canvas.height = height;
                var ctx = canvas.getContext('2d');
                ctx.drawImage(imageA, 0, 0, width, height);
                var dataA = ctx.getImageData(0, 0, width, height).data;
                ctx.clearRect(0, 0, width, height);
                ctx.drawImage(imageB, 0, 0, width, height);
                var dataB = ctx.getImageData(0, 0, width, height).data;

                var totalDiff = 0;
                for (var i = 0; i < dataA.length; i += 4) {
                    totalDiff += Math.abs(dataA[i] - dataB[i]);
                    totalDiff += Math.abs(dataA[i + 1] - dataB[i + 1]);
                    totalDiff += Math.abs(dataA[i + 2] - dataB[i + 2]);
                }
                var maxDiff = width * height * 3 * 255;
                resolve({ normalized: totalDiff / maxDiff });
            };
            imageA.onload = onLoad;
            imageB.onload = onLoad;
            imageA.src = srcA;
            imageB.src = srcB;
        });
    }

    function verifyImages(reqPreview, revPreview, statusBadge, checkbox, subEl, taskEl, subTaskText) {
        statusBadge.textContent = 'Verificando...';
        statusBadge.className = 'status-badge status-pending';

        compareImages(reqPreview.src, revPreview.src).then(function(comparison) {
            var normalized = comparison.normalized;
            if (normalized < 0.02) {
                statusBadge.textContent = 'Foto muy similar';
                statusBadge.className = 'status-badge status-error';
                checkbox.checked = false;
                speak('Las fotos son casi idénticas, retoma la verificación');
            } else {
                statusBadge.textContent = 'Verificado';
                statusBadge.className = 'status-badge status-ok';
                checkbox.checked = true;
                checkbox.disabled = false;
                speak('Verificación completada');
                
                var startedAt = parseInt(subEl.dataset.startedAt, 10) || Date.now();
                subEl.dataset.durationMs = String(Date.now() - startedAt);
                stopSubTimer(subEl.dataset.subtaskId);
                
                var timerBadge = subEl.querySelector('.timer-badge');
                if (timerBadge) timerBadge.style.display = 'none';

                setCompletedByBadge(subEl, subEl.dataset.startedBy);
                updateProgress(taskEl);
                saveTasks();
                refreshChartsIfOpen();
                maybeAutoArchive(taskEl);
                registerRepair(subEl, taskEl, subTaskText, reqPreview.src, revPreview.src);
            }
        });
    }

    function addSubTask(taskEl, subTask) {
        var container = taskEl.querySelector('.sub-tasks');
        var subEl = document.createElement('div');
        subEl.className = 'sub-task';
        var subId = subTask.id || generateId('sub');
        subEl.dataset.subtaskId = subId;
        subEl.dataset.startedBy = subTask.startedBy || '';
        subEl.dataset.startedAt = subTask.startedAt || '';
        subEl.dataset.durationMs = subTask.durationMs || '';
        subEl.innerHTML = '<div class="sub-task-row"><input type="checkbox" ' + (subTask.checked ? 'checked' : 'disabled') + '><span>' + escapeHtml(subTask.text) + '</span><button class="delete-sub-task-btn">&#10005;</button></div><div class="sub-task-body"><div class="repair-count-badge" style="display:none"></div><div class="start-task-row"><button type="button" class="start-task-btn">&#9654;&#65039; Iniciar tarea</button><span class="timer-badge" style="display:none"></span><span class="duration-badge" style="display:none"></span></div><div class="deadline-row"><label>Hora limite</label><input type="datetime-local" class="deadline-input" value="' + (subTask.dueAt || '') + '"></div><div class="image-input-group"><label>Foto del pedido</label><label class="file-btn"><span class="icon"></span>Tomar foto<input type="file" accept="image/*" capture="environment" class="requirement-image-input"></label></div><div class="image-input-group"><label>Foto de verificacion</label><label class="file-btn"><span class="icon"></span>Tomar foto<input type="file" accept="image/*" capture="environment" class="review-image-input"></label></div><div class="image-preview"><div><img class="requirement-preview" alt="Pedido" src=""><span>Pedido</span></div><div><img class="review-preview" alt="Verif" src=""><span>Verificacion</span></div></div><div class="image-status"><span class="status-badge status-pending">Esperando fotos</span><span class="deadline-badge"></span></div><textarea class="comment-input" placeholder="Comentario..."></textarea></div>';
        container.appendChild(subEl);

        lastActiveSubEl = subEl;
        subEl.addEventListener('click', function() { lastActiveSubEl = subEl; lastActiveTaskEl = taskEl; }, true);

        var checkbox = subEl.querySelector('input[type="checkbox"]');
        var reqInput = subEl.querySelector('.requirement-image-input');
        var revInput = subEl.querySelector('.review-image-input');
        var reqPreview = subEl.querySelector('.requirement-preview');
        var revPreview = subEl.querySelector('.review-preview');
        var statusBadge = subEl.querySelector('.status-badge');
        var deadlineInput = subEl.querySelector('.deadline-input');
        var commentInput = subEl.querySelector('.comment-input');
        var startBtn = subEl.querySelector('.start-task-btn');
        var timerBadge = subEl.querySelector('.timer-badge');

        renderRepairBadge(subEl.querySelector('.repair-count-badge'), subTask.text);

        if (subTask.requirementImage && subTask.requirementImage.indexOf('data:') === 0) { reqPreview.src = subTask.requirementImage; reqPreview.classList.add('visible'); }
        if (subTask.reviewImage && subTask.reviewImage.indexOf('data:') === 0) { revPreview.src = subTask.reviewImage; revPreview.classList.add('visible'); }
        if (subTask.dueAt) deadlineInput.value = subTask.dueAt;
        if (subTask.comment) commentInput.value = subTask.comment;

        if (subTask.checked) {
            checkbox.disabled = false;
            startBtn.parentElement.style.display = 'none';
            if (subTask.completedBy) setCompletedByBadge(subEl, subTask.completedBy);
            statusBadge.textContent = 'Verificado';
            statusBadge.className = 'status-badge status-ok';
        } else if (subTask.startedBy && subTask.startedAt) {
            startBtn.style.display = 'none';
            timerBadge.style.display = '';
            startSubTimer(subEl, subId, timerBadge);
        }

        startBtn.addEventListener('click', function() {
            askWorkerName('Iniciar tarea', '¿Quién va a realizar este trabajo?', function(name) {
                if (!name) return;
                subEl.dataset.startedBy = name;
                subEl.dataset.startedAt = String(Date.now());
                startBtn.style.display = 'none';
                timerBadge.style.display = '';
                startSubTimer(subEl, subId, timerBadge);
                saveTasks();
                speak('Tarea iniciada por ' + name);
            });
        });

        checkbox.addEventListener('change', function() {
            if (checkbox.checked) {
                if (!subEl.dataset.startedBy || !readPreview(reqPreview) || !readPreview(revPreview)) {
                    checkbox.checked = false;
                    alert('Inicia la tarea y toma ambas fotos primero.');
                    return;
                }
                verifyImages(reqPreview, revPreview, statusBadge, checkbox, subEl, taskEl, subTask.text);
            } else {
                setCompletedByBadge(subEl, null);
                updateProgress(taskEl);
                saveTasks();
                refreshChartsIfOpen();
            }
        });
        
        subEl.querySelector('.delete-sub-task-btn').addEventListener('click', function() { stopSubTimer(subId); subEl.remove(); updateProgress(taskEl); saveTasks(); });
        deadlineInput.addEventListener('change', function() { updateDeadlines(); saveTasks(); });
        commentInput.addEventListener('input', function() { saveTasks(); });

        reqInput.addEventListener('change', function(e) { handleImage(e, reqPreview, checkImages); });
        revInput.addEventListener('change', function(e) { handleImage(e, revPreview, checkImages); });

        function checkImages() {
            if (!subTask.checked && readPreview(reqPreview) && readPreview(revPreview)) {
                if (!subEl.dataset.startedBy) {
                    statusBadge.textContent = 'Falta iniciar la tarea';
                    return;
                }
                verifyImages(reqPreview, revPreview, statusBadge, checkbox, subEl, taskEl, subTask.text);
            }
        }
        updateProgress(taskEl);
    }

    function handleImage(event, preview, callback) {
        var file = event.target.files[0];
        if (!file) return;
        compressImageFile(file, 1024, 0.72, function(dataUrl) {
            preview.src = dataUrl;
            preview.classList.add('visible');
            saveTasks();
            if (callback) callback();
        });
        event.target.value = '';
    }

    function updateProgress(taskEl) {
        var checkboxes = taskEl.querySelectorAll('.sub-tasks input[type="checkbox"]');
        var bar = taskEl.querySelector('.progress-bar');
        var total = checkboxes.length;
        if (total === 0) { bar.style.width = '0%'; return; }
        var done = 0;
        for (var i = 0; i < checkboxes.length; i++) { if (checkboxes[i].checked) done++; }
        bar.style.width = (done / total * 100) + '%';
    }

    function updateDeadlines() {
        document.querySelectorAll('.sub-task').forEach(function(subEl) {
            var badge = subEl.querySelector('.deadline-badge');
            var input = subEl.querySelector('.deadline-input');
            var comment = subEl.querySelector('.comment-input');
            var checkbox = subEl.querySelector('input[type="checkbox"]');
            var done = checkbox ? checkbox.checked : false;
            
            if (!input) return;
            var dueAt = input.value;
            var sid = subEl.dataset.subtaskId;

            if (!dueAt || done) {
                if (badge) badge.innerHTML = '';
                if (comment) comment.style.display = 'none';
                return;
            }
            
            var due = new Date(dueAt);
            var now = new Date();
            var diff = due - now;
            if (isNaN(due.getTime())) return;

            var totalTime = 24 * 3600000;
            var progress = Math.max(0, Math.min(100, (1 - diff / totalTime) * 100));

            var totalMinutesLeft = Math.floor(diff / 60000);
            var totalHoursLeft = Math.floor(diff / 3600000);

            if (diff <= 0) {
                if (badge) {
                    badge.innerHTML = '<div class="progress-track" style="background:#edf2f7; height:6px; border-radius:3px; margin-bottom:4px; overflow:hidden;"><div class="progress-fill" style="width:100%; background:#e53e3e; height:100%;"></div></div><div class="time-text" style="color:#e53e3e; font-size:0.85rem; font-weight:bold;">Vencido</div>';
                    badge.className = 'deadline-badge alarm-overdue';
                }
                if (comment) comment.style.display = 'block';
                
                if (!lastAlertedMinute2t[sid] || lastAlertedMinute2t[sid] !== -1) {
                    speak('Atención: Actividad vencida');
                    lastAlertedMinute2t[sid] = -1; 
                }
            } else {
                var h = Math.floor(diff / 3600000);
                var m = Math.floor((diff % 3600000) / 60000);
                var text = h > 0 ? h + 'h ' + m + 'm' : m + 'm';
                var color = totalMinutesLeft <= 10 ? '#e53e3e' : (totalHoursLeft < 1 ? '#dd6b20' : '#3182ce');
                
                if (badge) {
                    badge.innerHTML = '<div class="progress-track" style="background:#edf2f7; height:6px; border-radius:3px; margin-bottom:4px; overflow:hidden;"><div class="progress-fill" style="width:' + progress + '%; background:' + color + '; height:100%;"></div></div><div class="time-text" style="color:'+color+'; font-size:0.85rem; font-weight:bold;">Quedan ' + text + '</div>';
                }
                
                if (totalMinutesLeft <= 10) {
                    if (badge) badge.className = 'deadline-badge alarm-overdue';
                    if (comment) comment.style.display = 'block';
                    
                    if (totalMinutesLeft % 2 === 0 && lastAlertedMinute2t[sid] !== totalMinutesLeft) {
                        speak('Quedan ' + totalMinutesLeft + ' minutos en la actividad');
                        lastAlertedMinute2t[sid] = totalMinutesLeft;
                    }
                } else {
                    if (totalHoursLeft < 1) {
                        if (badge) badge.className = 'deadline-badge alarm-warning';
                    } else {
                        if (badge) badge.className = 'deadline-badge';
                    }
                    if (comment) comment.style.display = 'none';

                    if (lastAlertedHour[sid] !== totalHoursLeft) {
                        if (totalHoursLeft === 1) {
                            speak('Queda una hora');
                        } else if (totalHoursLeft > 0) {
                            speak('Quedan ' + totalHoursLeft + ' horas');
                        }
                        lastAlertedHour[sid] = totalHoursLeft;
                    }
                }
            }
        });
    }

    function loadArchives() {
        try { return JSON.parse(localStorage.getItem('archives') || '[]'); }
        catch (e) { return []; }
    }
    
    function saveArchives(list) {
        localStorage.setItem('archives', JSON.stringify(list));
        syncToFirebase();
        refreshChartsIfOpen();
    }

    function archiveTask(taskEl) {
        var taskTitle = taskEl.querySelector('h3').textContent;
        var archives = loadArchives();
        var subtasks = [];
        taskEl.querySelectorAll('.sub-task').forEach(function(sub) {
            subtasks.push({
                id: sub.dataset.subtaskId,
                text: sub.querySelector('.sub-task-row span').textContent,
                checked: sub.querySelector('input[type="checkbox"]').checked,
                dueAt: sub.querySelector('.deadline-input').value || null,
                comment: sub.querySelector('.comment-input') ? sub.querySelector('.comment-input').value : null,
                requirementImage: readPreview(sub.querySelector('.requirement-preview')),
                reviewImage: readPreview(sub.querySelector('.review-preview')),
                completedBy: sub.dataset.completedBy || null,
                startedBy: sub.dataset.startedBy || null,
                startedAt: sub.dataset.startedAt || null,
                durationMs: sub.dataset.durationMs ? parseInt(sub.dataset.durationMs, 10) : null
            });
        });
        archives.push({
            id: generateId('a'),
            taskId: taskEl.dataset.taskId,
            task: taskTitle,
            subtasks: subtasks,
            type: 'completed',
            timestamp: new Date().toISOString()
        });
        saveArchives(archives);
        taskEl.remove();
        saveTasks();
        renderArchivePanel();
        refreshChartsIfOpen();
        speak('Tarea archivada');
    }

    function restoreArchiveEntry(entry) {
        var remaining = loadArchives().filter(function(a) { return a.id !== entry.id; });
        saveArchives(remaining);
        addTask(entry.task, entry.subtasks, entry.taskId);
        saveTasks();
        refreshChartsIfOpen();
        renderArchivePanel();
        speak('Departamento ' + entry.task + ' restaurado.');
        return document.getElementById(entry.taskId);
    }

    function toggleArchive(show) {
        if (archivePanel) {
            archivePanel.style.display = show ? 'block' : 'none';
            if (show) renderArchivePanel();
        }
    }

    var anomalyModal = document.getElementById('anomaly-modal');
    var anomalyModalBody = document.getElementById('anomaly-modal-body');
    var anomalyModalClose = document.getElementById('anomaly-modal-close');
    if (anomalyModalClose) anomalyModalClose.addEventListener('click', function() {
        if (anomalyModal) anomalyModal.hidden = true;
    });

    function announcePendingTasks() {
        var groups = [];
        document.querySelectorAll('.task').forEach(function(taskEl) {
            var taskName = taskEl.querySelector('h3').textContent;
            var pendingNames = [];
            taskEl.querySelectorAll('.sub-task').forEach(function(subEl) {
                var checkbox = subEl.querySelector('input[type="checkbox"]');
                if (checkbox && !checkbox.checked) {
                    pendingNames.push(subEl.querySelector('.sub-task-row span').textContent);
                }
            });
            if (pendingNames.length) groups.push({ taskName: taskName, subs: pendingNames, archived: false });
        });

        loadArchives().forEach(function(a) {
            var pendingNames = (a.subtasks || []).filter(function(st) { return !st.checked; }).map(function(st) { return st.text; });
            if (pendingNames.length) groups.push({ taskName: a.task, subs: pendingNames, archived: true });
        });

        if (!groups.length) {
            speak('No tienes actividades pendientes.');
            if (anomalyModal && anomalyModalBody) {
                anomalyModalBody.innerHTML = '<div style="text-align:center;color:#a0aec0;padding:1rem">&#127881; No tienes actividades pendientes.</div>';
                anomalyModal.hidden = false;
            }
            return;
        }

        var spoken = 'Tienes pendiente: ';
        spoken += groups.map(function(g) {
            return 'en el departamento ' + g.taskName + (g.archived ? ', que estaba archivado, ' : ', ') + g.subs.join(', ');
        }).join('. ');
        spoken += '. ¿Cuál quieres retomar?';
        speak(spoken);

        if (anomalyModal && anomalyModalBody) {
            var html = '<div style="font-weight:600;color:#2d3748;margin-bottom:0.75rem">Actividades pendientes</div>';
            groups.forEach(function(g) {
                html += '<div style="margin-bottom:0.75rem"><div style="font-weight:600;color:#667eea;font-size:0.85rem;text-transform:uppercase;letter-spacing:0.5px">' + escapeHtml(g.taskName) + (g.archived ? ' <span style="color:#a0aec0;text-transform:none;font-weight:500;font-size:0.75rem">(archivado)</span>' : '') + '</div>';
                g.subs.forEach(function(s) {
                    html += '<div style="padding:0.35rem 0 0.35rem 0.75rem">&#8226; ' + escapeHtml(s) + '</div>';
                });
                html += '</div>';
            });
            html += '<div style="font-size:0.8rem;color:#718096;margin-top:0.5rem">Di: "retomar tarea [nombre]" para continuar una.</div>';
            anomalyModalBody.innerHTML = html;
            anomalyModal.hidden = false;
        }
    }

    function renderArchivePanel() {
        if (!archiveContent) return;
        var archives = loadArchives().slice().reverse();
        if (archives.length === 0) {
            archiveContent.innerHTML = '<div style="text-align:center;color:#a0aec0;padding:2rem">No hay registros aun.</div>';
            return;
        }
        var html = '';
        archives.forEach(function(a) {
            var hasPending = (a.subtasks || []).some(function(st) { return !st.checked; });
            html += '<div class="archive-entry"><div style="flex:1"><div style="font-weight:600">' + escapeHtml(a.task) + '</div><div style="font-size:0.8rem;color:#718096">' + new Date(a.timestamp).toLocaleString('es-ES') + '</div></div>';
            if (hasPending) {
                html += '<button class="btn-small btn-success restore-archive-btn" data-archive-id="' + a.id + '">&#9851;&#65039; Restaurar</button>';
            }
            html += '</div>';
        });
        archiveContent.innerHTML = html;
        archiveContent.querySelectorAll('.restore-archive-btn').forEach(function(btn) {
            btn.addEventListener('click', function() {
                var id = btn.getAttribute('data-archive-id');
                var entry = loadArchives().filter(function(a) { return a.id === id; })[0];
                if (entry) { restoreArchiveEntry(entry); toggleArchive(false); }
            });
        });
    }

    function updateLiveTasks() {
        var panel = document.getElementById('charts-panel');
        if (!panel || !panel.classList.contains('open')) return;

        var chartsContent = document.getElementById('tab-charts-content');
        if (!chartsContent) return;

        var container = document.getElementById('live-tasks-board');
        if (!container) {
            container = document.createElement('div');
            container.id = 'live-tasks-board';
            container.style.width = '100%';
            container.style.marginBottom = '20px';
            chartsContent.insertBefore(container, chartsContent.firstChild);
        }

        var liveHtml = '<div style="background:#fff;border-radius:12px;padding:1.5rem;box-shadow:0 4px 15px rgba(0,0,0,0.08); border-left: 5px solid #e53e3e;">' +
                       '<h3 style="color:#e53e3e; margin-top:0; margin-bottom:15px; font-size:1.1rem;">🔴 Actividades en Curso (Tiempo Real)</h3>';

        var tasks = document.querySelectorAll('.task');
        var hasLive = false;

        tasks.forEach(function(task) {
            var taskName = task.querySelector('h3').textContent;
            task.querySelectorAll('.sub-task').forEach(function(sub) {
                var startedBy = sub.dataset.startedBy;
                var startedAt = parseInt(sub.dataset.startedAt, 10);
                var durationMs = sub.dataset.durationMs; 
                var subName = sub.querySelector('.sub-task-row span').textContent;

                if (startedBy && startedAt && !durationMs) {
                    hasLive = true;
                    var elapsed = Date.now() - startedAt;
                    var h = Math.floor(elapsed / 3600000);
                    var m = Math.floor((elapsed % 3600000) / 60000);
                    var s = Math.floor((elapsed % 60000) / 1000);
                    var timeStr = (h < 10 ? '0'+h : h) + ':' + (m < 10 ? '0'+m : m) + ':' + (s < 10 ? '0'+s : s);

                    liveHtml += '<div style="display:flex; justify-content:space-between; align-items:center; padding:10px 0; border-bottom:1px solid #edf2f7;">' +
                                '<div><strong style="color:#2d3748; font-size:1rem;">' + escapeHtml(startedBy) + '</strong> ' +
                                '<span style="color:#718096; font-size:0.85rem;">está haciendo:</span> ' +
                                '<strong style="color:#4a5568; font-size:0.9rem;">' + escapeHtml(taskName) + ' &rarr; ' + escapeHtml(subName) + '</strong></div>' +
                                '<div style="font-weight:700; color:#e53e3e; font-family:monospace; font-size:1.2rem; background:#fff5f5; padding:5px 10px; border-radius:6px;">⏳ ' + timeStr + '</div>' +
                                '</div>';
                }
            });
        });

        if (!hasLive) {
            liveHtml += '<div style="color:#a0aec0; font-size:0.9rem; font-style:italic;">No hay tareas corriendo en este momento.</div>';
        }

        liveHtml += '</div>';
        container.innerHTML = liveHtml;
    }

    setInterval(updateLiveTasks, 1000);

    var chartInstances = {};

    function truncateLabel(text, maxLen) {
        text = String(text);
        return text.length > maxLen ? text.slice(0, maxLen - 1) + '…' : text;
    }

    function renderBarChart(canvasId, labels, data, label, color) {
        var canvas = document.getElementById(canvasId);
        if (!canvas) return;
        if (chartInstances[canvasId]) { chartInstances[canvasId].destroy(); }
        if (!labels.length) { labels = ['Sin datos']; data = [0]; }
        var fullLabels = labels.map(String);
        var shortLabels = fullLabels.map(function(l) { return truncateLabel(l, 12); });
        chartInstances[canvasId] = new Chart(canvas.getContext('2d'), {
            type: 'bar',
            data: { labels: shortLabels, datasets: [{ label: label, data: data, backgroundColor: color, borderRadius: 6, maxBarThickness: 48 }] },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        callbacks: {
                            title: function(items) { return items.length ? fullLabels[items[0].dataIndex] : ''; }
                        }
                    }
                },
                scales: {
                    y: { beginAtZero: true },
                    x: {
                        ticks: {
                            autoSkip: true,
                            maxRotation: 0,
                            minRotation: 0,
                            font: { size: 11 }
                        }
                    }
                }
            }
        });
    }

    function buildCharts() {
        if (typeof Chart === 'undefined') {
            if (!chartJsLoading) {
                console.warn("Librería de Gráficas no detectada. Instalando automáticamente...");
                chartJsLoading = true;
                var script = document.createElement('script');
                script.src = 'https://cdn.jsdelivr.net/npm/chart.js';
                script.onload = function() { buildCharts(); };
                document.head.appendChild(script);
            }
            return;
        }
        
        var scrapByDay = {};
        var scrapByArea = {};
        loadScrapRecords().forEach(function(r) {
            var dateStr = new Date(r.timestamp).toLocaleDateString('es-ES');
            scrapByDay[dateStr] = (scrapByDay[dateStr] || 0) + (parseFloat(r.kg) || 0);
            scrapByArea[r.taskName] = (scrapByArea[r.taskName] || 0) + (parseFloat(r.kg) || 0);
        });
        renderBarChart('scrap-day-chart', Object.keys(scrapByDay), Object.values(scrapByDay), 'kg por Día', '#38a169');
        renderBarChart('scrap-area-chart', Object.keys(scrapByArea), Object.values(scrapByArea), 'kg por Área', '#f59e0b');

        var anomByText = {};
        loadAnomalies().forEach(function(a) { anomByText[a.subtaskText] = (anomByText[a.subtaskText] || 0) + 1; });
        renderBarChart('anomalies-chart', Object.keys(anomByText), Object.values(anomByText), 'anormalidades', '#e53e3e');

        var byPerson = {};
        loadArchives().forEach(function(a) {
            (a.subtasks || []).forEach(function(st) {
                if (st.completedBy) byPerson[st.completedBy] = (byPerson[st.completedBy] || 0) + 1;
            });
        });
        renderBarChart('people-chart', Object.keys(byPerson), Object.values(byPerson), 'tareas cerradas', '#48bb78');

        var timeSum = {};
        var timeCount = {};
        
        loadArchives().forEach(function(a) {
            (a.subtasks || []).forEach(function(st) {
                if (st.completedBy && st.durationMs) {
                    timeSum[st.completedBy] = (timeSum[st.completedBy] || 0) + st.durationMs;
                    timeCount[st.completedBy] = (timeCount[st.completedBy] || 0) + 1;
                }
            });
        });

        document.querySelectorAll('.sub-task').forEach(function(subEl) {
            var checkbox = subEl.querySelector('input[type="checkbox"]');
            if (checkbox && checkbox.checked) {
                var completedBy = subEl.dataset.completedBy;
                var durationMs = subEl.dataset.durationMs ? parseInt(subEl.dataset.durationMs, 10) : null;
                if (completedBy && durationMs) {
                    timeSum[completedBy] = (timeSum[completedBy] || 0) + durationMs;
                    timeCount[completedBy] = (timeCount[completedBy] || 0) + 1;
                }
            }
        });

        var timeLabels = Object.keys(timeSum);
        var timeValues = timeLabels.map(function(p) { 
            return Math.round((timeSum[p] / timeCount[p]) / 60000 * 10) / 10; 
        });
        renderBarChart('time-chart', timeLabels, timeValues, 'Minutos promedio', '#667eea');
    }

    function toggleCharts(show) {
        var panel = document.getElementById('charts-panel');
        if (!panel) return;
        if (show) {
            panel.classList.add('open');
            panel.setAttribute('aria-hidden', 'false');
            updateLiveTasks();
            setTimeout(buildCharts, 50);
        } else {
            panel.classList.remove('open');
            panel.setAttribute('aria-hidden', 'true');
        }
    }

    function refreshChartsIfOpen() {
        var panel = document.getElementById('charts-panel');
        if (panel && panel.classList.contains('open')) {
            buildCharts();
        }
    }

    var tabChartsBtn = document.getElementById('tab-charts-btn');
    var tabScrapBtn = document.getElementById('tab-scrap-btn');
    var tabChartsContent = document.getElementById('tab-charts-content');
    var tabScrapContent = document.getElementById('tab-scrap-content');

    if (tabChartsBtn && tabScrapBtn) {
        tabChartsBtn.addEventListener('click', function() {
            tabChartsBtn.classList.add('active'); tabScrapBtn.classList.remove('active');
            tabChartsContent.classList.add('active'); tabScrapContent.classList.remove('active');
            buildCharts();
            updateLiveTasks();
        });
        tabScrapBtn.addEventListener('click', function() {
            tabScrapBtn.classList.add('active'); tabChartsBtn.classList.remove('active');
            tabScrapContent.classList.add('active'); tabChartsContent.classList.remove('active');
            renderScrapHistory();
        });
    }

    function renderScrapHistory() {
        var container = document.getElementById('scrap-history-list');
        if (!container) return;
        var records = loadScrapRecords();
        if (records.length === 0) { container.innerHTML = '<div style="color:#a0aec0; text-align:center;">No hay registros de scrap.</div>'; return; }
        var totals = {};
        records.forEach(function(r) {
            var name = r.taskName.toUpperCase();
            totals[name] = (totals[name] || 0) + parseFloat(r.kg);
        });
        var html = '';
        Object.keys(totals).forEach(function(area) {
            html += '<div class="scrap-item"><div><strong>' + escapeHtml(area) + '</strong><div style="font-size:0.8rem; color:#718096;">Total acumulado</div></div><span style="font-weight:700; color:#b45309;">&#9851;&#65039; ' + totals[area].toFixed(2) + ' kg</span></div>';
        });
        container.innerHTML = html;
    }

    function stripAccents(s) {
        return s.normalize ? s.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : s;
    }

    function initVoiceCommands() {
        var micBtn = document.getElementById('voice-mic-btn');
        var drawerToggleBtn = document.getElementById('voice-toggle-drawer');
        var statusEl = document.getElementById('voice-status');
        var SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition;

        if (!SpeechRecognitionCtor) return;

        var recognition = new SpeechRecognitionCtor();
        recognition.lang = 'es-ES';
        recognition.continuous = true;
        recognition.interimResults = false;
        var listening = false;
        var shouldRestart = false;
        var pausedForSpeech = false;

        voiceControl.pause = function() {
            if (!shouldRestart) return;
            pausedForSpeech = true;
            try { recognition.abort(); } catch (e) {}
        };
        voiceControl.resume = function() {
            if (!shouldRestart) return;
            setTimeout(function() {
                pausedForSpeech = false;
                try { recognition.start(); setListeningUI(true); } catch (e) {}
            }, 400);
        };

        function setListeningUI(on) {
            listening = on;
            if (micBtn) micBtn.classList.toggle('listening', on);
            if (statusEl) statusEl.textContent = on ? 'Escuchando comandos...' : 'Micrófono apagado';
        }

        function handleCommand(raw) {
            var text = stripAccents(raw.trim().toLowerCase()).replace(/[.,?!¡¿]/g, '');
            if (statusEl) statusEl.textContent = 'Escuchado: "' + raw.trim() + '"';
            var m;

            // COMANDO DE BORRADO TOTAL DIRECTO (SIN PREGUNTAR)
            if (/^(limpiar turno|reiniciar turno|nuevo dia|borrar todo|borrar archivos)$/.test(text)) {
                executeResetShift();
                return;
            }

            // ABRIR MENÚ PRINCIPAL
            if (/^(abrir menu|ver menu|menu|configuracion)$/.test(text)) {
                showMenu();
                speak('Abriendo menú');
                return;
            }

            var completionModal = document.getElementById('completion-modal');
            if (completionModal && !completionModal.hidden) {
                if (/^(cancelar|salir)$/.test(text)) {
                    var cancelBtn = document.getElementById('completion-modal-cancel');
                    if (cancelBtn) cancelBtn.click();
                    speak('Operación cancelada');
                    return;
                }
                var cleanName = extractSpokenName(text);
                if (cleanName && cleanName !== 'cancelar') {
                    var input = document.getElementById('completion-name-input');
                    if (input) {
                        var formattedName = cleanName.charAt(0).toUpperCase() + cleanName.slice(1);
                        input.value = formattedName;
                        var confirmBtn = document.getElementById('completion-modal-confirm');
                        if (confirmBtn) confirmBtn.click();
                    }
                }
                return;
            }

            if ((m = text.match(/^(como va|dame avance de|dame el avance de|estado de|dame estado de|cual es el estado de) (.+)/))) {
                var query = m[2].trim().toLowerCase();
                var found = false;

                var allTasks = document.querySelectorAll('.task');
                for(var i=0; i<allTasks.length; i++) {
                    var task = allTasks[i];
                    var title = task.querySelector('h3').textContent.toLowerCase();
                    
                    if (stripAccents(title).indexOf(query) !== -1 || query.indexOf(stripAccents(title)) !== -1) {
                        found = true;
                        var checkboxes = task.querySelectorAll('.sub-tasks input[type="checkbox"]');
                        var total = checkboxes.length;
                        var done = 0;
                        var workers = new Set();
                        var activeSubs = task.querySelectorAll('.sub-task');
                        
                        activeSubs.forEach(function(sub) {
                            var isDone = sub.querySelector('input[type="checkbox"]').checked;
                            if (isDone) done++;
                            var worker = sub.dataset.startedBy || sub.dataset.completedBy;
                            if (worker) workers.add(worker);
                        });
                        
                        var pct = total > 0 ? Math.round((done / total) * 100) : 0;
                        var resp = 'El departamento ' + task.querySelector('h3').textContent + ' está al ' + pct + ' por ciento.';
                        
                        if (workers.size > 0) {
                            resp += ' Trabajando: ' + Array.from(workers).join(', ') + '.';
                        }
                        speak(resp);
                        break;
                    }
                }

                if (!found) {
                    var allSubs = document.querySelectorAll('.sub-task');
                    for(var i=0; i<allSubs.length; i++) {
                        var sub = allSubs[i];
                        var title = sub.querySelector('.sub-task-row span').textContent.toLowerCase();
                        
                        if (stripAccents(title).indexOf(query) !== -1 || query.indexOf(stripAccents(title)) !== -1) {
                            found = true;
                            var isDone = sub.querySelector('input[type="checkbox"]').checked;
                            var worker = sub.dataset.startedBy;
                            var completedBy = sub.dataset.completedBy;
                            var dueAt = sub.querySelector('.deadline-input').value;
                            var name = sub.querySelector('.sub-task-row span').textContent;

                            var resp = 'La actividad ' + name;
                            
                            if (isDone) {
                                resp += ' ya fue completada por ' + (completedBy || 'alguien') + '.';
                            } else if (worker) {
                                resp += ' está en progreso por ' + worker + '.';
                                if (dueAt) {
                                    var diff = new Date(dueAt) - new Date();
                                    if (diff > 0) {
                                        var mins = Math.floor(diff / 60000);
                                        if (mins > 60) {
                                            var hrs = Math.floor(mins / 60);
                                            var rem = mins % 60;
                                            resp += ' Y le quedan ' + hrs + ' horas y ' + rem + ' minutos.';
                                        } else {
                                            resp += ' Y le quedan ' + mins + ' minutos.';
                                        }
                                    } else {
                                        resp += ' Atención, el tiempo límite ya se venció.';
                                    }
                                }
                            } else {
                                resp += ' aún no ha sido iniciada.';
                            }
                            speak(resp);
                            break;
                        }
                    }
                }

                if (!found) {
                    speak('No encontré ninguna tarea o actividad con ese nombre.');
                }
                return;
            }

            if (/(scrap)/.test(text) && /(ver|abrir|mostrar|ir a)/.test(text)) {
                toggleCharts(true); hideMenu();
                if (tabScrapBtn) tabScrapBtn.click();
                speak('Abriendo panel de scrap'); return;
            }

            if (/(grafica|graficas|reporte|reportes)/.test(text) && /(ver|abrir|mostrar|ir a)/.test(text)) {
                toggleCharts(true); hideMenu();
                if (tabChartsBtn) tabChartsBtn.click();
                speak('Abriendo gráficas'); return;
            }

            var verbosScrap = /(agrega|agregar|registra|registrar|anade|anadir|guarda|guardar|pon|poner)/;
            if (text.indexOf('scrap') !== -1 && verbosScrap.test(text)) {
                var amountMatch = text.match(/(\d+(?:\.\d+)?)\s*(kilos?|kg|gramos?|g)\b/);
                if (amountMatch) {
                    var amount = parseFloat(amountMatch[1]);
                    var unit = amountMatch[2];
                    if (unit.startsWith('g')) { amount = amount / 1000; }
                    var cleanText = text.replace(verbosScrap, '').replace('scrap', '').replace(amountMatch[0], '').trim();
                    var oldText;
                    do { oldText = cleanText; cleanText = cleanText.replace(/^(en|de|a|para|el|la|los|las)\s+/g, '').trim(); } while (oldText !== cleanText);
                    if (cleanText) {
                        cleanText = cleanText.charAt(0).toUpperCase() + cleanText.slice(1);
                        var records = loadScrapRecords();
                        records.push({ id: generateId('scrap'), taskName: cleanText, kg: amount, timestamp: new Date().toISOString() });
                        saveScrapRecords(records); renderScrapHistory(); speak('Agregado'); return;
                    }
                }
            }

            if ((m = text.match(/^(agrega|agregar|nueva|nuevo|anade|anadir)\s+(tarea|departamento)\s+(.+)/))) {
                var taskText = m[3].trim();
                if (taskText) { addTask(taskText); saveTasks(); speak('Departamento listo'); }
                return;
            }
            
            if ((m = text.match(/^(agrega|agregar|nueva|anade|anadir|crea|crear)\s*(sub\s*tarea|subtarea|su tarea|actividad)\s+(.+)/))) {
                var subText = m[3].trim();
                if (!lastActiveTaskEl) {
                    var allTasks = document.querySelectorAll('.task');
                    if (allTasks.length === 1) lastActiveTaskEl = allTasks[0];
                }
                if (subText && lastActiveTaskEl && document.body.contains(lastActiveTaskEl)) {
                    addSubTask(lastActiveTaskEl, { text: subText, checked: false }); 
                    saveTasks(); speak('Actividad agregada');
                } else if (subText) {
                    speak('Primero selecciona un departamento al que quieres agregarla');
                }
                return;
            }

            if (/^(borra|borrar|elimina|eliminar|quita|quitar)\s*(tarea|departamento)$/.test(text)) {
                if (lastActiveTaskEl && document.body.contains(lastActiveTaskEl)) {
                    lastActiveTaskEl.remove(); saveTasks(); refreshChartsIfOpen(); speak('Departamento eliminado');
                } else { speak('Primero selecciona lo que deseas borrar'); }
                return;
            }

            if (/^(borra|borrar|elimina|eliminar|quita|quitar)\s*(sub\s*tarea|subtarea|actividad)$/.test(text)) {
                if (lastActiveSubEl && document.body.contains(lastActiveSubEl)) {
                    var subId = lastActiveSubEl.dataset.subtaskId; stopSubTimer(subId);
                    var parentTask = lastActiveSubEl.closest('.task');
                    lastActiveSubEl.remove();
                    if (parentTask) updateProgress(parentTask); saveTasks(); refreshChartsIfOpen(); speak('Sub tarea eliminada');
                } else { speak('Primero selecciona lo que deseas borrar'); }
                return;
            }

            var dlText = text.replace(/media hora/g, '30 minutos').replace(/un cuarto de hora/g, '15 minutos').replace(/una hora/g, '1 hora');
            var dlMatch = dlText.match(/hora limite en (.*?)\s*(minuto|minutos|hora|horas)/);
            
            if (dlMatch) {
                if (!lastActiveSubEl) {
                    var allSubs = document.querySelectorAll('.sub-task');
                    if (allSubs.length === 1) lastActiveSubEl = allSubs[0];
                }
                if (lastActiveSubEl && document.body.contains(lastActiveSubEl)) {
                    var numStr = dlMatch[1].trim();
                    var unit = dlMatch[2];
                    var num = parseInt(numStr, 10);
                    if (isNaN(num)) {
                        var wordsToNum = {'un':1,'una':1,'uno':1,'dos':2,'tres':3,'cuatro':4,'cinco':5,'seis':6,'siete':7,'ocho':8,'nueve':9,'diez':10,'quince':15,'veinte':20,'treinta':30,'cuarenta':40,'cincuenta':50,'sesenta':60};
                        num = wordsToNum[numStr] || 1;
                    }
                    var ms = unit.startsWith('hora') ? num * 3600000 : num * 60000;
                    var deadlineDate = new Date(Date.now() + ms);
                    var tzOffset = deadlineDate.getTimezoneOffset() * 60000; 
                    var localISOTime = (new Date(deadlineDate - tzOffset)).toISOString().slice(0, 16);
                    var deadlineInput = lastActiveSubEl.querySelector('.deadline-input');
                    if (deadlineInput) {
                        deadlineInput.value = localISOTime;
                        deadlineInput.dispatchEvent(new Event('change', { bubbles: true }));
                        saveTasks(); updateDeadlines(); speak('Hora límite agregada');
                    }
                } else { speak('Primero selecciona la actividad'); }
                return;
            }

            if (/^(pon|poner|agrega|agregar|configura|configurar|establece|establecer)?\s*hora limite$/.test(text)) {
                if (lastActiveSubEl && document.body.contains(lastActiveSubEl)) {
                    var manualInput = lastActiveSubEl.querySelector('.deadline-input');
                    if (manualInput) { manualInput.focus(); if (typeof manualInput.showPicker === 'function') { manualInput.showPicker(); } speak('Configura la hora límite'); }
                } else { speak('Primero selecciona una sub tarea'); }
                return;
            }

            if (/^((toma|tomar)\s+)?foto\s+de\s*verificaci[oó]n$|^verificar$|^tomar\s+verificaci[oó]n$/.test(text)) {
                if (lastActiveSubEl && document.body.contains(lastActiveSubEl)) {
                    var revInput = lastActiveSubEl.querySelector('.review-image-input');
                    if (revInput) revInput.click();
                } else { speak('Primero selecciona una sub tarea'); }
                return;
            }

            if (/^((toma|tomar)\s+)?foto(\s+del?\s+pedido)?$/.test(text)) {
                if (lastActiveSubEl && document.body.contains(lastActiveSubEl)) {
                    var reqInput = lastActiveSubEl.querySelector('.requirement-image-input');
                    if (reqInput) reqInput.click();
                } else { speak('Primero selecciona una sub tarea'); }
                return;
            }

            if (/^(que actividades tengo pendientes|actividades pendientes|que tengo pendiente|dime (las |los )?pendientes|cuales son mis pendientes|que falta( por hacer)?)$/.test(text)) {
                announcePendingTasks();
                return;
            }

            if ((m = text.match(/^(retoma|retomar|continua|continuar)\s*(tarea|actividad|subtarea)?\s+(.+)/))) {
                var resumeQuery = m[3].trim().toLowerCase();
                var resumeMatch = null;
                var resumeCompleted = false;
                var resumeWasArchived = false;
                var allResumeSubs = document.querySelectorAll('.sub-task');
                for (var ri = 0; ri < allResumeSubs.length; ri++) {
                    var candidate = allResumeSubs[ri];
                    var candidateTitle = candidate.querySelector('.sub-task-row span').textContent.toLowerCase();
                    if (stripAccents(candidateTitle).indexOf(resumeQuery) !== -1 || resumeQuery.indexOf(stripAccents(candidateTitle)) !== -1) {
                        var candidateChecked = candidate.querySelector('input[type="checkbox"]').checked;
                        if (!candidateChecked) { resumeMatch = candidate; break; }
                        resumeCompleted = true;
                    }
                }

                // Si no está activa en pantalla, busca entre los departamentos ya archivados.
                if (!resumeMatch) {
                    var archivesList = loadArchives();
                    var archiveEntryFound = null;
                    for (var ai = 0; ai < archivesList.length && !archiveEntryFound; ai++) {
                        var entry = archivesList[ai];
                        var subs = entry.subtasks || [];
                        for (var si = 0; si < subs.length; si++) {
                            var stTitle = (subs[si].text || '').toLowerCase();
                            if (stripAccents(stTitle).indexOf(resumeQuery) !== -1 || resumeQuery.indexOf(stripAccents(stTitle)) !== -1) {
                                if (!subs[si].checked) { archiveEntryFound = entry; break; }
                                resumeCompleted = true;
                            }
                        }
                    }
                    if (archiveEntryFound) {
                        var restoredTaskEl = restoreArchiveEntry(archiveEntryFound);
                        if (restoredTaskEl) {
                            resumeWasArchived = true;
                            lastActiveTaskEl = restoredTaskEl;
                            var restoredSubs = restoredTaskEl.querySelectorAll('.sub-task');
                            for (var rsi = 0; rsi < restoredSubs.length; rsi++) {
                                var rTitle = restoredSubs[rsi].querySelector('.sub-task-row span').textContent.toLowerCase();
                                if (stripAccents(rTitle).indexOf(resumeQuery) !== -1 || resumeQuery.indexOf(stripAccents(rTitle)) !== -1) {
                                    resumeMatch = restoredSubs[rsi];
                                    break;
                                }
                            }
                        }
                    }
                }

                if (resumeMatch) {
                    lastActiveSubEl = resumeMatch;
                    var resumeParentTask = resumeMatch.closest('.task');
                    if (resumeParentTask) lastActiveTaskEl = resumeParentTask;
                    if (resumeMatch.scrollIntoView) resumeMatch.scrollIntoView({ behavior: 'smooth', block: 'center' });

                    var resumeName = resumeMatch.querySelector('.sub-task-row span').textContent;
                    var resumeStartedBy = resumeMatch.dataset.startedBy;
                    var resumeHasReq = !!readPreview(resumeMatch.querySelector('.requirement-preview'));
                    var resumeHasRev = !!readPreview(resumeMatch.querySelector('.review-preview'));
                    var prefix = resumeWasArchived ? 'Estaba archivada, la restauré. ' : '';

                    if (!resumeStartedBy) {
                        speak(prefix + 'Retomando ' + resumeName + '. Aún no se ha iniciado, di iniciar tarea para comenzar.');
                    } else if (!resumeHasReq || !resumeHasRev) {
                        speak(prefix + 'Retomando ' + resumeName + ', iniciada por ' + resumeStartedBy + '. Faltan fotos por tomar.');
                    } else {
                        speak(prefix + 'Retomando ' + resumeName + ', iniciada por ' + resumeStartedBy + '.');
                    }
                } else if (resumeCompleted) {
                    speak('Esa actividad ya fue completada.');
                } else {
                    speak('No encontré ninguna actividad pendiente ni archivada con ese nombre.');
                }
                return;
            }

            if (/^(inicia|iniciar) tarea/.test(text)) {
                if (lastActiveSubEl && document.body.contains(lastActiveSubEl)) {
                    var startBtn = lastActiveSubEl.querySelector('.start-task-btn');
                    if (startBtn && startBtn.offsetParent !== null) { startBtn.click(); } 
                    else { speak('Esta tarea ya fue iniciada'); }
                } else { speak('Primero selecciona una sub tarea'); }
                return;
            }

            if (/^(archiva|archivar|archivar tarea|archivar departamento)$/.test(text)) {
                if (lastActiveTaskEl && document.body.contains(lastActiveTaskEl)) { archiveTask(lastActiveTaskEl); } 
                else { speak('Primero selecciona la tarea que deseas archivar'); }
                return;
            }

            if (/^exportar\s*pdf$/.test(text)) { exportArchivesToPDF(); return; }

            if (/^(ver archivos|abrir archivos|ver registros|abrir registros)$/.test(text)) { toggleArchive(true); hideMenu(); speak('Abriendo registros'); return; }
            if (/^(cerrar archivos|cerrar registros)$/.test(text)) { toggleArchive(false); speak('Registros cerrados'); return; }
            if (/^(cerrar ventana|cerrar todo|cerrar menu|regresa|regresar|vuelve|volver|salir)$/.test(text)) { toggleArchive(false); toggleCharts(false); hideMenu(); speak('Cerrando pantalla'); return; }
        }

        recognition.onresult = function(event) {
            for (var i = event.resultIndex; i < event.results.length; i++) {
                if (event.results[i].isFinal) handleCommand(event.results[i][0].transcript);
            }
        };

        recognition.onend = function() {
            if (pausedForSpeech) return;
            if (shouldRestart) { setTimeout(function() { try { recognition.start(); } catch (e) {} }, 300); } 
            else { setListeningUI(false); }
        };

        function startListening() { shouldRestart = true; try { recognition.start(); setListeningUI(true); } catch (e) { setListeningUI(true); } }
        function stopListening() { shouldRestart = false; listening = false; setListeningUI(false); try { recognition.abort(); } catch (e) {} }

        if (micBtn) micBtn.addEventListener('click', function() { if (listening) stopListening(); else startListening(); });
        if (drawerToggleBtn) drawerToggleBtn.addEventListener('click', function() { if (listening) stopListening(); else startListening(); hideMenu(); });

        document.addEventListener('visibilitychange', function() {
            if (document.hidden) { try { recognition.abort(); } catch(e) {} }
            else if (shouldRestart) { setTimeout(function() { try { recognition.start(); setListeningUI(true); } catch(e) {} }, 500); }
        });
    }

    function exportArchivesToPDF() {
        var archives = loadArchives();
        var records = loadScrapRecords();

        if (archives.length === 0 && records.length === 0) {
            speak('No hay registros ni scrap para exportar');
            alert('No hay registros ni scrap para exportar.');
            return;
        }

        var nombreTrabajador = localStorage.getItem('workerName');
        if (!nombreTrabajador || !nombreTrabajador.trim()) {
            alert('Por favor, abre el menú de configuración e introduce tu nombre antes de exportar.');
            showMenu();
            return;
        }
        nombreTrabajador = nombreTrabajador.trim();

        var chartsPanel = document.getElementById('charts-panel');
        var wasChartsOpen = chartsPanel && chartsPanel.classList.contains('open');
        if (chartsPanel) {
            chartsPanel.classList.add('open');
            chartsPanel.setAttribute('aria-hidden', 'false');
        }
        buildCharts();

        setTimeout(function() {
            var html = '<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Registros y Gráficas</title>';
            html += '<style>body{font-family:Arial,sans-serif;padding:2rem;background:#f8f9ff}h1{color:#667eea}.meta-info{margin-bottom: 2rem; background: #fff; padding: 1rem; border-radius: 12px; box-shadow: 0 4px 15px rgba(0,0,0,0.05); font-size: 1.1rem; color: #4a5568;}table{width:100%;border-collapse:collapse;margin-top:1rem;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 4px 15px rgba(0,0,0,0.08)}th,td{border-bottom:1px solid #e2e8f0;padding:0.75rem 1rem;text-align:left;vertical-align:top}th{background:linear-gradient(135deg,#667eea,#764ba2);color:#fff;font-weight:600}.chart-card{background:#fff;border-radius:12px;padding:1rem;margin-bottom:1.5rem;box-shadow:0 4px 15px rgba(0,0,0,0.06)}.foto-pair{margin-bottom:10px}.foto-item{margin-bottom:8px}.foto-item img{width:90px;height:90px;object-fit:cover;border-radius:8px;display:block;margin-bottom:2px;border:1px solid #e2e8f0}.foto-item span{font-size:0.7rem;color:#4a5568}</style>';
            html += '</head><body>';
            html += '<h1>Registros de Tareas y Scrap</h1>';
            
            html += '<div class="meta-info">';
            html += '<strong>Trabajador encargado:</strong> ' + escapeHtml(nombreTrabajador) + '<br>';
            html += '<strong>Fecha de exportación:</strong> ' + new Date().toLocaleString('es-ES');
            html += '</div>';
            
            if (archives.length > 0) {
                html += '<table><thead><tr><th>Fecha</th><th>Tarea</th><th>Subtareas</th><th>Realizado por</th><th>Tiempo</th><th>Estado</th><th>Fotos (antes/después)</th></tr></thead><tbody>';
                archives.slice().reverse().forEach(function(a) {
                    var date = new Date(a.timestamp).toLocaleString('es-ES');
                    var subCount = a.subtasks ? a.subtasks.length : 0;
                    
                    var completedNames = Array.from(new Set((a.subtasks || []).filter(function(st) { return st.completedBy; }).map(function(st) { return st.completedBy; })));
                    var responsables = completedNames.length ? escapeHtml(completedNames.join(', ')) : '&mdash;';
                    
                    var durations = (a.subtasks || []).filter(function(st) { return st.durationMs; }).map(function(st) { return formatDuration(st.durationMs); });
                    var tiempo = durations.length ? escapeHtml(durations.join(', ')) : '&mdash;';
                    
                    var type = a.type === 'completed' ? 'Completado' : 'Incompleto';

                    var fotosHtml = (a.subtasks || []).filter(function(st) {
                        return (st.requirementImage && st.requirementImage.indexOf('data:') === 0) || (st.reviewImage && st.reviewImage.indexOf('data:') === 0);
                    }).map(function(st) {
                        var beforeImg = (st.requirementImage && st.requirementImage.indexOf('data:') === 0) ? '<div class="foto-item"><img src="' + st.requirementImage + '" alt="Antes"><span>Antes</span></div>' : '';
                        var afterImg = (st.reviewImage && st.reviewImage.indexOf('data:') === 0) ? '<div class="foto-item"><img src="' + st.reviewImage + '" alt="Despues"><span>Despues</span></div>' : '';
                        return '<div class="foto-pair"><div style="font-size:0.75rem;font-weight:600;color:#2d3748;margin-bottom:4px">' + escapeHtml(st.text) + '</div><div style="display:flex;gap:8px">' + beforeImg + afterImg + '</div></div>';
                    }).join('');
                    if (!fotosHtml) fotosHtml = '&mdash;';

                    html += '<tr><td>' + date + '</td><td>' + escapeHtml(a.task) + '</td><td>' + subCount + '</td><td>' + responsables + '</td><td>' + tiempo + '</td><td>' + type + '</td><td>' + fotosHtml + '</td></tr>';
                });
                html += '</tbody></table>';
            } else {
                html += '<p>No hay tareas archivadas en este reporte.</p>';
            }

            var chartTitles = {
                'scrap-day-chart': 'Scrap (kg) por Día',
                'scrap-area-chart': 'Scrap (kg) por Línea / Área',
                'anomalies-chart': 'Anormalidades (Fallas recurrentes)',
                'people-chart': 'Tareas cerradas por persona',
                'time-chart': 'Tiempo promedio por persona (min)'
            };

            var chartsHtml = '<h2 style="color:#667eea;margin-top:2.5rem">Gráficas de Rendimiento y Scrap</h2>';
            ['scrap-day-chart', 'scrap-area-chart', 'anomalies-chart', 'people-chart', 'time-chart'].forEach(function(id) {
                var canvas = document.getElementById(id);
                var imgSrc = '';
                try { if (canvas) imgSrc = canvas.toDataURL('image/png'); } catch (e) {}
                if (imgSrc) {
                    chartsHtml += '<div class="chart-card"><div style="font-weight:600;color:#2d3748;margin-bottom:0.75rem;font-size:1rem">' + chartTitles[id] + '</div><img src="' + imgSrc + '" style="width:100%;max-height:350px;object-fit:contain;"></div>';
                }
            });

            html += chartsHtml + '</body></html>';

            if (chartsPanel && !wasChartsOpen) {
                chartsPanel.classList.remove('open');
                chartsPanel.setAttribute('aria-hidden', 'true');
            }

            var printWindow = window.open('', '_blank');
            if (!printWindow) {
                var iframe = document.createElement('iframe');
                iframe.style.display = 'none';
                document.body.appendChild(iframe);
                iframe.contentDocument.write(html);
                iframe.contentDocument.close();
                setTimeout(function() {
                    iframe.contentWindow.print();
                    speak('Registros exportados correctamente');
                }, 500);
            } else {
                printWindow.document.write(html);
                printWindow.document.close();
                setTimeout(function() {
                    printWindow.print();
                    speak('Registros exportados correctamente');
                }, 500);
            }
        }, 400);
    }

    function saveTasks() {
        var tasks = [];
        document.querySelectorAll('.task').forEach(function(taskEl) {
            var subTasks = [];
            taskEl.querySelectorAll('.sub-task').forEach(function(subEl) {
                subTasks.push({
                    id: subEl.dataset.subtaskId,
                    text: subEl.querySelector('.sub-task-row span').textContent,
                    checked: subEl.querySelector('input[type="checkbox"]').checked,
                    dueAt: subEl.querySelector('.deadline-input').value || null,
                    comment: subEl.querySelector('.comment-input') ? subEl.querySelector('.comment-input').value : null,
                    requirementImage: readPreview(subEl.querySelector('.requirement-preview')),
                    reviewImage: readPreview(subEl.querySelector('.review-preview')),
                    completedBy: subEl.dataset.completedBy || null,
                    startedBy: subEl.dataset.startedBy || null,
                    startedAt: subEl.dataset.startedAt || null,
                    durationMs: subEl.dataset.durationMs ? parseInt(subEl.dataset.durationMs, 10) : null
                });
            });
            tasks.push({ id: taskEl.dataset.taskId, text: taskEl.querySelector('h3').textContent, subTasks: subTasks });
        });
        localStorage.setItem('tasks', JSON.stringify(tasks));
        syncToFirebase();
    }

    function loadTasks() {
        var raw = localStorage.getItem('tasks');
        if (!raw) return;
        try {
            var tasks = JSON.parse(raw);
            if (Array.isArray(tasks)) {
                tasks.forEach(function(t) { addTask(t.text, t.subTasks, t.id); });
            }
        } catch(e) {}
    }

    if (addTaskBtn) {
        addTaskBtn.addEventListener('click', function() {
            var text = taskInput.value.trim();
            if (text) { addTask(text); taskInput.value = ''; saveTasks(); speak('Departamento agregado'); }
        });
    }

    if (viewArchiveBtn) viewArchiveBtn.addEventListener('click', function() { toggleArchive(true); hideMenu(); });
    var closeArchiveBtn = document.getElementById('close-archive');
    if (closeArchiveBtn) closeArchiveBtn.addEventListener('click', function() { toggleArchive(false); });

    var viewChartsDrawerBtn = document.getElementById('view-charts-drawer');
    var closeChartsBtn = document.getElementById('close-charts');
    if (viewChartsDrawerBtn) viewChartsDrawerBtn.addEventListener('click', function() { toggleCharts(true); hideMenu(); });
    if (closeChartsBtn) closeChartsBtn.addEventListener('click', function() { toggleCharts(false); });

    initVoiceCommands();
    loadTasks();
    updateDeadlines();
    
    setInterval(updateDeadlines, 5000); 
    
    tryAutoReconnect();
    speak('Aplicación lista');
});