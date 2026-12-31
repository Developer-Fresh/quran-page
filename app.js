/* ==========================================================================
   Quran Page — Page-wise Arabic + Spoken English Translation Player
   Data:
     - Mushaf pages, Uthmani words, line numbers, Sahih International text:
       https://api.quran.com/api/v4
     - Arabic gapless audio + exact word-by-word millisecond timestamps:
       https://api.quran.com/api/v4/chapter_recitations/{reciterId}/{surah}?segments=true
     - Spoken English translation (Sahih International, Ibrahim Walk):
       https://everyayah.com/data/English/Sahih_Intnl_Ibrahim_Walk_192kbps/{SSS}{AAA}.mp3
   ========================================================================== */

(() => {
  'use strict';

  const API_BASE = 'https://api.quran.com/api/v4';
  const ENGLISH_AUDIO_BASE =
    'https://everyayah.com/data/English/Sahih_Intnl_Ibrahim_Walk_192kbps';
  const FALLBACK_ALAFASY_BASE = 'https://everyayah.com/data/Alafasy_128kbps';
  const SAHIH_TRANSLATION_ID = 20;
  const TOTAL_PAGES = 604;
  const STORAGE_KEY = 'quranPageApp.v1';

  const RECITERS = {
    7: { name: 'Mishary Alafasy', label: 'Mishary Alafasy + Ibrahim Walk (Sahih Intl)', hasEveryAyahFallback: true },
    2: { name: 'AbdulBaset AbdulSamad', label: 'AbdulBaset + Ibrahim Walk (Sahih Intl)', hasEveryAyahFallback: false },
    6: { name: 'Mahmoud Al-Husary', label: 'Al-Husary + Ibrahim Walk (Sahih Intl)', hasEveryAyahFallback: false },
    3: { name: 'Abdur-Rahman as-Sudais', label: 'As-Sudais + Ibrahim Walk (Sahih Intl)', hasEveryAyahFallback: false },
    9: { name: 'Siddiq al-Minshawi', label: 'Al-Minshawi + Ibrahim Walk (Sahih Intl)', hasEveryAyahFallback: false },
  };

  // Standard Madani Mushaf Juz starting pages (1..30)
  const JUZ_START_PAGES = [
    1, 22, 42, 62, 82, 102, 121, 142, 162, 182,
    201, 222, 242, 262, 282, 302, 322, 342, 362, 382,
    402, 422, 442, 462, 482, 502, 522, 542, 562, 582,
  ];

  const SPEEDS = [0.75, 1, 1.25, 1.5];

  const BISMILLAH_TEXT = 'بِسْمِ ٱللَّهِ ٱلرَّحْمَـٰنِ ٱلرَّحِيمِ';

  // ---- Persistent Settings & Progress ----
  const defaultState = {
    currentPage: 1,
    view: 'translation', // 'translation' | 'mushaf'
    mode: 'both', // 'both' | 'arabic' | 'english'
    reciterId: 7,
    theme: 'light',
    arabicSize: 34,
    englishSize: 16,
    speed: 1,
    loopPage: false,
    autoNextPage: true,
    prefsVersion: 2,
    wordTooltip: true,
    autoScroll: true,
    completedPages: [], // array of page numbers
    completedDates: {}, // { [YYYY-MM-DD]: count }
    downloadedJuz: [], // array of Juz numbers (1..30) saved offline
  };

  function loadPersisted() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...defaultState };
      const parsed = JSON.parse(raw);
      const merged = {
        ...defaultState,
        ...parsed,
        completedPages: Array.isArray(parsed.completedPages) ? parsed.completedPages : [],
        downloadedJuz: Array.isArray(parsed.downloadedJuz) ? parsed.downloadedJuz : [],
        completedDates: parsed.completedDates && typeof parsed.completedDates === 'object'
          ? parsed.completedDates
          : {},
      };
      // One-time upgrade: enable 5s continuous auto-advance by default for v2
      if (!parsed.prefsVersion || parsed.prefsVersion < 2) {
        merged.autoNextPage = true;
        merged.prefsVersion = 2;
      }
      return merged;
    } catch {
      return { ...defaultState };
    }
  }

  function savePersisted() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore storage quota errors
    }
  }

  const prefs = loadPersisted();

  // ---- Runtime Caches & State ----
  const chaptersCache = new Map(); // chapterId -> chapter meta
  const pageCache = new Map(); // pageNum -> array of verses
  const chapterAudioCache = new Map(); // `${reciterId}:${chapterId}` -> { audio_url, timingsByKey }

  let currentVerses = [];
  let pageLoadToken = 0;

  // Playback engine state
  const arabicAudio = new Audio();
  arabicAudio.preload = 'auto';
  const englishAudio = new Audio();
  englishAudio.preload = 'auto';
  const prefetchAudio = new Audio();
  prefetchAudio.preload = 'auto';

  let loadedArabicChapterKey = null; // `${reciterId}:${chapterId}`
  let loadedArabicUsingFallback = false;

  const playback = {
    isPlaying: false,
    verseIndex: 0,
    phase: 'idle', // 'idle' | 'arabic' | 'english'
    activeWordPos: null,
    seekSettling: false,
    rafId: null,
    playToken: 0,
  };

  // ---- DOM Elements ----
  const el = {
    pageMeta: document.getElementById('pageMeta'),
    prevPageBtn: document.getElementById('prevPageBtn'),
    nextPageBtn: document.getElementById('nextPageBtn'),
    pageJumpForm: document.getElementById('pageJumpForm'),
    pageInput: document.getElementById('pageInput'),
    viewBtns: document.querySelectorAll('.view-switch-btn'),
    progressBtn: document.getElementById('progressBtn'),
    settingsBtn: document.getElementById('settingsBtn'),
    sidebarToggleBtn: document.getElementById('sidebarToggleBtn'),
    navDrawer: document.getElementById('navDrawer'),
    navDrawerBackdrop: document.getElementById('navDrawerBackdrop'),
    closeDrawerBtn: document.getElementById('closeDrawerBtn'),
    drawerCurrentLabel: document.getElementById('drawerCurrentLabel'),
    drawerTabs: document.querySelectorAll('.drawer-tab'),
    drawerNextUnreadBtn: document.getElementById('drawerNextUnreadBtn'),
    drawerSearchWrap: document.getElementById('drawerSearchWrap'),
    drawerSearchInput: document.getElementById('drawerSearchInput'),
    drawerContent: document.getElementById('drawerContent'),
    dailyStatsLabel: document.getElementById('dailyStatsLabel'),
    miniProgressFill: document.getElementById('miniProgressFill'),
    activePairLabel: document.getElementById('activePairLabel'),
    statusBanner: document.getElementById('statusBanner'),
    readerContainer: document.getElementById('readerContainer'),
    pageFooterNav: document.getElementById('pageFooterNav'),
    footerPrevBtn: document.getElementById('footerPrevBtn'),
    footerNextBtn: document.getElementById('footerNextBtn'),
    markCompleteBtn: document.getElementById('markCompleteBtn'),
    markCompleteLabel: document.getElementById('markCompleteLabel'),
    mushafSubtitle: document.getElementById('mushafSubtitle'),
    subtitlePhaseBadge: document.getElementById('subtitlePhaseBadge'),
    subtitleVerseKey: document.getElementById('subtitleVerseKey'),
    subtitleEnglishText: document.getElementById('subtitleEnglishText'),
    countdownBanner: document.getElementById('countdownBanner'),
    countdownRingFg: document.getElementById('countdownRingFg'),
    countdownNum: document.getElementById('countdownNum'),
    countdownTitle: document.getElementById('countdownTitle'),
    countdownSub: document.getElementById('countdownSub'),
    countdownCancelBtn: document.getElementById('countdownCancelBtn'),
    playerProgressFill: document.getElementById('playerProgressFill'),
    phaseBadge: document.getElementById('phaseBadge'),
    nowPlayingTitle: document.getElementById('nowPlayingTitle'),
    nowPlayingSub: document.getElementById('nowPlayingSub'),
    prevVerseBtn: document.getElementById('prevVerseBtn'),
    playPauseBtn: document.getElementById('playPauseBtn'),
    nextVerseBtn: document.getElementById('nextVerseBtn'),
    repeatPageBtn: document.getElementById('repeatPageBtn'),
    modeBtns: document.querySelectorAll('.mode-btn'),
    speedBtn: document.getElementById('speedBtn'),
    stopBtn: document.getElementById('stopBtn'),
    settingsModal: document.getElementById('settingsModal'),
    progressModal: document.getElementById('progressModal'),
    reciterSelect: document.getElementById('reciterSelect'),
    themeBtns: document.querySelectorAll('[data-theme-choice]'),
    arabicSizeRange: document.getElementById('arabicSizeRange'),
    arabicSizeValue: document.getElementById('arabicSizeValue'),
    englishSizeRange: document.getElementById('englishSizeRange'),
    englishSizeValue: document.getElementById('englishSizeValue'),
    autoNextPageToggle: document.getElementById('autoNextPageToggle'),
    wordTooltipToggle: document.getElementById('wordTooltipToggle'),
    autoScrollToggle: document.getElementById('autoScrollToggle'),
    offlineStorageInfo: document.getElementById('offlineStorageInfo'),
    clearOfflineBtn: document.getElementById('clearOfflineBtn'),
    downloadCurrentJuzBtn: document.getElementById('downloadCurrentJuzBtn'),
    downloadAllJuzBtn: document.getElementById('downloadAllJuzBtn'),
    offlineProgressWrap: document.getElementById('offlineProgressWrap'),
    offlineProgressFill: document.getElementById('offlineProgressFill'),
    offlineProgressText: document.getElementById('offlineProgressText'),
    cancelOfflineBtn: document.getElementById('cancelOfflineBtn'),
    statCompleted: document.getElementById('statCompleted'),
    statRemaining: document.getElementById('statRemaining'),
    statStreak: document.getElementById('statStreak'),
    jumpNextUnreadBtn: document.getElementById('jumpNextUnreadBtn'),
    resetProgressBtn: document.getElementById('resetProgressBtn'),
    juzList: document.getElementById('juzList'),
    toast: document.getElementById('toast'),
    wordTooltip: document.getElementById('wordTooltip'),
  };

  // ---- Helpers ----
  function pad3(n) {
    return String(n).padStart(3, '0');
  }

  function parseVerseKey(key) {
    const [s, a] = key.split(':').map(Number);
    return { surah: s, ayah: a };
  }

  function everyAyahFileName(verseKey) {
    const { surah, ayah } = parseVerseKey(verseKey);
    return `${pad3(surah)}${pad3(ayah)}.mp3`;
  }

  function englishAudioUrl(verseKey) {
    return `${ENGLISH_AUDIO_BASE}/${everyAyahFileName(verseKey)}`;
  }

  function fallbackArabicAudioUrl(verseKey) {
    return `${FALLBACK_ALAFASY_BASE}/${everyAyahFileName(verseKey)}`;
  }

  function sanitizeTranslationHtml(rawHtml) {
    if (!rawHtml) return '';
    // Keep only safe <sup> footnote indicators, strip all other tags cleanly
    const temp = document.createElement('div');
    temp.innerHTML = rawHtml;
    const out = document.createElement('span');
    temp.childNodes.forEach((node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        out.appendChild(document.createTextNode(node.textContent));
      } else if (node.nodeType === Node.ELEMENT_NODE && node.tagName === 'SUP') {
        const sup = document.createElement('sup');
        sup.textContent = node.textContent;
        out.appendChild(sup);
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        out.appendChild(document.createTextNode(node.textContent));
      }
    });
    return out.innerHTML;
  }

  function getPlainTranslation(rawHtml) {
    if (!rawHtml) return '';
    const temp = document.createElement('div');
    temp.innerHTML = rawHtml;
    temp.querySelectorAll('sup').forEach((s) => s.remove());
    return temp.textContent.replace(/\s+/g, ' ').trim();
  }

  function todayKey() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function computeStreak() {
    const dates = prefs.completedDates;
    let streak = 0;
    const cursor = new Date();
    // Allow streak to stay alive if user hasn't finished today yet
    const fmt = (dt) =>
      `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    if (!dates[fmt(cursor)]) {
      cursor.setDate(cursor.getDate() - 1);
    }
    while (dates[fmt(cursor)]) {
      streak += 1;
      cursor.setDate(cursor.getDate() - 1);
    }
    return streak;
  }

  let toastTimer = null;
  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.toast.hidden = true;
    }, 2800);
  }

  function showError(msg) {
    if (!msg) {
      el.statusBanner.hidden = true;
      el.statusBanner.textContent = '';
      return;
    }
    el.statusBanner.textContent = msg;
    el.statusBanner.hidden = false;
  }

  function applyPrefsToDOM() {
    document.documentElement.setAttribute('data-theme', prefs.theme);
    document.documentElement.style.setProperty('--arabic-size', `${prefs.arabicSize}px`);
    document.documentElement.style.setProperty('--english-size', `${prefs.englishSize}px`);

    el.arabicSizeRange.value = prefs.arabicSize;
    el.arabicSizeValue.textContent = `${prefs.arabicSize}px`;
    el.englishSizeRange.value = prefs.englishSize;
    el.englishSizeValue.textContent = `${prefs.englishSize}px`;
    el.reciterSelect.value = String(prefs.reciterId);
    el.speedBtn.textContent = `${prefs.speed}×`;
    el.repeatPageBtn.classList.toggle('is-active', prefs.loopPage);
    el.repeatPageBtn.setAttribute('aria-pressed', String(prefs.loopPage));
    el.autoNextPageToggle.checked = prefs.autoNextPage;
    el.wordTooltipToggle.checked = prefs.wordTooltip;
    el.autoScrollToggle.checked = prefs.autoScroll;

    el.viewBtns.forEach((b) =>
      b.classList.toggle('is-active', b.dataset.view === prefs.view)
    );
    el.modeBtns.forEach((b) =>
      b.classList.toggle('is-active', b.dataset.mode === prefs.mode)
    );
    el.themeBtns.forEach((b) =>
      b.classList.toggle('is-active', b.dataset.themeChoice === prefs.theme)
    );

    const rec = RECITERS[prefs.reciterId] || RECITERS[7];
    el.activePairLabel.textContent = rec.label;

    arabicAudio.playbackRate = prefs.speed;
    englishAudio.playbackRate = prefs.speed;

    updateProgressUI();
  }

  function updateProgressUI() {
    const completedSet = new Set(prefs.completedPages);
    const count = completedSet.size;
    el.dailyStatsLabel.textContent = `${count} / ${TOTAL_PAGES} pages completed`;
    el.miniProgressFill.style.width = `${Math.min(100, (count / TOTAL_PAGES) * 100)}%`;

    const isDone = completedSet.has(prefs.currentPage);
    el.markCompleteBtn.classList.toggle('is-done', isDone);
    el.markCompleteLabel.textContent = isDone
      ? `Page ${prefs.currentPage} Completed`
      : `Mark Page ${prefs.currentPage} Complete`;
  }

  // ---- API Fetchers ----
  async function ensureChaptersLoaded() {
    if (chaptersCache.size > 0) return;
    const res = await fetch(`${API_BASE}/chapters?language=en`);
    if (!res.ok) throw new Error('Could not load Surah list from Quran.com API.');
    const data = await res.json();
    (data.chapters || []).forEach((ch) => chaptersCache.set(ch.id, ch));
  }

  async function fetchPageVerses(pageNum) {
    if (pageCache.has(pageNum)) return pageCache.get(pageNum);
    const url =
      `${API_BASE}/verses/by_page/${pageNum}` +
      `?words=true&translations=${SAHIH_TRANSLATION_ID}&per_page=50` +
      `&word_fields=text_uthmani,line_number,position`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Could not load Page ${pageNum} from Quran.com API.`);
    const data = await res.json();
    const verses = data.verses || [];
    pageCache.set(pageNum, verses);
    return verses;
  }

  async function fetchChapterAudioData(reciterId, chapterId) {
    const key = `${reciterId}:${chapterId}`;
    if (chapterAudioCache.has(key)) return chapterAudioCache.get(key);
    const res = await fetch(
      `${API_BASE}/chapter_recitations/${reciterId}/${chapterId}?segments=true`
    );
    if (!res.ok) throw new Error(`Could not load audio timing for Surah ${chapterId}.`);
    const data = await res.json();
    const audioFile = data.audio_file || {};
    const timingsByKey = new Map();
    (audioFile.timestamps || []).forEach((t) => {
      timingsByKey.set(t.verse_key, {
        from: t.timestamp_from,
        to: t.timestamp_to,
        duration: t.duration,
        segments: Array.isArray(t.segments) ? t.segments : [],
      });
    });
    const entry = {
      audioUrl: audioFile.audio_url,
      timingsByKey,
    };
    chapterAudioCache.set(key, entry);
    return entry;
  }

  // ---- Page Loading & Rendering ----
  function getInitialPage() {
    const hash = window.location.hash || '';
    const match = hash.match(/page=(\d{1,3})/);
    if (match) {
      const p = Number(match[1]);
      if (p >= 1 && p <= TOTAL_PAGES) return p;
    }
    return prefs.currentPage >= 1 && prefs.currentPage <= TOTAL_PAGES
      ? prefs.currentPage
      : 1;
  }

  async function goToPage(pageNum, { autoPlay = false } = {}) {
    const target = Math.max(1, Math.min(TOTAL_PAGES, Math.round(Number(pageNum) || 1)));
    const token = ++pageLoadToken;

    stopPlayback({ resetIndex: true, silent: true });
    showError('');

    prefs.currentPage = target;
    savePersisted();
    window.history.replaceState(null, '', `#page=${target}`);

    el.pageInput.value = target;
    el.prevPageBtn.disabled = target <= 1;
    el.footerPrevBtn.disabled = target <= 1;
    el.nextPageBtn.disabled = target >= TOTAL_PAGES;
    el.footerNextBtn.disabled = target >= TOTAL_PAGES;
    el.pageFooterNav.hidden = true;
    el.readerContainer.innerHTML = `
      <div class="loading-state">
        <div class="spinner" aria-hidden="true"></div>
        <p>Loading Page ${target}…</p>
      </div>
    `;
    updateProgressUI();

    try {
      await ensureChaptersLoaded();
      const verses = await fetchPageVerses(target);
      if (token !== pageLoadToken) return;

      currentVerses = verses;
      updateHeaderMeta();
      renderCurrentPage();
      el.pageFooterNav.hidden = false;
      updatePlayerInfo(0, 'idle');
      window.scrollTo({ top: 0, behavior: 'smooth' });

      // Preload audio timing data for every Surah on this page in the background
      const chapterIds = [...new Set(verses.map((v) => parseVerseKey(v.verse_key).surah))];
      chapterIds.forEach((cid) => {
        fetchChapterAudioData(prefs.reciterId, cid).catch(() => {});
      });

      // Prefetch first English audio clip for instant playback
      if (verses[0]) {
        prefetchAudio.src = englishAudioUrl(verses[0].verse_key);
      }

      if (autoPlay) {
        startPlayback(0);
      }
    } catch (err) {
      if (token !== pageLoadToken) return;
      el.readerContainer.innerHTML = '';
      showError(
        err.message ||
          'Unable to load Quran data right now. Please check your internet connection and refresh.'
      );
    }
  }

  function updateHeaderMeta() {
    if (!currentVerses.length) return;
    const first = currentVerses[0];
    const juz = first.juz_number;
    const surahIds = [...new Set(currentVerses.map((v) => parseVerseKey(v.verse_key).surah))];
    const surahNames = surahIds
      .map((id) => chaptersCache.get(id)?.name_simple || `Surah ${id}`)
      .join(' · ');
    el.pageMeta.textContent = `Juz ${juz} · ${surahNames}`;
  }

  function buildSurahBanner(chapterId) {
    const ch = chaptersCache.get(chapterId);
    const wrap = document.createElement('div');
    wrap.className = 'surah-banner';

    const left = document.createElement('div');
    left.className = 'surah-banner-left';

    const badge = document.createElement('span');
    badge.className = 'surah-num-badge';
    badge.textContent = chapterId;

    const info = document.createElement('div');
    const en = document.createElement('div');
    en.className = 'surah-name-en';
    en.textContent = ch ? ch.name_simple : `Surah ${chapterId}`;
    const sub = document.createElement('div');
    sub.className = 'surah-name-sub';
    sub.textContent = ch
      ? `${ch.translated_name?.name || ''} · ${ch.verses_count} verses`
      : '';
    info.append(en, sub);
    left.append(badge, info);

    const ar = document.createElement('div');
    ar.className = 'surah-name-ar';
    ar.textContent = ch ? `سورة ${ch.name_arabic}` : '';

    wrap.append(left, ar);
    return wrap;
  }

  function createWordSpan(word, verseIndex) {
    const span = document.createElement('span');
    if (word.char_type_name === 'end') {
      span.className = 'w-end';
      span.textContent = ` \uFD3F${word.text_uthmani}\uFD3E`;
      return span;
    }

    span.className = 'w';
    span.dataset.vIdx = verseIndex;
    span.dataset.wPos = word.position;
    span.textContent = word.text_uthmani;

    span.addEventListener('click', () => {
      startPlayback(verseIndex);
    });

    span.addEventListener('mouseenter', (ev) => {
      if (!prefs.wordTooltip) return;
      const tr = word.translation?.text;
      const tl = word.transliteration?.text;
      if (!tr && !tl) return;
      el.wordTooltip.innerHTML = '';
      if (tr) {
        const t = document.createElement('span');
        t.textContent = tr;
        el.wordTooltip.appendChild(t);
      }
      if (tl) {
        const s = document.createElement('span');
        s.className = 'tt-translit';
        s.textContent = tl;
        el.wordTooltip.appendChild(s);
      }
      el.wordTooltip.hidden = false;
      positionTooltip(ev.currentTarget);
    });

    span.addEventListener('mouseleave', () => {
      el.wordTooltip.hidden = true;
    });

    return span;
  }

  function positionTooltip(target) {
    const rect = target.getBoundingClientRect();
    const ttRect = el.wordTooltip.getBoundingClientRect();
    const left = Math.max(
      8,
      Math.min(window.innerWidth - ttRect.width - 8, rect.left + rect.width / 2 - ttRect.width / 2)
    );
    const top = Math.max(8, rect.top - ttRect.height - 8);
    el.wordTooltip.style.left = `${left}px`;
    el.wordTooltip.style.top = `${top}px`;
  }

  function setMushafSubtitleVisible(visible) {
    el.mushafSubtitle.hidden = !visible;
    document.body.classList.toggle('has-mushaf-subtitle', visible);
  }

  function renderCurrentPage() {
    el.readerContainer.innerHTML = '';
    setMushafSubtitleVisible(false);

    if (!currentVerses.length) return;

    if (prefs.view === 'mushaf') {
      renderMushafView();
    } else {
      renderTranslationView();
    }

    // Re-apply active highlight if playing or paused mid-page
    if (playback.phase !== 'idle') {
      applyVerseHighlight(playback.verseIndex, playback.phase, { scroll: false });
      applyWordHighlight(playback.verseIndex, playback.activeWordPos);
    }
  }

  function renderTranslationView() {
    const frag = document.createDocumentFragment();
    currentVerses.forEach((verse, idx) => {
      const { surah, ayah } = parseVerseKey(verse.verse_key);
      if (ayah === 1) {
        frag.appendChild(buildSurahBanner(surah));
        if (surah !== 1 && surah !== 9) {
          const bis = document.createElement('div');
          bis.className = 'bismillah';
          bis.textContent = BISMILLAH_TEXT;
          frag.appendChild(bis);
        }
      }

      const card = document.createElement('article');
      card.className = 'verse-card';
      card.dataset.vIdx = idx;

      const topRow = document.createElement('div');
      topRow.className = 'verse-top-row';

      const keyGroup = document.createElement('div');
      keyGroup.className = 'verse-key-group';
      const badge = document.createElement('span');
      badge.className = 'verse-key-badge';
      badge.textContent = verse.verse_key;
      keyGroup.appendChild(badge);

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'verse-play-btn';
      playBtn.innerHTML = '▶ <span>Play from here</span>';
      playBtn.addEventListener('click', () => startPlayback(idx));

      topRow.append(keyGroup, playBtn);

      const ar = document.createElement('div');
      ar.className = 'verse-arabic';
      (verse.words || []).forEach((word, wIdx) => {
        if (wIdx > 0 && word.char_type_name !== 'end') {
          ar.appendChild(document.createTextNode(' '));
        }
        ar.appendChild(createWordSpan(word, idx));
      });

      const en = document.createElement('div');
      en.className = 'verse-english';
      const trHtml = verse.translations?.[0]?.text || '';
      en.innerHTML = sanitizeTranslationHtml(trHtml);

      card.append(topRow, ar, en);
      frag.appendChild(card);
    });

    el.readerContainer.appendChild(frag);
  }

  function renderMushafView() {
    const sheet = document.createElement('div');
    sheet.className = 'mushaf-sheet';
    const frame = document.createElement('div');
    frame.className = 'mushaf-page-frame';

    // Group words into exact Madani Mushaf lines (1..15)
    // Track line headers when a Surah starts on the page
    const lineBuckets = new Map();
    const surahStartsBeforeLine = new Map();

    currentVerses.forEach((verse, vIdx) => {
      const { surah, ayah } = parseVerseKey(verse.verse_key);
      const words = verse.words || [];
      if (ayah === 1 && words.length > 0) {
        const firstLine = words[0].line_number || 1;
        surahStartsBeforeLine.set(firstLine, surah);
      }
      words.forEach((word) => {
        const ln = word.line_number || 1;
        if (!lineBuckets.has(ln)) lineBuckets.set(ln, []);
        lineBuckets.get(ln).push({ word, vIdx });
      });
    });

    const sortedLines = [...lineBuckets.keys()].sort((a, b) => a - b);
    sortedLines.forEach((ln) => {
      if (surahStartsBeforeLine.has(ln)) {
        const surahId = surahStartsBeforeLine.get(ln);
        frame.appendChild(buildSurahBanner(surahId));
        if (surahId !== 1 && surahId !== 9) {
          const bis = document.createElement('div');
          bis.className = 'bismillah';
          bis.textContent = BISMILLAH_TEXT;
          frame.appendChild(bis);
        }
      }

      const lineP = document.createElement('p');
      lineP.className = 'mushaf-line';
      const items = lineBuckets.get(ln);

      let activeSpan = null;
      let lastVIdx = -1;
      items.forEach(({ word, vIdx }, i) => {
        if (vIdx !== lastVIdx) {
          activeSpan = document.createElement('span');
          activeSpan.className = 'mushaf-verse-span';
          activeSpan.dataset.vIdx = vIdx;
          if (i > 0) lineP.appendChild(document.createTextNode(' '));
          lineP.appendChild(activeSpan);
          lastVIdx = vIdx;
        } else if (word.char_type_name !== 'end') {
          activeSpan.appendChild(document.createTextNode(' '));
        }
        activeSpan.appendChild(createWordSpan(word, vIdx));
      });

      frame.appendChild(lineP);
    });

    const num = document.createElement('div');
    num.className = 'mushaf-page-num';
    num.textContent = `${prefs.currentPage}`;
    frame.appendChild(num);

    sheet.appendChild(frame);
    el.readerContainer.appendChild(sheet);
  }

  // ---- Highlighting & UI Sync ----
  function clearHighlights() {
    el.readerContainer
      .querySelectorAll('.is-active, .is-active-arabic, .is-active-english, .is-word-active')
      .forEach((n) => {
        n.classList.remove('is-active', 'is-active-arabic', 'is-active-english', 'is-word-active');
      });
  }

  function applyVerseHighlight(vIdx, phase, { scroll = true } = {}) {
    el.readerContainer
      .querySelectorAll('.is-active, .is-active-arabic, .is-active-english')
      .forEach((n) => n.classList.remove('is-active', 'is-active-arabic', 'is-active-english'));

    if (vIdx == null || vIdx < 0 || vIdx >= currentVerses.length) return;

    const nodes = el.readerContainer.querySelectorAll(`[data-v-idx="${vIdx}"]`);
    let scrollTarget = null;
    nodes.forEach((node) => {
      if (node.classList.contains('verse-card') || node.classList.contains('mushaf-verse-span')) {
        node.classList.add('is-active');
        if (phase === 'arabic') node.classList.add('is-active-arabic');
        if (phase === 'english') node.classList.add('is-active-english');
        if (!scrollTarget) scrollTarget = node;
      }
    });

    if (scroll && prefs.autoScroll && scrollTarget) {
      const rect = scrollTarget.getBoundingClientRect();
      const topBound = 84;
      const bottomBound = window.innerHeight - 135;
      if (rect.top < topBound || rect.bottom > bottomBound) {
        scrollTarget.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }

    // Update Mushaf floating English subtitle card
    if (prefs.view === 'mushaf' && phase !== 'idle') {
      const verse = currentVerses[vIdx];
      el.subtitleVerseKey.textContent = verse.verse_key;
      el.subtitleEnglishText.textContent = getPlainTranslation(
        verse.translations?.[0]?.text || ''
      );
      el.subtitlePhaseBadge.textContent = phase === 'arabic' ? 'ARABIC' : 'ENGLISH';
      el.subtitlePhaseBadge.className = `phase-badge ${phase === 'arabic' ? 'is-arabic' : 'is-english'}`;
      setMushafSubtitleVisible(true);
    } else {
      setMushafSubtitleVisible(false);
    }
  }

  function applyWordHighlight(vIdx, wordPos) {
    el.readerContainer
      .querySelectorAll('.is-word-active')
      .forEach((n) => n.classList.remove('is-word-active'));

    if (wordPos == null || vIdx == null) return;
    const wordEl = el.readerContainer.querySelector(
      `.w[data-v-idx="${vIdx}"][data-w-pos="${wordPos}"]`
    );
    if (wordEl) {
      wordEl.classList.add('is-word-active');
    }
  }

  function updatePlayerInfo(vIdx, phase) {
    const verse = currentVerses[vIdx];
    const { surah } = verse ? parseVerseKey(verse.verse_key) : { surah: 1 };
    const chName = chaptersCache.get(surah)?.name_simple || '';

    el.nowPlayingTitle.textContent = verse
      ? `Verse ${verse.verse_key} · ${chName}`
      : `Page ${prefs.currentPage}`;

    if (phase === 'arabic') {
      const rec = RECITERS[prefs.reciterId] || RECITERS[7];
      el.phaseBadge.textContent = 'ARABIC';
      el.phaseBadge.className = 'phase-badge is-arabic';
      el.nowPlayingSub.textContent = rec.name;
    } else if (phase === 'english') {
      el.phaseBadge.textContent = 'ENGLISH';
      el.phaseBadge.className = 'phase-badge is-english';
      el.nowPlayingSub.textContent = 'Ibrahim Walk · Sahih International';
    } else {
      el.phaseBadge.textContent = 'READY';
      el.phaseBadge.className = 'phase-badge is-idle';
      const label =
        prefs.mode === 'both'
          ? 'Arabic → English'
          : prefs.mode === 'arabic'
          ? 'Arabic only'
          : 'English only';
      el.nowPlayingSub.textContent = `Page ${prefs.currentPage} · ${label}`;
    }

    const iconPlay = el.playPauseBtn.querySelector('.icon-play');
    const iconPause = el.playPauseBtn.querySelector('.icon-pause');
    if (playback.isPlaying) {
      iconPlay.setAttribute('hidden', '');
      iconPause.removeAttribute('hidden');
    } else {
      iconPlay.removeAttribute('hidden');
      iconPause.setAttribute('hidden', '');
    }
    el.playPauseBtn.setAttribute('aria-label', playback.isPlaying ? 'Pause' : 'Play');
  }

  // ---- Audio Playback Engine ----
  function cancelRaf() {
    if (playback.rafId != null) {
      cancelAnimationFrame(playback.rafId);
      playback.rafId = null;
    }
  }

  // ---- 5-Second Next-Page Countdown ----
  const COUNTDOWN_SECONDS = 5;
  const RING_CIRCUMFERENCE = 2 * Math.PI * 18; // matches r="18" (~113.1)
  let countdownIntervalId = null;
  let countdownRemaining = 0;
  let countdownTargetPage = null;

  function cancelCountdown({ showCancelledToast = false } = {}) {
    if (countdownIntervalId != null) {
      clearInterval(countdownIntervalId);
      countdownIntervalId = null;
    }
    const wasActive = !el.countdownBanner.hidden;
    el.countdownBanner.hidden = true;
    countdownRemaining = 0;
    countdownTargetPage = null;
    el.countdownRingFg.style.transition = 'none';
    el.countdownRingFg.style.strokeDashoffset = '0';
    if (showCancelledToast && wasActive) {
      showToast('Auto-advance cancelled');
    }
  }

  function startNextPageCountdown(completedPage, nextPage) {
    cancelCountdown();
    countdownRemaining = COUNTDOWN_SECONDS;
    countdownTargetPage = nextPage;

    const updateUI = (sec) => {
      el.countdownNum.textContent = String(sec);
      el.countdownTitle.textContent = `Page ${completedPage} Complete`;
      el.countdownSub.textContent = `Starting Page ${nextPage} in ${sec} second${sec === 1 ? '' : 's'}…`;
    };

    updateUI(countdownRemaining);
    el.countdownRingFg.style.transition = 'none';
    el.countdownRingFg.style.strokeDashoffset = '0';
    el.countdownBanner.hidden = false;

    // Trigger smooth CSS stroke animation on next paint
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        el.countdownRingFg.style.transition = `stroke-dashoffset ${COUNTDOWN_SECONDS}s linear`;
        el.countdownRingFg.style.strokeDashoffset = String(RING_CIRCUMFERENCE);
      });
    });

    countdownIntervalId = setInterval(() => {
      countdownRemaining -= 1;
      if (countdownRemaining <= 0) {
        const target = countdownTargetPage;
        cancelCountdown();
        goToPage(target, { autoPlay: true });
        return;
      }
      updateUI(countdownRemaining);
    }, 1000);
  }

  function stopPlayback({ resetIndex = false, silent = false } = {}) {
    cancelCountdown();
    playback.playToken += 1;
    playback.isPlaying = false;
    cancelRaf();
    arabicAudio.pause();
    englishAudio.pause();
    if (resetIndex) {
      playback.verseIndex = 0;
      playback.phase = 'idle';
      playback.activeWordPos = null;
      el.playerProgressFill.style.width = '0%';
      clearHighlights();
      setMushafSubtitleVisible(false);
    }
    if (!silent) {
      updatePlayerInfo(playback.verseIndex, playback.phase);
    }
  }

  function pausePlayback() {
    playback.isPlaying = false;
    cancelRaf();
    arabicAudio.pause();
    englishAudio.pause();
    updatePlayerInfo(playback.verseIndex, playback.phase);
  }

  function resumePlayback() {
    if (!currentVerses.length) return;
    if (playback.phase === 'idle') {
      startPlayback(playback.verseIndex);
      return;
    }
    playback.isPlaying = true;
    if (playback.phase === 'arabic') {
      arabicAudio.playbackRate = prefs.speed;
      arabicAudio.play().catch((err) => handleAudioError(err, 'Arabic'));
      startArabicLoop(playback.playToken, playback.verseIndex);
    } else if (playback.phase === 'english') {
      englishAudio.playbackRate = prefs.speed;
      englishAudio.play().catch((err) => handleAudioError(err, 'English'));
      startEnglishLoop(playback.playToken);
    }
    updatePlayerInfo(playback.verseIndex, playback.phase);
  }

  function togglePlayPause() {
    if (playback.isPlaying) {
      pausePlayback();
    } else {
      resumePlayback();
    }
  }

  function handleAudioError(err, label) {
    if (err && err.name === 'AbortError') return;
    showToast(`Could not play ${label} audio. Check your connection.`);
    pausePlayback();
  }

  async function startPlayback(verseIndex) {
    if (!currentVerses.length) return;
    cancelCountdown();
    const idx = Math.max(0, Math.min(currentVerses.length - 1, verseIndex));

    const token = ++playback.playToken;
    cancelRaf();
    arabicAudio.pause();
    englishAudio.pause();

    playback.verseIndex = idx;
    playback.isPlaying = true;
    playback.activeWordPos = null;

    if (prefs.mode === 'english') {
      await playEnglishPhase(token, idx);
    } else {
      await playArabicPhase(token, idx);
    }
  }

  async function waitForAudioReady(audioEl, token) {
    if (audioEl.readyState >= 1) return true;
    return new Promise((resolve) => {
      const cleanup = () => {
        audioEl.removeEventListener('loadedmetadata', onReady);
        audioEl.removeEventListener('error', onErr);
      };
      const onReady = () => {
        cleanup();
        resolve(token === playback.playToken);
      };
      const onErr = () => {
        cleanup();
        resolve(false);
      };
      audioEl.addEventListener('loadedmetadata', onReady, { once: true });
      audioEl.addEventListener('error', onErr, { once: true });
    });
  }

  async function playArabicPhase(token, vIdx) {
    const verse = currentVerses[vIdx];
    if (!verse) return;

    const { surah } = parseVerseKey(verse.verse_key);
    playback.phase = 'arabic';
    playback.activeWordPos = null;
    applyVerseHighlight(vIdx, 'arabic', { scroll: true });
    applyWordHighlight(vIdx, null);
    updatePlayerInfo(vIdx, 'arabic');

    // Prefetch English clip for this verse while Arabic plays
    if (prefs.mode === 'both') {
      prefetchAudio.src = englishAudioUrl(verse.verse_key);
    }

    let timing = null;
    let useFallback = false;

    try {
      const chapterData = await fetchChapterAudioData(prefs.reciterId, surah);
      if (token !== playback.playToken) return;
      timing = chapterData.timingsByKey.get(verse.verse_key) || null;
      const chapterKey = `${prefs.reciterId}:${surah}`;

      if (chapterData.audioUrl && timing) {
        if (loadedArabicChapterKey !== chapterKey || loadedArabicUsingFallback) {
          arabicAudio.src = chapterData.audioUrl;
          loadedArabicChapterKey = chapterKey;
          loadedArabicUsingFallback = false;
          arabicAudio.load();
        }
        const ok = await waitForAudioReady(arabicAudio, token);
        if (token !== playback.playToken) return;
        if (!ok) useFallback = true;
      } else {
        useFallback = true;
      }
    } catch {
      if (token !== playback.playToken) return;
      useFallback = true;
    }

    if (useFallback) {
      const rec = RECITERS[prefs.reciterId];
      if (!rec?.hasEveryAyahFallback) {
        showToast('Arabic audio unavailable for this verse. Skipping to English…');
        if (prefs.mode === 'both') {
          await playEnglishPhase(token, vIdx);
        } else {
          advanceToNextVerse(token, vIdx);
        }
        return;
      }
      loadedArabicUsingFallback = true;
      loadedArabicChapterKey = null;
      arabicAudio.src = fallbackArabicAudioUrl(verse.verse_key);
      arabicAudio.playbackRate = prefs.speed;
      arabicAudio.currentTime = 0;
      arabicAudio.onended = () => {
        if (token !== playback.playToken || !playback.isPlaying) return;
        onArabicVerseFinished(token, vIdx);
      };
      try {
        await arabicAudio.play();
        startEnglishLoop(token, arabicAudio); // simple progress bar
      } catch (err) {
        handleAudioError(err, 'Arabic');
      }
      return;
    }

    // Exact gapless chapter playback with word-by-word segments!
    arabicAudio.onended = () => {
      if (token !== playback.playToken || !playback.isPlaying) return;
      onArabicVerseFinished(token, vIdx);
    };

    arabicAudio.playbackRate = prefs.speed;
    playback.seekSettling = true;

    const targetStartSec = Math.max(0, timing.from / 1000);
    const onSeeked = () => {
      playback.seekSettling = false;
    };
    arabicAudio.addEventListener('seeked', onSeeked, { once: true });
    arabicAudio.currentTime = targetStartSec;

    // Fallback safety in case browser fires no 'seeked' when already at exact position
    setTimeout(() => {
      if (token === playback.playToken) playback.seekSettling = false;
    }, 180);

    try {
      await arabicAudio.play();
    } catch (err) {
      if (token !== playback.playToken) return;
      handleAudioError(err, 'Arabic');
      return;
    }

    startArabicLoop(token, vIdx, timing);
  }

  function startArabicLoop(token, vIdx, timingOverride = null) {
    cancelRaf();
    const verse = currentVerses[vIdx];
    if (!verse) return;

    const { surah } = parseVerseKey(verse.verse_key);
    const timing =
      timingOverride ||
      chapterAudioCache.get(`${prefs.reciterId}:${surah}`)?.timingsByKey.get(verse.verse_key);

    if (!timing) return;

    const fromMs = timing.from;
    const toMs = timing.to;
    const spanMs = Math.max(1, toMs - fromMs);
    const segments = timing.segments || [];

    const tick = () => {
      if (token !== playback.playToken || !playback.isPlaying || playback.phase !== 'arabic') {
        return;
      }

      const nowMs = arabicAudio.currentTime * 1000;

      // Update word-by-word highlight
      if (!arabicAudio.seeking) {
        let matchedWord = null;
        for (let i = 0; i < segments.length; i += 1) {
          const seg = segments[i];
          if (seg.length >= 3 && nowMs >= seg[1] && nowMs < seg[2]) {
            matchedWord = seg[0];
            break;
          }
        }
        if (matchedWord !== null && matchedWord !== playback.activeWordPos) {
          playback.activeWordPos = matchedWord;
          applyWordHighlight(vIdx, matchedWord);
        }

        const pct = Math.max(0, Math.min(100, ((nowMs - fromMs) / spanMs) * 100));
        el.playerProgressFill.style.width = `${pct}%`;

        // End of this verse's Arabic segment -> switch cleanly to English or next verse!
        if (!playback.seekSettling && nowMs >= toMs - 25) {
          arabicAudio.pause();
          onArabicVerseFinished(token, vIdx);
          return;
        }
      }

      playback.rafId = requestAnimationFrame(tick);
    };

    playback.rafId = requestAnimationFrame(tick);
  }

  function onArabicVerseFinished(token, vIdx) {
    applyWordHighlight(vIdx, null);
    playback.activeWordPos = null;
    if (prefs.mode === 'both') {
      playEnglishPhase(token, vIdx);
    } else {
      advanceToNextVerse(token, vIdx);
    }
  }

  async function playEnglishPhase(token, vIdx) {
    const verse = currentVerses[vIdx];
    if (!verse) return;

    playback.phase = 'english';
    playback.activeWordPos = null;
    applyWordHighlight(vIdx, null);
    applyVerseHighlight(vIdx, 'english', { scroll: true });
    updatePlayerInfo(vIdx, 'english');
    el.playerProgressFill.style.width = '0%';

    // Prefetch next verse's English audio while current plays
    const nextVerse = currentVerses[vIdx + 1];
    if (nextVerse && prefs.mode === 'english') {
      prefetchAudio.src = englishAudioUrl(nextVerse.verse_key);
    }

    englishAudio.src = englishAudioUrl(verse.verse_key);
    englishAudio.playbackRate = prefs.speed;
    englishAudio.currentTime = 0;

    englishAudio.onended = () => {
      if (token !== playback.playToken || !playback.isPlaying) return;
      advanceToNextVerse(token, vIdx);
    };

    englishAudio.onerror = () => {
      if (token !== playback.playToken || !playback.isPlaying) return;
      showToast(`English audio unavailable for ${verse.verse_key}. Continuing…`);
      advanceToNextVerse(token, vIdx);
    };

    try {
      await englishAudio.play();
    } catch (err) {
      if (token !== playback.playToken) return;
      handleAudioError(err, 'English');
      return;
    }

    startEnglishLoop(token, englishAudio);
  }

  function startEnglishLoop(token, targetAudio = englishAudio) {
    cancelRaf();
    const tick = () => {
      if (token !== playback.playToken || !playback.isPlaying) return;
      const dur = targetAudio.duration;
      if (dur && isFinite(dur)) {
        el.playerProgressFill.style.width = `${Math.min(100, (targetAudio.currentTime / dur) * 100)}%`;
      }
      playback.rafId = requestAnimationFrame(tick);
    };
    playback.rafId = requestAnimationFrame(tick);
  }

  function advanceToNextVerse(token, completedIdx) {
    if (token !== playback.playToken) return;
    const nextIdx = completedIdx + 1;
    if (nextIdx < currentVerses.length) {
      startPlayback(nextIdx);
      return;
    }

    // Reached end of the page!
    if (prefs.loopPage) {
      showToast(`Repeating Page ${prefs.currentPage}`);
      startPlayback(0);
      return;
    }

    if (prefs.autoNextPage && prefs.currentPage < TOTAL_PAGES) {
      const donePage = prefs.currentPage;
      markPageComplete(donePage, { silent: true });
      stopPlayback({ resetIndex: true });
      startNextPageCountdown(donePage, donePage + 1);
      return;
    }

    if (prefs.currentPage >= TOTAL_PAGES) {
      markPageComplete(prefs.currentPage, { silent: true });
      stopPlayback({ resetIndex: true });
      showToast('Completed Page 604 — MashaAllah!');
      return;
    }

    // Strict stop at end of current page when auto-advance is turned off
    stopPlayback({ resetIndex: true });
    showToast(`Finished Page ${prefs.currentPage}`);
  }

  // ---- Progress Tracker ----
  function markPageComplete(pageNum, { toggle = false, silent = false } = {}) {
    const set = new Set(prefs.completedPages);
    const today = todayKey();
    if (set.has(pageNum)) {
      if (!toggle) return;
      set.delete(pageNum);
      if (!silent) showToast(`Page ${pageNum} unmarked`);
    } else {
      set.add(pageNum);
      prefs.completedDates[today] = (prefs.completedDates[today] || 0) + 1;
      if (!silent) showToast(`Page ${pageNum} marked complete ✓`);
    }
    prefs.completedPages = [...set].sort((a, b) => a - b);
    savePersisted();
    updateProgressUI();
  }

  function renderProgressModal() {
    const doneSet = new Set(prefs.completedPages);
    el.statCompleted.textContent = doneSet.size;
    el.statRemaining.textContent = TOTAL_PAGES - doneSet.size;
    el.statStreak.textContent = computeStreak();

    el.juzList.innerHTML = '';
    for (let j = 0; j < 30; j += 1) {
      const start = JUZ_START_PAGES[j];
      const end = j < 29 ? JUZ_START_PAGES[j + 1] - 1 : TOTAL_PAGES;
      let doneCount = 0;
      for (let p = start; p <= end; p += 1) {
        if (doneSet.has(p)) doneCount += 1;
      }

      const card = document.createElement('div');
      card.className = 'juz-card';

      const head = document.createElement('div');
      head.className = 'juz-card-head';
      head.innerHTML = `<span>Juz ${j + 1}</span><span>${doneCount}/${end - start + 1}</span>`;

      const dots = document.createElement('div');
      dots.className = 'page-dots';
      for (let p = start; p <= end; p += 1) {
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.className = 'page-dot';
        if (doneSet.has(p)) dot.classList.add('is-done');
        if (p === prefs.currentPage) dot.classList.add('is-current');
        dot.textContent = p;
        dot.title = `Go to Page ${p}`;
        dot.addEventListener('click', () => {
          closeModal('progressModal');
          goToPage(p);
        });
        dots.appendChild(dot);
      }

      card.append(head, dots);
      el.juzList.appendChild(card);
    }
  }

  // ---- Left Navigation Drawer (30 Juz & 114 Surahs) ----
  let activeDrawerTab = 'juz';
  let expandedJuz = null;

  function getJuzForPage(pageNum) {
    for (let i = JUZ_START_PAGES.length - 1; i >= 0; i -= 1) {
      if (pageNum >= JUZ_START_PAGES[i]) return i + 1;
    }
    return 1;
  }

  function openDrawer() {
    expandedJuz = getJuzForPage(prefs.currentPage);
    el.drawerCurrentLabel.textContent = `Page ${prefs.currentPage} of ${TOTAL_PAGES} · Juz ${expandedJuz}`;
    el.navDrawerBackdrop.hidden = false;
    el.navDrawer.hidden = false;
    el.sidebarToggleBtn.setAttribute('aria-expanded', 'true');
    renderDrawerContent();
    // Scroll active item smoothly into view
    requestAnimationFrame(() => {
      const currentEl = el.drawerContent.querySelector('.is-current');
      if (currentEl) currentEl.scrollIntoView({ block: 'center', behavior: 'instant' });
    });
  }

  function closeDrawer() {
    el.navDrawer.hidden = true;
    el.navDrawerBackdrop.hidden = true;
    el.sidebarToggleBtn.setAttribute('aria-expanded', 'false');
  }

  function renderDrawerContent() {
    el.drawerTabs.forEach((t) => {
      const active = t.dataset.drawerTab === activeDrawerTab;
      t.classList.toggle('is-active', active);
      t.setAttribute('aria-selected', String(active));
    });
    el.drawerSearchWrap.hidden = activeDrawerTab !== 'surah';
    el.drawerContent.innerHTML = '';

    if (activeDrawerTab === 'juz') {
      const doneSet = new Set(prefs.completedPages);
      const currentJuz = getJuzForPage(prefs.currentPage);

      for (let j = 1; j <= 30; j += 1) {
        const start = JUZ_START_PAGES[j - 1];
        const end = j < 30 ? JUZ_START_PAGES[j] - 1 : TOTAL_PAGES;
        let doneCount = 0;
        for (let p = start; p <= end; p += 1) {
          if (doneSet.has(p)) doneCount += 1;
        }

        const item = document.createElement('div');
        item.className = 'drawer-juz-item';
        if (j === currentJuz) item.classList.add('is-current');

        const head = document.createElement('button');
        head.type = 'button';
        head.className = 'drawer-juz-head';
        const isExpanded = expandedJuz === j;
        head.setAttribute('aria-expanded', String(isExpanded));
        head.innerHTML = `
          <div class="drawer-juz-left">
            <span class="drawer-juz-num">${j}</span>
            <div>
              <span class="drawer-juz-label">Juz ${j}</span>
              <span class="drawer-juz-range">Pages ${start}–${end}</span>
            </div>
          </div>
          <div class="drawer-juz-right">
            <span>${doneCount}/${end - start + 1}</span>
            <span aria-hidden="true">${isExpanded ? '▾' : '▸'}</span>
          </div>
        `;
        head.addEventListener('click', () => {
          expandedJuz = isExpanded ? null : j;
          renderDrawerContent();
        });
        item.appendChild(head);

        if (isExpanded) {
          const offlineRow = document.createElement('div');
          offlineRow.className = 'drawer-offline-row';
          const isSaved = prefs.downloadedJuz.includes(j);
          const offLabel = document.createElement('span');
          offLabel.className = 'drawer-juz-range';
          offLabel.textContent = isSaved ? 'Available offline ✓' : 'Online stream';
          const offBtn = document.createElement('button');
          offBtn.type = 'button';
          offBtn.className = `drawer-offline-btn${isSaved ? ' is-saved' : ''}`;
          offBtn.textContent = isSaved ? 'Remove Offline' : 'Download Juz';
          offBtn.disabled = offlineBusy;
          offBtn.addEventListener('click', () => {
            if (isSaved) {
              removeJuzOffline(j);
            } else {
              downloadJuzOffline(j);
            }
          });
          offlineRow.append(offLabel, offBtn);
          item.appendChild(offlineRow);

          const pagesGrid = document.createElement('div');
          pagesGrid.className = 'drawer-juz-pages';

          const startBtn = document.createElement('button');
          startBtn.type = 'button';
          startBtn.className = 'page-dot';
          startBtn.style.width = 'auto';
          startBtn.style.padding = '0 8px';
          startBtn.textContent = `Go to p.${start}`;
          startBtn.addEventListener('click', () => {
            closeDrawer();
            goToPage(start);
          });
          pagesGrid.appendChild(startBtn);

          for (let p = start; p <= end; p += 1) {
            const dot = document.createElement('button');
            dot.type = 'button';
            dot.className = 'page-dot';
            if (doneSet.has(p)) dot.classList.add('is-done');
            if (p === prefs.currentPage) dot.classList.add('is-current');
            dot.textContent = p;
            dot.title = `Page ${p}`;
            dot.addEventListener('click', () => {
              closeDrawer();
              goToPage(p);
            });
            pagesGrid.appendChild(dot);
          }

          item.appendChild(pagesGrid);
        }

        el.drawerContent.appendChild(item);
      }

      // Bottom "Download All 30 Juz" card right after Juz 30
      const savedCount = prefs.downloadedJuz.length;
      const remainingCount = 30 - savedCount;
      const allCard = document.createElement('div');
      allCard.className = 'drawer-download-all-card';

      const allHead = document.createElement('div');
      allHead.className = 'drawer-download-all-head';
      allHead.innerHTML = `<strong>Offline Full Quran</strong><span>${savedCount}/30 saved</span>`;
      allCard.appendChild(allHead);

      if (offlineBusy) {
        const bar = document.createElement('div');
        bar.className = 'offline-progress-bar';
        const fill = document.createElement('div');
        fill.className = 'offline-progress-fill';
        fill.id = 'drawerOfflineProgressFill';
        fill.style.width = `${offlineLastPct}%`;
        bar.appendChild(fill);
        allCard.appendChild(bar);

        const row = document.createElement('div');
        row.className = 'offline-progress-row';
        const statusTxt = document.createElement('span');
        statusTxt.className = 'setting-hint';
        statusTxt.id = 'drawerOfflineProgressText';
        statusTxt.textContent = offlineLastText;
        const stopBtn = document.createElement('button');
        stopBtn.type = 'button';
        stopBtn.className = 'offline-stop-btn';
        stopBtn.textContent = 'Stop';
        stopBtn.addEventListener('click', cancelOfflineDownload);
        row.append(statusTxt, stopBtn);
        allCard.appendChild(row);
      } else {
        const allBtn = document.createElement('button');
        allBtn.type = 'button';
        allBtn.className = remainingCount === 0 ? 'secondary-btn offline-dl-btn' : 'primary-btn offline-dl-btn';
        allBtn.textContent =
          remainingCount === 0
            ? 'All 30 Juz Saved Offline ✓'
            : savedCount > 0
            ? `Download All Remaining (${remainingCount} Juz)`
            : 'Download All 30 Juz Offline';
        allBtn.disabled = remainingCount === 0;
        allBtn.addEventListener('click', () => downloadAllRemainingJuz());
        allCard.appendChild(allBtn);

        if (remainingCount > 0) {
          const hint = document.createElement('span');
          hint.className = 'setting-hint';
          hint.textContent =
            savedCount > 0
              ? 'Skips already downloaded Juz and avoids duplicates. Keep screen awake on Wi-Fi.'
              : 'Downloads on Wi-Fi (~1.6–2 GB total). Plug in your phone while it runs.';
          allCard.appendChild(hint);
        }
      }

      el.drawerContent.appendChild(allCard);
      return;
    }

    // Surahs (1–114) tab
    const query = (el.drawerSearchInput.value || '').trim().toLowerCase();
    const chapters = [...chaptersCache.values()].sort((a, b) => a.id - b.id);
    if (!chapters.length) {
      const msg = document.createElement('p');
      msg.className = 'setting-hint';
      msg.style.padding = '12px';
      msg.textContent = 'Surah list is still loading…';
      el.drawerContent.appendChild(msg);
      return;
    }

    const filtered = chapters.filter((ch) => {
      if (!query) return true;
      return (
        String(ch.id) === query ||
        (ch.name_simple || '').toLowerCase().includes(query) ||
        (ch.translated_name?.name || '').toLowerCase().includes(query)
      );
    });

    filtered.forEach((ch) => {
      const startPage = ch.pages?.[0] || 1;
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'drawer-surah-row';
      row.innerHTML = `
        <div class="drawer-juz-left">
          <span class="drawer-juz-num">${ch.id}</span>
          <div>
            <span class="drawer-juz-label">${ch.name_simple}</span>
            <span class="drawer-juz-range">${ch.translated_name?.name || ''} · ${ch.verses_count} ayahs</span>
          </div>
        </div>
        <div class="drawer-surah-meta">
          <span class="drawer-surah-ar">${ch.name_arabic || ''}</span>
          <span class="drawer-page-tag">p.${startPage}</span>
        </div>
      `;
      row.addEventListener('click', () => {
        closeDrawer();
        goToPage(startPage);
      });
      el.drawerContent.appendChild(row);
    });
  }

  // ---- Offline Juz Manager (Service Worker + Cache API) ----
  const DATA_CACHE = 'quran-page-data-v1';
  const AUDIO_CACHE = 'quran-page-audio-v1';
  let offlineBusy = false;
  let offlineCancelRequested = false;
  let offlineLastPct = 0;
  let offlineLastText = 'Preparing…';
  let wakeLockSentinel = null;

  async function acquireWakeLock() {
    if (!('wakeLock' in navigator)) return;
    try {
      wakeLockSentinel = await navigator.wakeLock.request('screen');
    } catch {
      wakeLockSentinel = null;
    }
  }

  async function releaseWakeLock() {
    if (!wakeLockSentinel) return;
    try {
      await wakeLockSentinel.release();
    } catch {
      // ignore
    }
    wakeLockSentinel = null;
  }

  function setOfflineProgress(pct, text) {
    offlineLastPct = Math.max(0, Math.min(100, Math.round(pct)));
    offlineLastText = text;
    if (el.offlineProgressFill) el.offlineProgressFill.style.width = `${offlineLastPct}%`;
    if (el.offlineProgressText) el.offlineProgressText.textContent = text;
    const drawerFill = document.getElementById('drawerOfflineProgressFill');
    const drawerTxt = document.getElementById('drawerOfflineProgressText');
    if (drawerFill) drawerFill.style.width = `${offlineLastPct}%`;
    if (drawerTxt) drawerTxt.textContent = text;
  }

  function cancelOfflineDownload() {
    if (!offlineBusy) return;
    offlineCancelRequested = true;
    setOfflineProgress(offlineLastPct, 'Stopping after current clip…');
    showToast('Stopping offline download (saved Juz are kept).');
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 MB';
    const mb = bytes / (1024 * 1024);
    if (mb < 1) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${mb.toFixed(1)} MB`;
  }

  async function refreshOfflineUI() {
    if (!el.offlineStorageInfo) return;
    const currentJuz = getJuzForPage(prefs.currentPage);
    const isSaved = prefs.downloadedJuz.includes(currentJuz);
    const remaining = 30 - prefs.downloadedJuz.length;

    el.downloadCurrentJuzBtn.textContent = offlineBusy
      ? 'Download in progress…'
      : isSaved
      ? `Juz ${currentJuz} Saved Offline ✓`
      : `Download Juz ${currentJuz} for Offline`;
    el.downloadCurrentJuzBtn.disabled = offlineBusy || isSaved;

    if (el.downloadAllJuzBtn) {
      el.downloadAllJuzBtn.textContent = offlineBusy
        ? 'Downloading…'
        : remaining === 0
        ? 'All 30 Juz Saved Offline ✓'
        : prefs.downloadedJuz.length > 0
        ? `Download All Remaining (${remaining} Juz)`
        : 'Download All 30 Juz Offline';
      el.downloadAllJuzBtn.disabled = offlineBusy || remaining === 0;
    }

    let sizeText = `${prefs.downloadedJuz.length} / 30 Juz saved`;
    if (navigator.storage?.estimate) {
      try {
        const est = await navigator.storage.estimate();
        if (est && typeof est.usage === 'number') {
          sizeText += ` · ${formatBytes(est.usage)} used`;
        }
      } catch {
        // ignore estimate errors
      }
    }
    el.offlineStorageInfo.textContent = sizeText;
  }

  async function cacheUrlIfMissing(cache, url, retries = 1) {
    const existing = await cache.match(url);
    if (existing) return true;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        const res = await fetch(url, { mode: 'cors' });
        if (res.ok) {
          await cache.put(url, res);
          return true;
        }
      } catch {
        if (attempt < retries) {
          await new Promise((r) => setTimeout(r, 400));
        }
      }
    }
    return false;
  }

  async function downloadSingleJuzCore(juzNum, dataCache, audioCache, prefixLabel = '') {
    const start = JUZ_START_PAGES[juzNum - 1];
    const end = juzNum < 30 ? JUZ_START_PAGES[juzNum] - 1 : TOTAL_PAGES;

    await cacheUrlIfMissing(dataCache, `${API_BASE}/chapters?language=en`);
    const allVerses = [];
    const chapterIds = new Set();

    for (let p = start; p <= end; p += 1) {
      if (offlineCancelRequested) return { cancelled: true, failed: 0 };
      const pageUrl =
        `${API_BASE}/verses/by_page/${p}` +
        `?words=true&translations=${SAHIH_TRANSLATION_ID}&per_page=50` +
        `&word_fields=text_uthmani,line_number,position`;
      setOfflineProgress(2, `${prefixLabel}Saving text p.${p} (${start}–${end})…`);
      await cacheUrlIfMissing(dataCache, pageUrl);
      const verses = await fetchPageVerses(p);
      verses.forEach((v) => {
        allVerses.push(v);
        chapterIds.add(parseVerseKey(v.verse_key).surah);
      });
    }

    // Arabic chapter audio (shared across multi-Juz Surahs — automatically skipped if already cached!)
    const arabicUrls = [];
    for (const cid of chapterIds) {
      if (offlineCancelRequested) return { cancelled: true, failed: 0 };
      const segUrl = `${API_BASE}/chapter_recitations/${prefs.reciterId}/${cid}?segments=true`;
      await cacheUrlIfMissing(dataCache, segUrl);
      const chData = await fetchChapterAudioData(prefs.reciterId, cid);
      if (chData.audioUrl) arabicUrls.push(chData.audioUrl);
    }

    const englishUrls = allVerses.map((v) => englishAudioUrl(v.verse_key));
    const audioUrls = [...arabicUrls, ...englishUrls];
    const total = audioUrls.length;
    let done = 0;
    let failed = 0;

    // Fetch in small polite batches of 3 for faster overnight downloads
    const BATCH_SIZE = 3;
    for (let i = 0; i < total; i += BATCH_SIZE) {
      if (offlineCancelRequested) return { cancelled: true, failed };
      const chunk = audioUrls.slice(i, i + BATCH_SIZE);
      const results = await Promise.all(
        chunk.map((url) => cacheUrlIfMissing(audioCache, url, 1))
      );
      results.forEach((ok) => {
        if (!ok) failed += 1;
      });
      done += chunk.length;
      const pct = Math.round((done / Math.max(1, total)) * 100);
      setOfflineProgress(
        pct,
        `${prefixLabel}Juz ${juzNum}: ${pct}% (${done}/${total})`
      );
    }

    if (!prefs.downloadedJuz.includes(juzNum)) {
      prefs.downloadedJuz = [...prefs.downloadedJuz, juzNum].sort((a, b) => a - b);
      savePersisted();
    }
    return { cancelled: false, failed };
  }

  async function downloadJuzOffline(juzNum) {
    if (offlineBusy) return;
    if (!('caches' in window)) {
      showToast('Offline caching is not supported in this browser.');
      return;
    }

    offlineBusy = true;
    offlineCancelRequested = false;
    el.offlineProgressWrap.hidden = false;
    setOfflineProgress(2, `Preparing Juz ${juzNum}…`);
    refreshOfflineUI();
    if (!el.navDrawer.hidden) renderDrawerContent();

    if (navigator.storage?.persist) {
      try { await navigator.storage.persist(); } catch { /* ignore */ }
    }
    await acquireWakeLock();

    try {
      const dataCache = await caches.open(DATA_CACHE);
      const audioCache = await caches.open(AUDIO_CACHE);
      const res = await downloadSingleJuzCore(juzNum, dataCache, audioCache);
      if (res.cancelled) {
        showToast(`Stopped Juz ${juzNum} download.`);
      } else {
        showToast(
          res.failed > 0
            ? `Juz ${juzNum} saved (${res.failed} clips skipped).`
            : `Juz ${juzNum} ready offline!`
        );
      }
    } catch {
      showToast(`Could not finish downloading Juz ${juzNum}. Check connection.`);
    } finally {
      await releaseWakeLock();
      offlineBusy = false;
      offlineCancelRequested = false;
      setTimeout(() => {
        if (!offlineBusy) el.offlineProgressWrap.hidden = true;
      }, 1500);
      refreshOfflineUI();
      if (!el.navDrawer.hidden) renderDrawerContent();
    }
  }

  async function downloadAllRemainingJuz() {
    if (offlineBusy) return;
    if (!('caches' in window)) {
      showToast('Offline caching is not supported in this browser.');
      return;
    }

    const queue = [];
    for (let j = 1; j <= 30; j += 1) {
      if (!prefs.downloadedJuz.includes(j)) queue.push(j);
    }
    if (!queue.length) {
      showToast('All 30 Juz are already saved offline!');
      return;
    }

    offlineBusy = true;
    offlineCancelRequested = false;
    el.offlineProgressWrap.hidden = false;
    setOfflineProgress(1, `Queued ${queue.length} Juz…`);
    refreshOfflineUI();
    if (!el.navDrawer.hidden) renderDrawerContent();

    if (navigator.storage?.persist) {
      try { await navigator.storage.persist(); } catch { /* ignore */ }
    }
    await acquireWakeLock();

    let totalFailed = 0;
    let completedThisRun = 0;

    try {
      const dataCache = await caches.open(DATA_CACHE);
      const audioCache = await caches.open(AUDIO_CACHE);

      for (let idx = 0; idx < queue.length; idx += 1) {
        if (offlineCancelRequested) break;
        const juzNum = queue[idx];
        const prefix = `[${idx + 1}/${queue.length}] `;
        const res = await downloadSingleJuzCore(juzNum, dataCache, audioCache, prefix);
        if (res.cancelled) break;
        totalFailed += res.failed;
        completedThisRun += 1;
        refreshOfflineUI();
      }

      if (offlineCancelRequested) {
        showToast(`Paused after ${completedThisRun} Juz. Already saved Juz are kept!`);
      } else if (totalFailed > 0) {
        showToast(`Finished (${totalFailed} clips skipped — tap Download All to retry missing).`);
      } else {
        showToast('All 30 Juz are now saved offline!');
      }
    } catch {
      showToast('Download interrupted. Tap Download All Remaining to resume.');
    } finally {
      await releaseWakeLock();
      offlineBusy = false;
      offlineCancelRequested = false;
      setTimeout(() => {
        if (!offlineBusy) el.offlineProgressWrap.hidden = true;
      }, 2000);
      refreshOfflineUI();
      if (!el.navDrawer.hidden) renderDrawerContent();
    }
  }

  async function removeJuzOffline(juzNum) {
    if (!confirm(`Remove Juz ${juzNum} from offline status? (To reclaim shared Surah audio space, you can also use Clear All.)`)) {
      return;
    }
    prefs.downloadedJuz = prefs.downloadedJuz.filter((j) => j !== juzNum);
    savePersisted();
    refreshOfflineUI();
    if (!el.navDrawer.hidden) renderDrawerContent();
    showToast(`Juz ${juzNum} unmarked from offline list`);
  }

  async function clearAllOffline() {
    if (!confirm('Delete all downloaded offline pages and audio from this device?')) return;
    if ('caches' in window) {
      await caches.delete(DATA_CACHE);
      await caches.delete(AUDIO_CACHE);
    }
    prefs.downloadedJuz = [];
    savePersisted();
    refreshOfflineUI();
    if (!el.navDrawer.hidden) renderDrawerContent();
    showToast('Offline downloads cleared');
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    // Only register on http/https origins (not file://)
    if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') return;
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {
        // Silently ignore registration issues during local preview
      });
    });
  }

  function openModal(id) {
    if (id === 'progressModal') renderProgressModal();
    if (id === 'settingsModal') refreshOfflineUI();
    document.getElementById(id).hidden = false;
  }

  function closeModal(id) {
    document.getElementById(id).hidden = true;
  }

  // ---- Wire Events ----
  el.sidebarToggleBtn.addEventListener('click', () => {
    if (el.navDrawer.hidden) openDrawer();
    else closeDrawer();
  });
  el.closeDrawerBtn.addEventListener('click', closeDrawer);
  el.navDrawerBackdrop.addEventListener('click', closeDrawer);
  el.drawerTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      activeDrawerTab = tab.dataset.drawerTab;
      renderDrawerContent();
      if (activeDrawerTab === 'surah') {
        el.drawerSearchInput.focus();
      }
    });
  });
  el.drawerSearchInput.addEventListener('input', renderDrawerContent);
  el.drawerNextUnreadBtn.addEventListener('click', () => {
    const doneSet = new Set(prefs.completedPages);
    let target = 1;
    for (let p = 1; p <= TOTAL_PAGES; p += 1) {
      if (!doneSet.has(p)) {
        target = p;
        break;
      }
    }
    closeDrawer();
    goToPage(target);
  });

  el.prevPageBtn.addEventListener('click', () => goToPage(prefs.currentPage - 1));
  el.nextPageBtn.addEventListener('click', () => goToPage(prefs.currentPage + 1));
  el.footerPrevBtn.addEventListener('click', () => goToPage(prefs.currentPage - 1));
  el.footerNextBtn.addEventListener('click', () => goToPage(prefs.currentPage + 1));

  el.pageJumpForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = Number(el.pageInput.value);
    if (val >= 1 && val <= TOTAL_PAGES) {
      goToPage(val);
      el.pageInput.blur();
    } else {
      el.pageInput.value = prefs.currentPage;
      showToast('Enter a page between 1 and 604');
    }
  });

  el.viewBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      prefs.view = btn.dataset.view;
      savePersisted();
      applyPrefsToDOM();
      renderCurrentPage();
    });
  });

  el.modeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      prefs.mode = btn.dataset.mode;
      savePersisted();
      applyPrefsToDOM();
      if (playback.phase === 'idle') {
        updatePlayerInfo(playback.verseIndex, 'idle');
      }
      showToast(
        prefs.mode === 'both'
          ? 'Mode: Arabic → English'
          : prefs.mode === 'arabic'
          ? 'Mode: Arabic only'
          : 'Mode: Spoken English only'
      );
    });
  });

  el.playPauseBtn.addEventListener('click', () => {
    if (!el.countdownBanner.hidden) {
      cancelCountdown({ showCancelledToast: true });
      return;
    }
    togglePlayPause();
  });
  el.countdownCancelBtn.addEventListener('click', () => {
    cancelCountdown({ showCancelledToast: true });
  });
  el.countdownBanner.querySelector('.countdown-card').addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    cancelCountdown({ showCancelledToast: true });
  });
  el.stopBtn.addEventListener('click', () => stopPlayback({ resetIndex: true }));
  el.prevVerseBtn.addEventListener('click', () => {
    if (!currentVerses.length) return;
    startPlayback(Math.max(0, playback.verseIndex - 1));
  });
  el.nextVerseBtn.addEventListener('click', () => {
    if (!currentVerses.length) return;
    startPlayback(Math.min(currentVerses.length - 1, playback.verseIndex + 1));
  });

  el.repeatPageBtn.addEventListener('click', () => {
    prefs.loopPage = !prefs.loopPage;
    savePersisted();
    applyPrefsToDOM();
    showToast(prefs.loopPage ? 'Looping current page' : 'Page loop turned off');
  });

  el.speedBtn.addEventListener('click', () => {
    const idx = SPEEDS.indexOf(prefs.speed);
    prefs.speed = SPEEDS[(idx + 1) % SPEEDS.length];
    savePersisted();
    applyPrefsToDOM();
  });

  el.markCompleteBtn.addEventListener('click', () => {
    markPageComplete(prefs.currentPage, { toggle: true });
  });

  // Modals
  el.settingsBtn.addEventListener('click', () => openModal('settingsModal'));
  el.progressBtn.addEventListener('click', () => openModal('progressModal'));

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });

  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.hidden = true;
    });
  });

  // Settings controls
  el.reciterSelect.addEventListener('change', () => {
    prefs.reciterId = Number(el.reciterSelect.value);
    loadedArabicChapterKey = null;
    loadedArabicUsingFallback = false;
    savePersisted();
    applyPrefsToDOM();
    if (playback.isPlaying && playback.phase === 'arabic') {
      startPlayback(playback.verseIndex);
    } else if (playback.phase !== 'idle') {
      updatePlayerInfo(playback.verseIndex, playback.phase);
    }
  });

  el.themeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      prefs.theme = btn.dataset.themeChoice;
      savePersisted();
      applyPrefsToDOM();
    });
  });

  el.arabicSizeRange.addEventListener('input', () => {
    prefs.arabicSize = Number(el.arabicSizeRange.value);
    savePersisted();
    applyPrefsToDOM();
  });

  el.englishSizeRange.addEventListener('input', () => {
    prefs.englishSize = Number(el.englishSizeRange.value);
    savePersisted();
    applyPrefsToDOM();
  });

  el.autoNextPageToggle.addEventListener('change', () => {
    prefs.autoNextPage = el.autoNextPageToggle.checked;
    savePersisted();
  });

  el.wordTooltipToggle.addEventListener('change', () => {
    prefs.wordTooltip = el.wordTooltipToggle.checked;
    if (!prefs.wordTooltip) el.wordTooltip.hidden = true;
    savePersisted();
  });

  el.autoScrollToggle.addEventListener('change', () => {
    prefs.autoScroll = el.autoScrollToggle.checked;
    savePersisted();
  });

  el.downloadCurrentJuzBtn.addEventListener('click', () => {
    downloadJuzOffline(getJuzForPage(prefs.currentPage));
  });

  el.downloadAllJuzBtn.addEventListener('click', downloadAllRemainingJuz);
  el.cancelOfflineBtn.addEventListener('click', cancelOfflineDownload);

  el.clearOfflineBtn.addEventListener('click', clearAllOffline);

  el.jumpNextUnreadBtn.addEventListener('click', () => {
    const doneSet = new Set(prefs.completedPages);
    let target = 1;
    for (let p = 1; p <= TOTAL_PAGES; p += 1) {
      if (!doneSet.has(p)) {
        target = p;
        break;
      }
    }
    closeModal('progressModal');
    goToPage(target);
  });

  el.resetProgressBtn.addEventListener('click', () => {
    if (!confirm('Reset all completed pages and daily streak?')) return;
    prefs.completedPages = [];
    prefs.completedDates = {};
    savePersisted();
    updateProgressUI();
    renderProgressModal();
    showToast('Progress reset');
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') return;

    if (e.code === 'Space') {
      e.preventDefault();
      if (!el.countdownBanner.hidden) {
        cancelCountdown({ showCancelledToast: true });
        return;
      }
      togglePlayPause();
    } else if (e.key === 'ArrowLeft') {
      goToPage(prefs.currentPage - 1);
    } else if (e.key === 'ArrowRight') {
      goToPage(prefs.currentPage + 1);
    } else if (e.key === '[') {
      if (currentVerses.length) startPlayback(Math.max(0, playback.verseIndex - 1));
    } else if (e.key === ']') {
      if (currentVerses.length) {
        startPlayback(Math.min(currentVerses.length - 1, playback.verseIndex + 1));
      }
    } else if (e.key === 'Escape') {
      closeModal('settingsModal');
      closeModal('progressModal');
      closeDrawer();
    }
  });

  // Mobile left/right swipe between pages (ignores OS edge-back swipe zone!)
  const SWIPE_EDGE_MARGIN = 28;
  let touchStartX = 0;
  let touchStartY = 0;
  let touchTracking = false;

  el.readerContainer.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || !el.navDrawer.hidden) return;
    const x = e.touches[0].clientX;
    // Leave left/right screen edges free for Android/iOS system Back gesture
    if (x < SWIPE_EDGE_MARGIN || x > window.innerWidth - SWIPE_EDGE_MARGIN) {
      touchTracking = false;
      return;
    }
    touchStartX = x;
    touchStartY = e.touches[0].clientY;
    touchTracking = true;
  }, { passive: true });

  el.readerContainer.addEventListener('touchend', (e) => {
    if (!touchTracking || e.changedTouches.length !== 1) return;
    touchTracking = false;
    const dx = e.changedTouches[0].clientX - touchStartX;
    const dy = e.changedTouches[0].clientY - touchStartY;
    if (Math.abs(dx) > 75 && Math.abs(dx) > Math.abs(dy) * 1.8) {
      if (dx < 0 && prefs.currentPage < TOTAL_PAGES) {
        goToPage(prefs.currentPage + 1);
      } else if (dx > 0 && prefs.currentPage > 1) {
        goToPage(prefs.currentPage - 1);
      }
    }
  }, { passive: true });

  // Hide tooltip on scroll
  window.addEventListener('scroll', () => {
    if (!el.wordTooltip.hidden) el.wordTooltip.hidden = true;
  }, { passive: true });

  // ---- Init ----
  applyPrefsToDOM();
  registerServiceWorker();
  refreshOfflineUI();
  goToPage(getInitialPage());
})();
