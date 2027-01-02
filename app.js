(() => {
  'use strict';

  const STORAGE_KEY = 'golos_notes_v1';
  const SETTINGS_KEY = 'golos_settings_v1';
  const DB_NAME = 'golos_audio_db';
  const DB_VERSION = 2;
  const AUDIO_STORE = 'clips';
  const NOTES_STORE = 'notes';

  const LANGS = [
    { code: 'ru-RU', label: 'RU' },
    { code: 'en-US', label: 'EN' }
  ];

  // State
  let notes = loadNotes();
  let settings = loadSettings();
  let activeTagFilter = 'all';
  let selectedComposerTags = new Set();
  let searchQuery = '';
  let lastDeletedNote = null;
  let toastTimer = null;

  // Audio / speech state
  let isRecording = false;
  let recognition = null;
  let mediaRecorder = null;
  let mediaStream = null;
  let audioChunks = [];
  let audioContext = null;
  let analyser = null;
  let animFrameId = null;
  let recordStartTime = 0;
  let timerInterval = null;
  let interimText = '';
  let sessionFinalText = '';
  let preRecordText = '';
  let pendingTranscript = '';
  let pendingAudioBlob = null;
  let pendingAudioUrl = null;
  let pendingDurationSec = 0;
  let reviewActive = false;
  let saveMode = 'transcript'; // 'transcript' | 'voice' | 'both'
  let audioUrlCache = new Map();

  // DOM refs
  const notesCountEl = document.getElementById('notes-count');
  const langToggleBtn = document.getElementById('lang-toggle');
  const captureSurface = document.querySelector('.capture-surface');
  const recordingPanel = document.getElementById('recording-panel');
  const recordingStatusEl = document.getElementById('recording-status');
  const recordingTimerEl = document.getElementById('recording-timer');
  const waveformCanvas = document.getElementById('waveform-canvas');
  const reviewPanel = document.getElementById('review-panel');
  const reviewDurationEl = document.getElementById('review-duration');
  const reviewAudioEl = document.getElementById('review-audio');
  const reviewHintEl = document.getElementById('review-hint');
  const choiceBtns = document.querySelectorAll('.choice-btn');
  const composerTitleInput = document.getElementById('composer-title');
  const composerInput = document.getElementById('composer-input');
  const interimPreview = document.getElementById('interim-preview');
  const clearComposerBtn = document.getElementById('clear-composer-btn');
  const saveNoteBtn = document.getElementById('save-note-btn');
  const tagPickBtns = document.querySelectorAll('.tag-pick');
  const searchInput = document.getElementById('search-input');
  const filterChipsEl = document.getElementById('filter-chips');
  const notesListEl = document.getElementById('notes-list');
  const emptyStateEl = document.getElementById('empty-state');
  const recordBtn = document.getElementById('record-btn');
  const quickPasteBtn = document.getElementById('quick-paste-btn');
  const focusTextBtn = document.getElementById('focus-text-btn');

  // Shortcut modal refs
  const openShortcutBtn = document.getElementById('open-shortcut-btn');
  const shortcutModal = document.getElementById('shortcut-modal');
  const closeShortcutModalBtn = document.getElementById('close-shortcut-modal');
  const shortcutBaseUrlInput = document.getElementById('shortcut-base-url');
  const shortcutSaveUrlEl = document.getElementById('shortcut-save-url');
  const shortcutRecordUrlEl = document.getElementById('shortcut-record-url');
  const tabBtns = document.querySelectorAll('.tab-btn');
  const tabPanels = document.querySelectorAll('.tab-panel');

  // Menu modal refs
  const openMenuBtn = document.getElementById('open-menu-btn');
  const menuModal = document.getElementById('menu-modal');
  const closeMenuModalBtn = document.getElementById('close-menu-modal');
  const exportMdBtn = document.getElementById('export-md-btn');
  const exportJsonBtn = document.getElementById('export-json-btn');
  const importJsonInput = document.getElementById('import-json-input');
  const saveAudioToggle = document.getElementById('save-audio-toggle');
  const clearAllBtn = document.getElementById('clear-all-btn');
  const storageBadgeEl = document.getElementById('storage-badge');
  const storageDetailsEl = document.getElementById('storage-details');

  // Cloud sync modal refs
  const openSyncBtn = document.getElementById('open-sync-btn');
  const syncDotEl = document.getElementById('sync-dot');
  const syncModal = document.getElementById('sync-modal');
  const closeSyncModalBtn = document.getElementById('close-sync-modal');
  const syncStatusTitleEl = document.getElementById('sync-status-title');
  const syncStatusSubEl = document.getElementById('sync-status-sub');
  const syncNowBtn = document.getElementById('sync-now-btn');
  const syncUrlInput = document.getElementById('sync-url-input');
  const syncTokenInput = document.getElementById('sync-token-input');
  const genTokenBtn = document.getElementById('gen-token-btn');
  const saveSyncBtn = document.getElementById('save-sync-btn');
  const disableSyncBtn = document.getElementById('disable-sync-btn');
  const syncPairBox = document.getElementById('sync-pair-box');
  const syncPairUrlEl = document.getElementById('sync-pair-url');
  const copyGasBtn = document.getElementById('copy-gas-btn');

  let syncInFlight = false;
  let syncDebounceTimer = null;
  let syncLastError = '';

  // Toast refs
  const toastEl = document.getElementById('toast');
  const toastMessageEl = document.getElementById('toast-message');
  const toastActionEl = document.getElementById('toast-action');

  // Init
  init();

  function init() {
    langToggleBtn.textContent = currentLang().label;
    saveAudioToggle.checked = settings.saveAudio;
    shortcutBaseUrlInput.value = getDefaultBaseUrl();
    updateShortcutUrls();
    bindEvents();
    handleUrlActions();
    updateSyncUI();
    render();
    hydrateStorage().then(() => {
      if (isSyncConfigured()) syncNow({ silent: true });
    });
    registerServiceWorker();
  }

  function loadNotes() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (_) {
      // ignore storage errors
    }
    return [];
  }

  function persistNotes(skipSync = false) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(notes));
    } catch (_) {
      showToast('Не удалось сохранить заметку в браузере');
    }
    syncNotesToDb(notes);
    updateStorageStats();
    if (!skipSync && isSyncConfigured()) {
      scheduleSync();
    }
  }

  function loadSettings() {
    const defaults = {
      lang: 'ru-RU',
      saveAudio: true,
      lastSaveMode: 'both',
      syncUrl: '',
      syncToken: '',
      lastSyncedAt: '',
      syncTombstones: {}
    };
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return { ...defaults, ...parsed, syncTombstones: parsed.syncTombstones || {} };
      }
    } catch (_) {
      // ignore
    }
    return defaults;
  }

  function persistSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch (_) {
      // ignore
    }
  }

  function currentLang() {
    return LANGS.find((l) => l.code === settings.lang) || LANGS[0];
  }

  function getDefaultBaseUrl() {
    if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
      return `${window.location.origin}${window.location.pathname}`;
    }
    return 'https://alexrazbegin-ux.github.io/golos-notes/';
  }

  function updateShortcutUrls() {
    let base = (shortcutBaseUrlInput.value || getDefaultBaseUrl()).trim();
    if (base && !base.endsWith('/') && !base.endsWith('.html')) {
      base += '/';
    }
    shortcutSaveUrlEl.textContent = `${base}?text=TEXT`;
    shortcutRecordUrlEl.textContent = `${base}?record=1`;
  }

  // IndexedDB persistent storage (notes + audio clips)
  let dbPromise = null;
  let storagePersisted = null;

  function openAudioDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(AUDIO_STORE)) {
          db.createObjectStore(AUDIO_STORE);
        }
        if (!db.objectStoreNames.contains(NOTES_STORE)) {
          db.createObjectStore(NOTES_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        reject(req.error);
      };
    });
    return dbPromise;
  }

  async function loadNotesFromDb() {
    try {
      const db = await openAudioDb();
      return new Promise((resolve) => {
        const tx = db.transaction(NOTES_STORE, 'readonly');
        const req = tx.objectStore(NOTES_STORE).getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => resolve([]);
      });
    } catch (_) {
      return [];
    }
  }

  async function syncNotesToDb(list) {
    try {
      const db = await openAudioDb();
      return new Promise((resolve) => {
        const tx = db.transaction(NOTES_STORE, 'readwrite');
        const store = tx.objectStore(NOTES_STORE);
        store.clear();
        list.forEach((note) => {
          if (note && note.id) store.put(note);
        });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      });
    } catch (_) {
      return false;
    }
  }

  async function hydrateStorage() {
    // Ask browser to protect our notes & audio from automatic eviction
    if (navigator.storage && navigator.storage.persist) {
      try {
        storagePersisted = await navigator.storage.persisted();
        if (!storagePersisted) {
          storagePersisted = await navigator.storage.persist();
        }
      } catch (_) {
        storagePersisted = null;
      }
    }

    const dbNotes = await loadNotesFromDb();
    if (dbNotes.length > 0) {
      // Merge DB notes with any localStorage-only notes (e.g. just added via Shortcut)
      const byId = new Map();
      dbNotes.forEach((n) => { if (n && n.id) byId.set(n.id, n); });
      notes.forEach((n) => { if (n && n.id && !byId.has(n.id)) byId.set(n.id, n); });
      const merged = [...byId.values()].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      const changed = merged.length !== notes.length;
      notes = merged;
      if (changed) {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(notes)); } catch (_) {}
        syncNotesToDb(notes);
        render();
      }
    } else if (notes.length > 0) {
      // First-time migration from localStorage -> IndexedDB
      await syncNotesToDb(notes);
    }

    updateStorageStats();
  }

  async function updateStorageStats() {
    if (!storageBadgeEl || !storageDetailsEl) return;
    const audioCount = notes.filter((n) => n.hasAudio).length;
    let usageLabel = '';
    if (navigator.storage && navigator.storage.estimate) {
      try {
        const est = await navigator.storage.estimate();
        const usedKb = (est.usage || 0) / 1024;
        usageLabel = usedKb >= 1024
          ? ` · ${(usedKb / 1024).toFixed(1)} МБ`
          : ` · ${Math.max(1, Math.round(usedKb))} КБ`;
      } catch (_) {}
    }
    storageBadgeEl.textContent = storagePersisted ? 'Защищена' : 'Локально';
    storageDetailsEl.textContent = `Заметок: ${notes.length} · Аудио: ${audioCount}${usageLabel}`;
  }

  async function saveAudioClip(id, blob) {
    try {
      const db = await openAudioDb();
      return new Promise((resolve) => {
        const tx = db.transaction(AUDIO_STORE, 'readwrite');
        tx.objectStore(AUDIO_STORE).put(blob, id);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      });
    } catch (_) {
      return false;
    }
  }

  async function getAudioClip(id) {
    try {
      const db = await openAudioDb();
      return new Promise((resolve) => {
        const tx = db.transaction(AUDIO_STORE, 'readonly');
        const req = tx.objectStore(AUDIO_STORE).get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
    } catch (_) {
      return null;
    }
  }

  async function deleteAudioClip(id) {
    if (audioUrlCache.has(id)) {
      URL.revokeObjectURL(audioUrlCache.get(id));
      audioUrlCache.delete(id);
    }
    try {
      const db = await openAudioDb();
      const tx = db.transaction(AUDIO_STORE, 'readwrite');
      tx.objectStore(AUDIO_STORE).delete(id);
    } catch (_) {
      // ignore
    }
  }

  // Handle URL parameters from iPhone Shortcuts or device sync pairing link
  function handleUrlActions() {
    const params = new URLSearchParams(window.location.search);
    const syncUrlParam = (params.get('sync_url') || '').trim();
    const syncTokenParam = (params.get('sync_token') || '').trim();

    if (syncUrlParam && syncTokenParam) {
      settings.syncUrl = syncUrlParam;
      settings.syncToken = syncTokenParam;
      persistSettings();
      cleanUrl();
      updateSyncUI();
      showToast('Облачная синхронизация подключена');
      setTimeout(() => syncNow({ silent: false }), 250);
      return;
    }

    const incomingText = params.get('text') || params.get('note') || params.get('inbox');
    const incomingTitle = (params.get('title') || '').trim();
    const incomingTag = params.get('tag');
    const shouldRecord = params.get('record') === '1' || params.get('new') === 'voice';

    if (incomingText && incomingText.trim()) {
      const tags = incomingTag
        ? incomingTag.split(',').map((t) => normalizeTag(t)).filter(Boolean)
        : extractInlineTags(incomingText);
      addNote({
        title: incomingTitle,
        text: incomingText.trim(),
        tags,
        source: 'Команда iPhone'
      });
      cleanUrl();
      showToast('Заметка из Быстрой команды сохранена');
      return;
    }

    if (shouldRecord) {
      if (incomingTitle) composerTitleInput.value = incomingTitle;
      cleanUrl();
      // Try starting recording immediately; if browser blocks without gesture, highlight button
      setTimeout(() => {
        startRecording().catch(() => {
          showToast('Нажмите красную кнопку, чтобы начать запись');
          recordBtn.focus();
        });
      }, 200);
    }
  }

  function cleanUrl() {
    if (window.history && window.history.replaceState) {
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }

  function bindEvents() {
    langToggleBtn.addEventListener('click', () => {
      const idx = LANGS.findIndex((l) => l.code === settings.lang);
      const next = LANGS[(idx + 1) % LANGS.length];
      settings.lang = next.code;
      persistSettings();
      langToggleBtn.textContent = next.label;
      showToast(`Язык распознавания: ${next.code === 'ru-RU' ? 'Русский' : 'English'}`);
    });

    composerTitleInput.addEventListener('input', syncComposerButtons);
    composerTitleInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (!composerInput.hidden) composerInput.focus();
        else saveComposerNote();
      }
    });

    choiceBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        applySaveMode(btn.dataset.mode);
      });
    });

    composerInput.addEventListener('input', () => {
      autoGrowTextarea(composerInput);
      syncComposerButtons();
    });

    composerInput.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        saveComposerNote();
      }
    });

    tagPickBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const tag = btn.dataset.tag;
        if (selectedComposerTags.has(tag)) {
          selectedComposerTags.delete(tag);
          btn.classList.remove('active');
        } else {
          selectedComposerTags.add(tag);
          btn.classList.add('active');
        }
      });
    });

    clearComposerBtn.addEventListener('click', () => {
      resetComposer();
    });

    saveNoteBtn.addEventListener('click', () => {
      saveComposerNote();
    });

    searchInput.addEventListener('input', (e) => {
      searchQuery = e.target.value.trim().toLowerCase();
      renderNotes();
    });

    recordBtn.addEventListener('click', () => {
      if (isRecording) {
        stopRecording(true);
      } else {
        startRecording().catch((err) => {
          console.error(err);
          showToast('Нет доступа к микрофону. Проверьте разрешения браузера.');
        });
      }
    });

    quickPasteBtn.addEventListener('click', async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (text && text.trim()) {
          composerInput.value = composerInput.value
            ? `${composerInput.value.trim()} ${text.trim()}`
            : text.trim();
          autoGrowTextarea(composerInput);
          syncComposerButtons();
          composerInput.focus();
          showToast('Текст вставлен из буфера');
        } else {
          showToast('Буфер обмена пуст');
        }
      } catch (_) {
        composerInput.focus();
        showToast('Вставьте текст вручную (⌘V / долгое нажатие)');
      }
    });

    focusTextBtn.addEventListener('click', () => {
      composerInput.focus();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    // Global keyboard shortcut: 'r' to toggle recording when not typing
    document.addEventListener('keydown', (e) => {
      const tag = document.activeElement?.tagName;
      const isEditing = tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable;
      if (e.key === 'Escape') {
        if (!shortcutModal.hidden) shortcutModal.hidden = true;
        else if (!menuModal.hidden) menuModal.hidden = true;
        else if (!syncModal.hidden) syncModal.hidden = true;
        else if (isRecording) stopRecording(true);
      } else if (!isEditing && !e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        recordBtn.click();
      }
    });

    // Cloud sync modal
    openSyncBtn.addEventListener('click', () => {
      syncUrlInput.value = settings.syncUrl || '';
      syncTokenInput.value = settings.syncToken || '';
      updateSyncUI();
      syncModal.hidden = false;
    });
    closeSyncModalBtn.addEventListener('click', () => {
      syncModal.hidden = true;
    });
    syncModal.addEventListener('click', (e) => {
      if (e.target === syncModal) syncModal.hidden = true;
    });
    genTokenBtn.addEventListener('click', () => {
      const tok = generateSyncToken();
      syncTokenInput.value = tok;
      settings.syncToken = tok;
      persistSettings();
      updateSyncUI();
      showToast('Секретный ключ создан');
    });
    copyGasBtn.addEventListener('click', () => {
      let tok = syncTokenInput.value.trim();
      if (!tok) {
        tok = generateSyncToken();
        syncTokenInput.value = tok;
        settings.syncToken = tok;
        persistSettings();
        updateSyncUI();
      }
      copyText(buildAppsScriptCode(tok), 'Код Code.gs скопирован (уже с ключом)');
    });
    saveSyncBtn.addEventListener('click', () => {
      const url = syncUrlInput.value.trim();
      const token = syncTokenInput.value.trim();
      if (!url || !url.startsWith('https://')) {
        showToast('Вставьте HTTPS-ссылку веб-приложения Apps Script (/exec)');
        return;
      }
      if (!token) {
        showToast('Создайте или введите секретный ключ');
        return;
      }
      settings.syncUrl = url;
      settings.syncToken = token;
      persistSettings();
      updateSyncUI();
      syncNow({ silent: false });
    });
    syncNowBtn.addEventListener('click', () => {
      syncNow({ silent: false });
    });
    disableSyncBtn.addEventListener('click', () => {
      settings.syncUrl = '';
      settings.lastSyncedAt = '';
      syncLastError = '';
      persistSettings();
      syncUrlInput.value = '';
      updateSyncUI();
      showToast('Синхронизация отключена');
    });

    window.addEventListener('online', () => {
      if (isSyncConfigured()) syncNow({ silent: true });
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && isSyncConfigured()) {
        syncNow({ silent: true });
      }
    });

    // Shortcut modal
    openShortcutBtn.addEventListener('click', () => {
      updateShortcutUrls();
      shortcutModal.hidden = false;
    });
    closeShortcutModalBtn.addEventListener('click', () => {
      shortcutModal.hidden = true;
    });
    shortcutModal.addEventListener('click', (e) => {
      if (e.target === shortcutModal) shortcutModal.hidden = true;
    });
    shortcutBaseUrlInput.addEventListener('input', updateShortcutUrls);

    tabBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.tab;
        tabBtns.forEach((b) => {
          const active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-selected', String(active));
        });
        tabPanels.forEach((p) => {
          p.hidden = p.id !== `tab-${target}`;
        });
      });
    });

    document.querySelectorAll('.copy-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const el = document.getElementById(btn.dataset.copyTarget);
        if (el) copyText(el.textContent, 'Ссылка скопирована');
      });
    });

    // Menu modal
    openMenuBtn.addEventListener('click', () => {
      updateStorageStats();
      menuModal.hidden = false;
    });
    closeMenuModalBtn.addEventListener('click', () => {
      menuModal.hidden = true;
    });
    menuModal.addEventListener('click', (e) => {
      if (e.target === menuModal) menuModal.hidden = true;
    });

    saveAudioToggle.addEventListener('change', () => {
      settings.saveAudio = saveAudioToggle.checked;
      persistSettings();
    });

    exportMdBtn.addEventListener('click', exportMarkdown);
    exportJsonBtn.addEventListener('click', exportJson);
    importJsonInput.addEventListener('change', importJson);
    clearAllBtn.addEventListener('click', () => {
      if (notes.length === 0) {
        showToast('Список и так пуст');
        return;
      }
      if (confirm('Удалить все заметки без возможности восстановления?')) {
        const nowIso = new Date().toISOString();
        notes.forEach((n) => {
          settings.syncTombstones[n.id] = nowIso;
          if (n.hasAudio) deleteAudioClip(n.id);
        });
        persistSettings();
        notes = [];
        persistNotes();
        menuModal.hidden = true;
        render();
        showToast('Все заметки удалены');
      }
    });
  }

  function autoGrowTextarea(el) {
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 280)}px`;
  }

  function syncComposerButtons() {
    const hasTitle = composerTitleInput.value.trim().length > 0;
    const hasText = composerInput.value.trim().length > 0;
    const canSave = reviewActive
      ? (saveMode === 'voice' ? Boolean(pendingAudioBlob) : (hasText || Boolean(pendingAudioBlob)))
      : (hasText || Boolean(pendingAudioBlob));

    saveNoteBtn.disabled = !canSave;
    clearComposerBtn.hidden = !hasTitle && !hasText && !pendingAudioBlob && !reviewActive && selectedComposerTags.size === 0;

    if (reviewActive) {
      if (saveMode === 'voice') saveNoteBtn.textContent = 'Сохранить голосовую';
      else if (saveMode === 'transcript') saveNoteBtn.textContent = 'Сохранить текст';
      else saveNoteBtn.textContent = 'Сохранить оба';
    } else {
      saveNoteBtn.textContent = 'Сохранить';
    }
  }

  function applySaveMode(mode) {
    saveMode = mode;
    choiceBtns.forEach((btn) => {
      const active = btn.dataset.mode === mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', String(active));
    });

    if (mode === 'voice') {
      composerInput.hidden = true;
      reviewAudioEl.hidden = !pendingAudioBlob;
      reviewHintEl.hidden = false;
      reviewHintEl.textContent = 'Сохранится только аудиозапись — можете дать ей название выше.';
    } else if (mode === 'transcript') {
      composerInput.hidden = false;
      composerInput.value = pendingTranscript || composerInput.value;
      autoGrowTextarea(composerInput);
      reviewAudioEl.hidden = true;
      reviewHintEl.hidden = true;
    } else {
      composerInput.hidden = false;
      composerInput.value = pendingTranscript || composerInput.value;
      autoGrowTextarea(composerInput);
      reviewAudioEl.hidden = !pendingAudioBlob;
      reviewHintEl.hidden = true;
    }

    settings.lastSaveMode = mode;
    persistSettings();
    syncComposerButtons();
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }

  function openReviewPanel() {
    const hasTranscript = pendingTranscript.trim().length > 0;
    const hasAudio = Boolean(pendingAudioBlob);

    if (!hasTranscript && !hasAudio) {
      showToast('Ничего не записано — попробуйте ещё раз');
      return;
    }

    reviewActive = true;
    reviewPanel.hidden = false;
    reviewDurationEl.textContent = formatDuration(pendingDurationSec);

    if (pendingAudioUrl) {
      URL.revokeObjectURL(pendingAudioUrl);
      pendingAudioUrl = null;
    }
    if (hasAudio) {
      pendingAudioUrl = URL.createObjectURL(pendingAudioBlob);
      reviewAudioEl.src = pendingAudioUrl;
    } else {
      reviewAudioEl.removeAttribute('src');
    }

    choiceBtns.forEach((btn) => {
      const m = btn.dataset.mode;
      if (m === 'transcript') btn.disabled = !hasTranscript;
      else if (m === 'voice') btn.disabled = !hasAudio;
      else if (m === 'both') btn.disabled = !(hasTranscript && hasAudio);
    });

    // Pick initial mode smartly based on what was actually captured
    let initial = 'transcript';
    if (hasTranscript && hasAudio) {
      if (settings.saveAudio && settings.lastSaveMode === 'both') initial = 'both';
      else if (settings.lastSaveMode === 'voice') initial = 'voice';
      else initial = 'transcript';
    } else if (hasAudio && !hasTranscript) {
      initial = 'voice';
    }

    applySaveMode(initial);
    if (!hasTranscript && hasAudio) {
      reviewHintEl.hidden = false;
      reviewHintEl.textContent = 'Речь не распознана — сохраните голосовую заметку или впишите название/текст вручную.';
    }
    composerTitleInput.focus();
  }

  function closeReviewPanel() {
    reviewActive = false;
    reviewPanel.hidden = true;
    reviewAudioEl.hidden = true;
    reviewAudioEl.removeAttribute('src');
    reviewHintEl.hidden = true;
    composerInput.hidden = false;
    if (pendingAudioUrl) {
      URL.revokeObjectURL(pendingAudioUrl);
      pendingAudioUrl = null;
    }
  }

  function resetComposer() {
    closeReviewPanel();
    composerTitleInput.value = '';
    composerInput.value = '';
    composerInput.style.height = '';
    interimText = '';
    sessionFinalText = '';
    preRecordText = '';
    pendingTranscript = '';
    pendingAudioBlob = null;
    pendingDurationSec = 0;
    interimPreview.hidden = true;
    interimPreview.textContent = '';
    selectedComposerTags.clear();
    tagPickBtns.forEach((b) => b.classList.remove('active'));
    syncComposerButtons();
  }

  function normalizeTag(raw) {
    return raw.trim().replace(/^#+/, '').toLowerCase();
  }

  function extractInlineTags(text) {
    const matches = (text || '').match(/#([\p{L}\p{N}_-]+)/gu) || [];
    return [...new Set(matches.map((m) => normalizeTag(m)))];
  }

  async function saveComposerNote() {
    const title = composerTitleInput.value.trim();
    const isVoiceOnly = reviewActive && saveMode === 'voice';
    const text = isVoiceOnly ? '' : composerInput.value.trim();
    const keepAudio = reviewActive
      ? (saveMode === 'voice' || saveMode === 'both')
      : Boolean(pendingAudioBlob);
    const audioBlob = keepAudio ? pendingAudioBlob : null;
    const duration = keepAudio ? pendingDurationSec : 0;

    if (!text && !audioBlob) return;

    const tags = [...new Set([...selectedComposerTags, ...extractInlineTags(`${title} ${text}`)])];
    const source = isVoiceOnly ? 'Голосовая' : (audioBlob || reviewActive ? 'Голос' : null);

    resetComposer();

    await addNote({
      title,
      text,
      tags,
      audioBlob,
      duration,
      isVoiceOnly,
      source
    });

    showToast(isVoiceOnly ? 'Голосовая сохранена' : 'Сохранено');
  }

  async function addNote({ title = '', text = '', tags = [], audioBlob = null, duration = 0, isVoiceOnly = false, source = null }) {
    const id = (crypto.randomUUID && crypto.randomUUID()) || `n_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    let hasAudio = false;
    if (audioBlob) {
      hasAudio = await saveAudioClip(id, audioBlob);
    }
    const nowIso = new Date().toISOString();
    const note = {
      id,
      title,
      text,
      tags,
      pinned: false,
      hasAudio,
      duration: duration || 0,
      isVoiceOnly: Boolean(isVoiceOnly),
      source,
      createdAt: nowIso,
      updatedAt: nowIso
    };
    notes.unshift(note);
    persistNotes();
    render();
    return note;
  }

  // Recording & Speech Recognition
  async function startRecording() {
    if (isRecording) return;

    // Close any previous review panel cleanly before starting a fresh recording
    if (reviewActive) {
      closeReviewPanel();
      pendingAudioBlob = null;
      pendingTranscript = '';
      pendingDurationSec = 0;
    }

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    const canCaptureAudio = Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

    if (!SpeechRecognition && !canCaptureAudio) {
      if (!window.isSecureContext) {
        showToast('Для микрофона нужен HTTPS (или localhost). Опубликуйте сайт или откройте через HTTPS.');
      } else {
        showToast('Микрофон недоступен в этом окне — откройте приложение в Safari или Chrome.');
      }
      return;
    }

    let micError = null;
    // Always capture audio when possible so user can pick "Оставить голосовую" after stopping
    if (canCaptureAudio) {
      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        setupWaveform(mediaStream);

        if (window.MediaRecorder) {
          audioChunks = [];
          try {
            mediaRecorder = new MediaRecorder(mediaStream);
            mediaRecorder.ondataavailable = (ev) => {
              if (ev.data && ev.data.size > 0) audioChunks.push(ev.data);
            };
            mediaRecorder.onstop = () => {
              if (audioChunks.length > 0) {
                pendingAudioBlob = new Blob(audioChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
              }
            };
            mediaRecorder.start();
          } catch (_) {
            mediaRecorder = null;
          }
        }
      } catch (err) {
        micError = err;
        if (!SpeechRecognition) {
          const msg = getMicErrorMessage(err);
          showToast(msg);
          return;
        }
      }
    }

    isRecording = true;
    preRecordText = composerInput.value.trim();
    sessionFinalText = preRecordText ? `${preRecordText} ` : '';
    interimText = '';
    pendingTranscript = '';
    pendingAudioBlob = null;
    pendingDurationSec = 0;
    recordStartTime = Date.now();
    updateRecordingUI(true, SpeechRecognition ? 'Записываю…' : 'Запись аудио…');

    timerInterval = setInterval(() => {
      const sec = Math.floor((Date.now() - recordStartTime) / 1000);
      recordingTimerEl.textContent = formatDuration(sec);
    }, 250);

    if (SpeechRecognition) {
      recognition = new SpeechRecognition();
      recognition.lang = settings.lang;
      recognition.continuous = true;
      recognition.interimResults = true;

      recognition.onresult = (event) => {
        let finalChunk = '';
        let interimChunk = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const transcript = event.results[i][0].transcript;
          if (event.results[i].isFinal) {
            finalChunk += `${transcript.trim()} `;
          } else {
            interimChunk += transcript;
          }
        }
        if (finalChunk) {
          sessionFinalText += finalChunk;
          composerInput.value = sessionFinalText.trim();
          autoGrowTextarea(composerInput);
          syncComposerButtons();
        }
        interimText = interimChunk.trim();
        if (interimText) {
          interimPreview.textContent = interimText;
          interimPreview.hidden = false;
        } else {
          interimPreview.hidden = true;
        }
      };

      recognition.onerror = (event) => {
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          showToast(micError ? getMicErrorMessage(micError) : 'Доступ к микрофону запрещён — разрешите его в настройках сайта.');
          stopRecording(false);
        } else if (event.error === 'audio-capture') {
          showToast('Микрофон не найден или занят другим приложением.');
          stopRecording(false);
        } else if (event.error === 'network') {
          showToast('Ошибка сети при распознавании речи.');
        }
      };

      recognition.onend = () => {
        if (isRecording) {
          try {
            recognition.start();
          } catch (_) {
            // ignore
          }
        }
      };

      try {
        recognition.start();
      } catch (err) {
        if (!mediaStream) {
          showToast(micError ? getMicErrorMessage(micError) : 'Не удалось запустить распознавание речи.');
          stopRecording(false);
        }
      }
    }
  }

  function getMicErrorMessage(err) {
    const name = err && err.name;
    if (!window.isSecureContext) {
      return 'Для микрофона нужен HTTPS (или localhost).';
    }
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return 'Доступ к микрофону запрещён. Разрешите микрофон в настройках браузера/сайта.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'Микрофон не обнаружен на этом устройстве.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return 'Микрофон занят другим приложением.';
    }
    if (name === 'SecurityError') {
      return 'Это окно запрещает доступ к микрофону — откройте приложение в Safari или Chrome.';
    }
    return 'Нет доступа к микрофону. Откройте приложение по HTTPS в Safari или Chrome.';
  }

  function stopRecording(openChoicePanel) {
    if (!isRecording) return;
    isRecording = false;
    pendingDurationSec = Math.max(1, Math.round((Date.now() - recordStartTime) / 1000));

    clearInterval(timerInterval);
    if (animFrameId) cancelAnimationFrame(animFrameId);

    if (recognition) {
      const r = recognition;
      recognition = null;
      r.onend = null;
      try { r.stop(); } catch (_) {}
    }

    const finalize = () => {
      if (mediaStream) {
        mediaStream.getTracks().forEach((t) => t.stop());
        mediaStream = null;
      }
      if (audioContext) {
        audioContext.close().catch(() => {});
        audioContext = null;
        analyser = null;
      }

      const combined = `${(sessionFinalText || composerInput.value).trim()} ${interimText}`.trim();
      pendingTranscript = combined;
      if (combined) {
        composerInput.value = combined;
        autoGrowTextarea(composerInput);
      }

      updateRecordingUI(false);

      if (openChoicePanel) {
        openReviewPanel();
      } else {
        syncComposerButtons();
      }
    };

    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      mediaRecorder.addEventListener('stop', finalize, { once: true });
      mediaRecorder.stop();
    } else {
      finalize();
    }
  }

  function updateRecordingUI(active, statusText = 'Записываю…') {
    captureSurface.classList.toggle('is-recording', active);
    recordingPanel.hidden = !active;
    recordingStatusEl.textContent = statusText;
    recordBtn.classList.toggle('is-recording', active);
    recordBtn.setAttribute('aria-pressed', String(active));
    recordBtn.setAttribute('aria-label', active ? 'Остановить запись и выбрать формат' : 'Начать голосовую запись');
    if (!active) {
      recordingTimerEl.textContent = '00:00';
      interimPreview.hidden = true;
      interimPreview.textContent = '';
    }
  }

  function setupWaveform(stream) {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      audioContext = new AudioCtx();
      const source = audioContext.createMediaStreamSource(stream);
      analyser = audioContext.createAnalyser();
      analyser.fftSize = 128;
      source.connect(analyser);
      drawWaveform();
    } catch (_) {
      // waveform is decorative
    }
  }

  function drawWaveform() {
    if (!analyser || !waveformCanvas) return;
    const ctx = waveformCanvas.getContext('2d');
    const width = waveformCanvas.width;
    const height = waveformCanvas.height;
    const data = new Uint8Array(analyser.frequencyBinCount);
    const bars = 44;
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#b8422c';

    const loop = () => {
      if (!isRecording || !analyser) return;
      analyser.getByteFrequencyData(data);
      ctx.clearRect(0, 0, width, height);

      const gap = width / bars;
      const barW = Math.max(3, gap * 0.48);

      ctx.fillStyle = accent;
      for (let i = 0; i < bars; i++) {
        const val = data[i % data.length] / 255;
        const barH = Math.max(4, val * (height - 6));
        const x = i * gap + (gap - barW) / 2;
        const y = (height - barH) / 2;
        ctx.globalAlpha = 0.35 + val * 0.65;
        ctx.beginPath();
        ctx.roundRect ? ctx.roundRect(x, y, barW, barH, 3) : ctx.rect(x, y, barW, barH);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      animFrameId = requestAnimationFrame(loop);
    };
    loop();
  }

  // Rendering
  function render() {
    notesCountEl.textContent = String(notes.length);
    renderFilterChips();
    renderNotes();
  }

  function renderFilterChips() {
    const tagSet = new Set();
    notes.forEach((n) => (n.tags || []).forEach((t) => tagSet.add(t)));
    const chips = [
      { id: 'all', label: 'Все' },
      { id: '__pinned', label: 'Закреплённые' },
      ...[...tagSet].sort().map((t) => ({ id: t, label: `#${t}` }))
    ];

    if (activeTagFilter !== 'all' && activeTagFilter !== '__pinned' && !tagSet.has(activeTagFilter)) {
      activeTagFilter = 'all';
    }

    filterChipsEl.innerHTML = '';
    chips.forEach((c) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `chip${activeTagFilter === c.id ? ' active' : ''}`;
      btn.textContent = c.label;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(activeTagFilter === c.id));
      btn.addEventListener('click', () => {
        activeTagFilter = c.id;
        renderFilterChips();
        renderNotes();
      });
      filterChipsEl.appendChild(btn);
    });
  }

  function renderNotes() {
    const filtered = notes
      .filter((note) => {
        if (activeTagFilter === '__pinned' && !note.pinned) return false;
        if (activeTagFilter !== 'all' && activeTagFilter !== '__pinned') {
          if (!(note.tags || []).includes(activeTagFilter)) return false;
        }
        if (searchQuery) {
          const hay = `${note.title || ''} ${note.text || ''} ${(note.tags || []).join(' ')}`.toLowerCase();
          return hay.includes(searchQuery);
        }
        return true;
      })
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return new Date(b.createdAt) - new Date(a.createdAt);
      });

    notesListEl.innerHTML = '';
    emptyStateEl.hidden = filtered.length > 0;
    if (notes.length > 0 && filtered.length === 0) {
      emptyStateEl.querySelector('.empty-title').textContent = 'Ничего не найдено';
      emptyStateEl.querySelector('.empty-hint').textContent = 'Попробуйте другой запрос или сбросьте фильтр.';
    } else {
      emptyStateEl.querySelector('.empty-title').textContent = 'Пока тихо';
      emptyStateEl.querySelector('.empty-hint').textContent = 'Нажмите красную кнопку ниже и надиктуйте первую мысль. Всё сохраняется прямо на устройстве.';
    }

    filtered.forEach((note) => {
      const card = document.createElement('article');
      card.className = `note-card${note.pinned ? ' is-pinned' : ''}`;

      // Editable title (shows "+ Название" hint when empty)
      const titleEl = document.createElement('div');
      titleEl.className = `note-title${note.title ? '' : ' is-empty'}`;
      titleEl.textContent = note.title || '+ Название';
      titleEl.contentEditable = 'true';
      titleEl.spellcheck = true;
      titleEl.setAttribute('role', 'textbox');
      titleEl.setAttribute('aria-label', 'Название заметки');
      titleEl.addEventListener('focus', () => {
        if (!note.title) {
          titleEl.textContent = '';
          titleEl.classList.remove('is-empty');
        }
      });
      titleEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          titleEl.blur();
        }
      });
      titleEl.addEventListener('blur', () => {
        const updated = titleEl.textContent.trim();
        if (updated !== (note.title || '')) {
          note.title = updated;
          note.updatedAt = new Date().toISOString();
          note.tags = [...new Set([...(note.tags || []), ...extractInlineTags(updated)])];
          persistNotes();
          renderFilterChips();
        }
        if (!note.title) {
          titleEl.textContent = '+ Название';
          titleEl.classList.add('is-empty');
        }
      });
      card.appendChild(titleEl);

      // Show text paragraph unless it's a pure voice memo
      const showText = !note.isVoiceOnly && note.text && note.text.trim();
      if (showText) {
        const textEl = document.createElement('p');
        textEl.className = 'note-text';
        textEl.textContent = note.text;
        textEl.contentEditable = 'true';
        textEl.spellcheck = true;
        textEl.title = 'Нажмите, чтобы отредактировать';
        textEl.addEventListener('blur', () => {
          const updated = textEl.textContent.trim();
          if (updated && updated !== note.text) {
            note.text = updated;
            note.updatedAt = new Date().toISOString();
            note.tags = [...new Set([...(note.tags || []), ...extractInlineTags(updated)])];
            persistNotes();
            renderFilterChips();
          } else if (!updated) {
            textEl.textContent = note.text;
          }
        });
        card.appendChild(textEl);
      }

      if (note.hasAudio) {
        const audioPlaceholder = document.createElement('div');
        card.appendChild(audioPlaceholder);
        attachAudioPlayer(note.id, audioPlaceholder);
      }

      const meta = document.createElement('div');
      meta.className = 'note-meta';

      const info = document.createElement('div');
      info.className = 'note-info';

      const timeEl = document.createElement('span');
      timeEl.className = 'note-time';
      timeEl.textContent = formatTime(note.createdAt);
      info.appendChild(timeEl);

      if (note.isVoiceOnly || (note.hasAudio && !showText)) {
        const vp = document.createElement('span');
        vp.className = 'voice-pill';
        vp.textContent = note.duration ? `Голосовая · ${formatDuration(note.duration)}` : 'Голосовая';
        info.appendChild(vp);
      }

      if (note.source === 'Команда iPhone') {
        const src = document.createElement('span');
        src.className = 'note-source';
        src.textContent = 'iPhone';
        info.appendChild(src);
      }

      (note.tags || []).forEach((tag) => {
        const t = document.createElement('span');
        t.className = 'note-tag';
        t.textContent = `#${tag}`;
        info.appendChild(t);
      });

      const actions = document.createElement('div');
      actions.className = 'note-actions';

      const sharePayload = [note.title, note.text].filter(Boolean).join('\n\n') || (note.title || 'Голосовая заметка');

      const pinBtn = makeActionBtn(
        note.pinned ? 'Открепить' : 'Закрепить',
        `<svg width="14" height="14" viewBox="0 0 24 24" fill="${note.pinned ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1Z"/></svg>`,
        () => {
          note.pinned = !note.pinned;
          note.updatedAt = new Date().toISOString();
          persistNotes();
          renderNotes();
        },
        note.pinned ? 'is-active' : ''
      );

      const copyBtn = makeActionBtn(
        'Копировать',
        `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
        () => copyText(sharePayload, 'Скопировано')
      );

      const delBtn = makeActionBtn(
        'Удалить',
        `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`,
        () => deleteNote(note),
        'danger'
      );

      actions.append(pinBtn, copyBtn, delBtn);

      if (navigator.share) {
        const shareBtn = makeActionBtn(
          'Поделиться',
          `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>`,
          () => navigator.share({ title: note.title || undefined, text: sharePayload }).catch(() => {})
        );
        actions.insertBefore(shareBtn, delBtn);
      }

      meta.append(info, actions);
      card.appendChild(meta);
      notesListEl.appendChild(card);
    });
  }

  async function attachAudioPlayer(id, container) {
    let url = audioUrlCache.get(id);
    if (!url) {
      const blob = await getAudioClip(id);
      if (!blob) return;
      url = URL.createObjectURL(blob);
      audioUrlCache.set(id, url);
    }
    const audio = document.createElement('audio');
    audio.className = 'note-audio';
    audio.controls = true;
    audio.preload = 'metadata';
    audio.src = url;
    container.replaceWith(audio);
  }

  function makeActionBtn(label, svgHtml, onClick, extraClass = '') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `note-action-btn ${extraClass}`.trim();
    btn.setAttribute('aria-label', label);
    btn.title = label;
    btn.innerHTML = svgHtml;
    btn.addEventListener('click', onClick);
    return btn;
  }

  function deleteNote(note) {
    const idx = notes.findIndex((n) => n.id === note.id);
    if (idx === -1) return;
    lastDeletedNote = { note, idx };
    notes.splice(idx, 1);
    settings.syncTombstones[note.id] = new Date().toISOString();
    persistSettings();
    persistNotes();
    render();

    showToast('Заметка удалена', 'Вернуть', () => {
      if (!lastDeletedNote) return;
      delete settings.syncTombstones[lastDeletedNote.note.id];
      lastDeletedNote.note.updatedAt = new Date().toISOString();
      persistSettings();
      notes.splice(lastDeletedNote.idx, 0, lastDeletedNote.note);
      lastDeletedNote = null;
      persistNotes();
      render();
    });
  }

  function formatTime(iso) {
    const d = new Date(iso);
    const now = new Date();
    const isToday = d.toDateString() === now.toDateString();
    const hhmm = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    if (isToday) return `Сегодня, ${hhmm}`;
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (d.toDateString() === yesterday.toDateString()) return `Вчера, ${hhmm}`;
    return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }) + `, ${hhmm}`;
  }

  // Export / Import
  function exportMarkdown() {
    if (notes.length === 0) {
      showToast('Нет заметок для экспорта');
      return;
    }
    const lines = ['# Голос — заметки', ''];
    notes.forEach((n) => {
      const date = new Date(n.createdAt).toLocaleString('ru-RU');
      const tags = (n.tags || []).map((t) => `#${t}`).join(' ');
      const heading = n.title ? `${n.title} — ${date}` : date;
      lines.push(`## ${heading}${tags ? ` · ${tags}` : ''}`);
      lines.push('');
      lines.push(n.isVoiceOnly ? `*(Голосовая заметка${n.duration ? `, ${formatDuration(n.duration)}` : ''})*` : (n.text || ''));
      lines.push('');
    });
    downloadFile('golos-notes.md', lines.join('\n'), 'text/markdown;charset=utf-8');
    menuModal.hidden = true;
    showToast('Markdown экспортирован');
  }

  function exportJson() {
    const payload = JSON.stringify({ exportedAt: new Date().toISOString(), notes }, null, 2);
    downloadFile('golos-backup.json', payload, 'application/json;charset=utf-8');
    menuModal.hidden = true;
    showToast('Резервная копия скачана');
  }

  function importJson(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        const incoming = Array.isArray(parsed) ? parsed : parsed.notes;
        if (!Array.isArray(incoming)) throw new Error('bad format');
        const existingIds = new Set(notes.map((n) => n.id));
        let added = 0;
        incoming.forEach((n) => {
          if (n && (typeof n.text === 'string' || typeof n.title === 'string') && !existingIds.has(n.id)) {
            notes.push({ title: '', text: '', ...n, hasAudio: false });
            added++;
          }
        });
        notes.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        persistNotes();
        render();
        menuModal.hidden = true;
        showToast(`Импортировано: ${added}`);
      } catch (_) {
        showToast('Неверный формат файла .json');
      } finally {
        importJsonInput.value = '';
      }
    };
    reader.readAsText(file);
  }

  function downloadFile(filename, content, type) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function copyText(text, successMsg) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(successMsg);
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast(successMsg);
    }
  }

  function showToast(msg, actionLabel = null, onAction = null) {
    toastMessageEl.textContent = msg;
    if (actionLabel && onAction) {
      toastActionEl.textContent = actionLabel;
      toastActionEl.hidden = false;
      toastActionEl.onclick = () => {
        onAction();
        toastEl.hidden = true;
      };
    } else {
      toastActionEl.hidden = true;
      toastActionEl.onclick = null;
    }
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, actionLabel ? 5000 : 2600);
  }

  // Cloud Sync (Google Sheets via Apps Script Web App)
  function isSyncConfigured() {
    return Boolean(settings.syncUrl && settings.syncUrl.startsWith('https://') && settings.syncToken);
  }

  function generateSyncToken() {
    const bytes = new Uint8Array(18);
    if (window.crypto && window.crypto.getRandomValues) {
      window.crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  function scheduleSync() {
    if (!isSyncConfigured()) return;
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = setTimeout(() => {
      syncNow({ silent: true });
    }, 1200);
  }

  function updateSyncUI() {
    const configured = isSyncConfigured();
    syncDotEl.className = 'sync-dot';
    if (syncInFlight) {
      syncDotEl.classList.add('is-syncing');
      syncStatusTitleEl.textContent = 'Синхронизация…';
      syncStatusSubEl.textContent = 'Обмениваемся заметками с Google Таблицей.';
    } else if (!configured) {
      syncStatusTitleEl.textContent = 'Не подключено';
      syncStatusSubEl.textContent = 'Заметки пока хранятся только на этом устройстве.';
    } else if (syncLastError) {
      syncDotEl.classList.add('is-error');
      syncStatusTitleEl.textContent = 'Ошибка синхронизации';
      syncStatusSubEl.textContent = syncLastError;
    } else {
      syncDotEl.classList.add('is-ok');
      syncStatusTitleEl.textContent = 'Синхронизация включена';
      syncStatusSubEl.textContent = settings.lastSyncedAt
        ? `Обновлено: ${formatTime(settings.lastSyncedAt)}`
        : 'Готово к первой синхронизации.';
    }

    syncNowBtn.hidden = !configured || syncInFlight;
    disableSyncBtn.hidden = !configured;

    if (configured) {
      const base = getDefaultBaseUrl();
      const pair = `${base}?sync_url=${encodeURIComponent(settings.syncUrl)}&sync_token=${encodeURIComponent(settings.syncToken)}`;
      syncPairUrlEl.textContent = pair;
      syncPairBox.hidden = false;
    } else {
      syncPairBox.hidden = true;
    }
  }

  async function syncNow({ silent = false } = {}) {
    if (!isSyncConfigured() || syncInFlight) return;
    syncInFlight = true;
    syncLastError = '';
    updateSyncUI();

    try {
      const payloadNotes = notes.map((n) => ({
        id: n.id,
        title: n.title || '',
        text: n.text || '',
        tags: Array.isArray(n.tags) ? n.tags : [],
        pinned: Boolean(n.pinned),
        isVoiceOnly: Boolean(n.isVoiceOnly),
        duration: Number(n.duration || 0) || 0,
        source: n.source || null,
        createdAt: n.createdAt,
        updatedAt: n.updatedAt || n.createdAt,
        deleted: false
      }));

      // Include deleted tombstones so deletions propagate to other devices
      Object.entries(settings.syncTombstones || {}).forEach(([id, ts]) => {
        payloadNotes.push({
          id,
          title: '',
          text: '',
          tags: [],
          pinned: false,
          isVoiceOnly: false,
          duration: 0,
          source: null,
          createdAt: ts,
          updatedAt: ts,
          deleted: true
        });
      });

      const resp = await fetch(settings.syncUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ token: settings.syncToken, notes: payloadNotes })
      });

      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      if (!data || !data.ok) {
        throw new Error(data && data.error === 'unauthorized' ? 'Неверный секретный ключ' : ((data && data.error) || 'Ответ с ошибкой'));
      }

      // Preserve local audio flags (audio blobs stay on this device)
      const localAudioById = new Map();
      notes.forEach((n) => {
        if (n.hasAudio) localAudioById.set(n.id, true);
      });

      const serverNotes = Array.isArray(data.notes) ? data.notes : [];
      const nextTombstones = {};
      const nextNotes = [];

      serverNotes.forEach((sn) => {
        if (!sn || !sn.id) return;
        if (sn.deleted) {
          nextTombstones[sn.id] = sn.updatedAt || sn.createdAt || new Date().toISOString();
          return;
        }
        nextNotes.push({
          id: String(sn.id),
          title: String(sn.title || ''),
          text: String(sn.text || ''),
          tags: Array.isArray(sn.tags) ? sn.tags : [],
          pinned: Boolean(sn.pinned),
          isVoiceOnly: Boolean(sn.isVoiceOnly),
          duration: Number(sn.duration || 0) || 0,
          source: sn.source || null,
          createdAt: sn.createdAt || new Date().toISOString(),
          updatedAt: sn.updatedAt || sn.createdAt || new Date().toISOString(),
          hasAudio: Boolean(localAudioById.get(String(sn.id)))
        });
      });

      nextNotes.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      notes = nextNotes;
      settings.syncTombstones = nextTombstones;
      settings.lastSyncedAt = data.syncedAt || new Date().toISOString();
      persistSettings();
      persistNotes(true);
      render();
      if (!silent) showToast(`Синхронизировано заметок: ${notes.length}`);
    } catch (err) {
      syncLastError = err && err.message ? err.message : 'Нет связи с Google Таблицей';
      if (!silent) showToast(`Ошибка: ${syncLastError}`);
    } finally {
      syncInFlight = false;
      updateSyncUI();
    }
  }

  function buildAppsScriptCode(token) {
    return `const SHEET_NAME = 'Notes';
const SYNC_TOKEN = ${JSON.stringify(token)};
const HEADERS = ['id','title','text','tags','pinned','isVoiceOnly','duration','source','createdAt','updatedAt','deleted'];

function getSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME) || ss.insertSheet(SHEET_NAME);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}
function jsonResponse_(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
}
function safeCell_(val) {
  const s = String(val || '');
  return /^[=+\\-@]/.test(s) ? "'" + s : s;
}
function readAllNotes_(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];
  return sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getValues().map((r) => {
    const id = String(r[0] || '').trim();
    if (!id) return null;
    let tags = [];
    if (r[3]) { try { const p = JSON.parse(String(r[3])); tags = Array.isArray(p) ? p : []; } catch (_) { tags = String(r[3]).split(',').map((t) => t.trim()).filter(Boolean); } }
    return {
      id, title: String(r[1] || ''), text: String(r[2] || ''), tags,
      pinned: r[4] === true || String(r[4]).toLowerCase() === 'true',
      isVoiceOnly: r[5] === true || String(r[5]).toLowerCase() === 'true',
      duration: Number(r[6] || 0) || 0, source: r[7] ? String(r[7]) : null,
      createdAt: r[8] ? new Date(r[8]).toISOString() : new Date().toISOString(),
      updatedAt: r[9] ? new Date(r[9]).toISOString() : (r[8] ? new Date(r[8]).toISOString() : new Date().toISOString()),
      deleted: r[10] === true || String(r[10]).toLowerCase() === 'true'
    };
  }).filter(Boolean);
}
function writeAllNotes_(sheet, notes) {
  const lastRow = sheet.getLastRow();
  if (lastRow > 1) sheet.getRange(2, 1, lastRow - 1, HEADERS.length).clearContent();
  if (!notes.length) return;
  const rows = notes.map((n) => [
    String(n.id), safeCell_(n.title), safeCell_(n.text),
    JSON.stringify(Array.isArray(n.tags) ? n.tags : []),
    Boolean(n.pinned), Boolean(n.isVoiceOnly), Number(n.duration || 0) || 0,
    n.source ? safeCell_(n.source) : '',
    String(n.createdAt || new Date().toISOString()),
    String(n.updatedAt || n.createdAt || new Date().toISOString()),
    Boolean(n.deleted)
  ]);
  sheet.getRange(2, 1, rows.length, HEADERS.length).setValues(rows);
}
function mergeNotes_(serverNotes, clientNotes) {
  const map = {};
  const put = (n) => {
    if (!n || !n.id) return;
    const id = String(n.id), prev = map[id];
    const tIn = Date.parse(n.updatedAt || n.createdAt || 0) || 0;
    const tPrev = prev ? (Date.parse(prev.updatedAt || prev.createdAt || 0) || 0) : -1;
    if (!prev || tIn >= tPrev) map[id] = {
      id, title: String(n.title || ''), text: String(n.text || ''),
      tags: Array.isArray(n.tags) ? n.tags : [], pinned: Boolean(n.pinned),
      isVoiceOnly: Boolean(n.isVoiceOnly), duration: Number(n.duration || 0) || 0,
      source: n.source ? String(n.source) : null,
      createdAt: String(n.createdAt || new Date().toISOString()),
      updatedAt: String(n.updatedAt || n.createdAt || new Date().toISOString()),
      deleted: Boolean(n.deleted)
    };
  };
  serverNotes.forEach(put); clientNotes.forEach(put);
  return Object.values(map).sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
}
function doGet(e) {
  if (((e && e.parameter && e.parameter.token) || '') !== SYNC_TOKEN) return jsonResponse_({ ok: false, error: 'unauthorized' });
  return jsonResponse_({ ok: true, notes: readAllNotes_(getSheet_()), syncedAt: new Date().toISOString() });
}
function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (body.token !== SYNC_TOKEN) return jsonResponse_({ ok: false, error: 'unauthorized' });
    const sheet = getSheet_();
    const merged = mergeNotes_(readAllNotes_(sheet), Array.isArray(body.notes) ? body.notes : []);
    writeAllNotes_(sheet, merged);
    return jsonResponse_({ ok: true, notes: merged, syncedAt: new Date().toISOString() });
  } catch (err) { return jsonResponse_({ ok: false, error: String(err) }); }
  finally { lock.releaseLock(); }
}`;
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }
})();
