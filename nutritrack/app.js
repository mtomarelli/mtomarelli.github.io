// =========================================================================
// NUTRITRACK LOCAL - APPLICATION LOGIC (app.js)
// =========================================================================

// =========================================================================
// 1. CONSTANTS & ON-DEVICE STATE INITIALIZATION
// =========================================================================
const STORAGE_KEY = 'nutritrack_local_v1';       // Key used in browser localStorage
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;   // 7 days in milliseconds for backup reminder
const MEAL_SLOTS = ['Breakfast', 'Lunch', 'Dinner', 'Snacks']; // Fixed daily meal categories
// Persisted state shape. `logs` is keyed by local "YYYY-MM-DD" date.
// `weightReminder` holds the local notification schedule (only checked while the app runs).
const DEFAULT_STATE = {
  goals: { calories: 2000, water: 80 },
  usdaApiKey: '',
  logs: {},
  customFoods: [],
  weights: [],
  lastBackup: null,
  bannerSnoozedUntil: 0,
  weightReminder: {
    enabled: false,
    time: '09:00',       // 24h "HH:MM" local time
    mode: 'weekly',      // 'daily' | 'weekly' | 'interval'
    days: [1, 3, 5],     // weekday numbers for 'weekly' mode (0 = Sunday)
    intervalDays: 7,     // spacing for 'interval' mode
    lastSentDate: ''     // "YYYY-MM-DD" of the last notification actually shown
  }
};

// Local-date key for a Date; calling toISOString directly could shift the day.
function getLocalDateString(date = new Date()) {
  const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return localDate.toISOString().split('T')[0];
}

// Fill in missing fields so older or partial backups stay loadable.
// Arrays are type-checked so malformed JSON cannot break state consumers.
function mergeStateDefaults(incoming) {
  return {
    ...DEFAULT_STATE,
    ...(incoming && typeof incoming === 'object' ? incoming : {}),
    goals: {
      ...DEFAULT_STATE.goals,
      ...(incoming && incoming.goals && typeof incoming.goals === 'object' ? incoming.goals : {})
    },
    usdaApiKey: typeof incoming?.usdaApiKey === 'string' ? incoming.usdaApiKey : '',
    logs: incoming && incoming.logs && typeof incoming.logs === 'object' ? incoming.logs : {},
    customFoods: Array.isArray(incoming?.customFoods) ? incoming.customFoods : [],
    weights: Array.isArray(incoming?.weights) ? incoming.weights : [],
    weightReminder: {
      ...DEFAULT_STATE.weightReminder,
      ...(incoming?.weightReminder && typeof incoming.weightReminder === 'object' ? incoming.weightReminder : {}),
      // `days` always becomes an array, even if a backup omits or corrupts it.
      days: Array.isArray(incoming?.weightReminder?.days) ? incoming.weightReminder.days : [...DEFAULT_STATE.weightReminder.days]
    }
  };
}

// Parse saved state; any read/parse failure yields a fresh default state.
function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? mergeStateDefaults(JSON.parse(raw)) : structuredClone(DEFAULT_STATE);
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

// Load existing data from localStorage, or initialize a clean state object
let state = loadState();

// Temporary runtime variables (not persisted until saved)
let draftIngredients = []; // Ingredients currently staged in the Custom Recipe Builder
let scannerActive = false; // Tracks whether the camera barcode scanner is running
let mediaStream = null;    // Active WebRTC camera stream
let scanLoopTimer = null;  // Interval timer for native BarcodeDetector polling
let html5QrInstance = null;// Fallback scanner instance for iOS Safari
let activeModalResolver = null; // Promise resolver for the modal currently on screen

// Set date picker to today's local date on initial load
const dateInput = document.getElementById('activeDate');
dateInput.value = getLocalDateString();
dateInput.addEventListener('change', renderAll);

// Empty a DOM node in place, keeping the node itself and its listeners.
function clearElement(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

// One-decimal rounding shared by all numeric inputs; non-numbers become 0.
function round1(value) {
  return Math.round((Number(value) || 0) * 10) / 10;
}

// Macro values use the same one-decimal rule as calories.
function roundMacro(value) {
  return round1(value);
}

// Display helper: one decimal max, without a trailing ".0".
function formatNumber1(value) {
  const rounded = round1(value);
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

// Macro display alias for formatNumber1.
function formatMacroValue(value) {
  return formatNumber1(value);
}

// Compact "kcal / P / C / F" line used on search results and meal rows.
function buildMacroText(item) {
  return `${formatNumber1(item.calories || 0)} kcal • P: ${formatNumber1(item.p)}g C: ${formatNumber1(item.c)}g F: ${formatNumber1(item.f)}g`;
}

// Small helper for the many action buttons built during rendering.
function createButton(text, className, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = text;
  button.addEventListener('click', onClick);
  return button;
}

// Build a modal input from a field descriptor. `options` entries may be plain
// strings or { value, label } objects; values are stringified for comparison.
function createFieldInput(field) {
  if (field.type === 'select') {
    const select = document.createElement('select');
    (field.options || []).forEach(optionValue => {
      const option = document.createElement('option');
      const value = typeof optionValue === 'object' && optionValue !== null ? optionValue.value : optionValue;
      const label = typeof optionValue === 'object' && optionValue !== null ? optionValue.label : optionValue;
      option.value = String(value);
      option.textContent = label;
      if (String(field.value) === String(value)) option.selected = true;
      select.appendChild(option);
    });
    return select;
  }

  const input = document.createElement('input');
  input.type = field.type || 'text';
  if (field.value !== undefined) input.value = field.value;
  if (field.min !== undefined) input.min = field.min;
  if (field.max !== undefined) input.max = field.max;
  if (field.step !== undefined) input.step = field.step;
  if (field.placeholder) input.placeholder = field.placeholder;
  if (field.inputMode) input.inputMode = field.inputMode;
  if (field.pattern) input.pattern = field.pattern;
  if (field.autocomplete) input.autocomplete = field.autocomplete;
  return input;
}

// Canonical measure shape: { id, label, grams|null, calories, p, c, f, isDefault }.
// Returns null when any macro is non-numeric, so callers can filter bad data.
function normalizePortion(portion, fallbackLabel = '1 serving') {
  if (!portion) return null;
  const calories = Number(portion.calories);
  const p = Number(portion.p);
  const c = Number(portion.c);
  const f = Number(portion.f);
  if ([calories, p, c, f].some(n => Number.isNaN(n))) return null;
  return {
    id: portion.id || fallbackLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    label: portion.label || fallbackLabel,
    grams: Number.isFinite(Number(portion.grams)) ? round1(portion.grams) : null,
    calories: round1(calories),
    p: round1(p),
    c: round1(c),
    f: round1(f),
    isDefault: !!portion.isDefault
  };
}

// Remove measures that share the same label + grams + macros; order is kept.
function dedupePortions(portions) {
  const seen = new Set();
  return portions.filter(portion => {
    const key = `${portion.label}|${portion.grams ?? ''}|${portion.calories}|${portion.p}|${portion.c}|${portion.f}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Derive per-100 g macros: prefer an explicit 100 g measure, otherwise scale
// from the first weighed measure. Returns null when no measure has grams.
function getPer100Base(item) {
  const portions = Array.isArray(item?.portions) ? item.portions : [];
  const exact100 = portions.find(p => Number(p?.grams) === 100);
  if (exact100) {
    return {
      calories: Number(exact100.calories) || 0,
      p: Number(exact100.p) || 0,
      c: Number(exact100.c) || 0,
      f: Number(exact100.f) || 0
    };
  }

  const withGrams = portions.find(p => Number(p?.grams) > 0);
  if (withGrams) {
    const factor = 100 / Number(withGrams.grams);
    return {
      calories: (Number(withGrams.calories) || 0) * factor,
      p: (Number(withGrams.p) || 0) * factor,
      c: (Number(withGrams.c) || 0) * factor,
      f: (Number(withGrams.f) || 0) * factor
    };
  }

  return null;
}

// Quantity display string: one decimal max (used in logged item labels).
function formatQty(value) {
  return formatNumber1(round1(value));
}

// Normalize a food's measures, synthesize 100 g / 1 oz when a gram base exists,
// and elect exactly one default (100 g > serving-like label > first measure).
function ensureStandardPortions(item) {
  const portions = dedupePortions((item?.portions || []).map((p, idx) => normalizePortion(p, `Serving ${idx + 1}`)).filter(Boolean));
  const base = getPer100Base({ portions });
  if (base) {
    base.calories = round1(base.calories);
    base.p = round1(base.p);
    base.c = round1(base.c);
    base.f = round1(base.f);
  }

  if (base) {
    // Detect existing standard measures by grams or by label before adding any.
    const has100 = portions.some(p => Number(p.grams) === 100 || /(^|\b)100\s*g(\b|$)/i.test(p.label || ''));
    const hasOz = portions.some(p => Math.abs((Number(p.grams) || 0) - 28.349523125) < 0.2 || /(^|\b)1\s*oz(\b|$)/i.test(p.label || ''));
    if (!has100) {
      // 100 g baseline, derived from the per-100 base above.
      portions.unshift(normalizePortion({
        id: makePortionId(item?.source || 'food', '100g', 100),
        label: '100 g',
        grams: 100,
        calories: base.calories,
        p: base.p,
        c: base.c,
        f: base.f,
        isDefault: !portions.some(p => p.isDefault)
      }, '100 g'));
    }
    if (!hasOz) {
      // 1 oz (28.35 g) inserted directly after the 100 g measure when possible.
      const ozGrams = 28.349523125;
      const ozLabel = '1 oz (28.3 g)';
      const ozPortion = normalizePortion({
        id: makePortionId(item?.source || 'food', '1oz', ozGrams),
        label: ozLabel,
        grams: ozGrams,
        calories: (base.calories * ozGrams) / 100,
        p: (base.p * ozGrams) / 100,
        c: (base.c * ozGrams) / 100,
        f: (base.f * ozGrams) / 100
      }, ozLabel);
      const insertAt = portions.findIndex(p => Number(p.grams) === 100) >= 0 ? portions.findIndex(p => Number(p.grams) === 100) + 1 : portions.length;
      portions.splice(insertAt, 0, ozPortion);
    }
  }

  const cleaned = dedupePortions(portions.filter(Boolean));
  if (cleaned.length) {
    // Clear stale flags, then mark one default so the picker opens sensibly.
    cleaned.forEach(p => { p.isDefault = false; });
    const preferred = cleaned.find(p => Number(p.grams) === 100)
      || cleaned.find(p => /serving/i.test(p.label || ''))
      || cleaned[0];
    if (preferred) preferred.isDefault = true;
  }
  return cleaned;
}

// All usable measures for a food; legacy single-serving items are converted
// into a one-item `portions` array before the normal standardization.
function getFoodPortions(item) {
  if (Array.isArray(item?.portions) && item.portions.length) {
    const normalized = ensureStandardPortions(item);
    if (normalized.length) return normalized;
  }
  // Backward compatibility for old single-serving items
  const fallback = [normalizePortion({
    id: 'serving',
    label: item?.serving || '1 serving',
    calories: item?.calories || 0,
    p: item?.p || 0,
    c: item?.c || 0,
    f: item?.f || 0,
    isDefault: true
  }, item?.serving || '1 serving')].filter(Boolean);
  return ensureStandardPortions({ ...item, portions: fallback });
}

// Flagged default measure, falling back to the first one if none is flagged.
function getDefaultPortion(item) {
  const portions = getFoodPortions(item);
  return portions.find(p => p.isDefault) || portions[0];
}

// Multiply a measure's macros by an amount; calories are clamped at zero.
function scalePortion(portion, qty) {
  return {
    calories: Math.max(0, round1((portion.calories || 0) * qty)),
    p: round1((portion.p || 0) * qty),
    c: round1((portion.c || 0) * qty),
    f: round1((portion.f || 0) * qty)
  };
}

// Metadata line shown on search results: measure count + the default's macros.
function formatPortionSummary(item) {
  const portions = getFoodPortions(item);
  const def = portions.find(p => p.isDefault) || portions[0];
  const countLabel = portions.length === 1 ? '1 measure' : `${portions.length} measures`;
  return `${countLabel} • default: ${def.label} • ${buildMacroText(def)}`;
}

// Stable slug for a portion id: prefix-label-grams.
function makePortionId(prefix, label, grams) {
  return `${prefix}-${label}-${grams ?? 'na'}`.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

// Hide the modal, clear staged fields, and settle the pending openModal promise.
function closeModal(result) {
  const modal = document.getElementById('appModal');
  modal.classList.add('hidden');
  clearElement(document.getElementById('modalFields'));

  if (activeModalResolver) {
    const resolve = activeModalResolver;
    activeModalResolver = null;
    resolve(result);
  }
}

// Promise-based dialog. Field descriptors become inputs; the result is
// { confirmed, values } with values keyed by each field's `name`.
function openModal({ title, message, confirmText = 'OK', cancelText = 'Cancel', hideCancel = false, fields = [] }) {
  const modal = document.getElementById('appModal');
  const titleEl = document.getElementById('modalTitle');
  const messageEl = document.getElementById('modalMessage');
  const fieldsEl = document.getElementById('modalFields');
  const confirmBtn = document.getElementById('modalConfirmBtn');
  const cancelBtn = document.getElementById('modalCancelBtn');

  titleEl.textContent = title;
  messageEl.textContent = message || '';
  clearElement(fieldsEl);

  const inputs = fields.map(field => {
    const label = document.createElement('label');
    label.textContent = field.label;
    const input = createFieldInput(field);
    input.dataset.fieldName = field.name;
    label.appendChild(input);
    fieldsEl.appendChild(label);
    return input;
  });

  confirmBtn.textContent = confirmText;
  cancelBtn.textContent = cancelText;
  cancelBtn.classList.toggle('hidden', hideCancel);
  modal.classList.remove('hidden');

  return new Promise(resolve => {
    activeModalResolver = resolve;

    confirmBtn.onclick = () => {
      const values = Object.fromEntries(inputs.map(input => [input.dataset.fieldName, input.value]));
      closeModal({ confirmed: true, values });
    };

    cancelBtn.onclick = () => closeModal({ confirmed: false, values: {} });

    if (inputs[0]) inputs[0].focus();
    else confirmBtn.focus();
  });
}

// OK-only dialog used for errors and informational messages.
async function showAlert(message, title = 'Notice') {
  await openModal({ title, message, confirmText: 'OK', hideCancel: true });
}

// Yes/No dialog; resolves to a boolean.
async function showConfirm(message, title = 'Confirm', confirmText = 'Confirm') {
  const result = await openModal({ title, message, confirmText, cancelText: 'Cancel' });
  return result.confirmed;
}

// Single-field prompt: a positive quantity rounded to one decimal, or null.
async function showQuantityModal(title, message, value = '1') {
  const result = await openModal({
    title,
    message,
    confirmText: 'Save',
    fields: [{ name: 'quantity', label: 'Quantity', type: 'text', value, inputMode: 'decimal', placeholder: 'e.g. 1.5' }]
  });

  if (!result.confirmed) return null;
  const qty = round1(parseFloat(result.values.quantity));
  return qty > 0 ? qty : null;
}

// Measure + amount prompt. The select's values are indexes into the food's
// portions array; resolves to { qty, portion } or null when cancelled/invalid.
async function showPortionPickerModal({ title, message, item, confirmText = 'Log', defaultQty = '1' }) {
  const portions = getFoodPortions(item);
  const defaultPortion = portions.find(p => p.isDefault) || portions[0];
  const result = await openModal({
    title,
    message,
    confirmText,
    fields: [
      {
        name: 'portionIndex',
        label: 'Measure',
        type: 'select',
        value: String(Math.max(0, portions.indexOf(defaultPortion))),
        options: portions.map((portion, index) => ({
          value: String(index),
          label: `${portion.label} (${buildMacroText(portion)})`
        }))
      },
      { name: 'quantity', label: 'Amount', type: 'text', value: defaultQty, inputMode: 'decimal', placeholder: 'e.g. 1.5' }
    ]
  });

  if (!result.confirmed) return null;
  const qty = round1(parseFloat(result.values.quantity));
  const portion = portions[Number(result.values.portionIndex)] || defaultPortion;
  if (!(qty > 0) || !portion) return null;
  return { qty, portion };
}

// Wire up one-time listeners for controls that exist in the static HTML.
function bindStaticEvents() {
  document.getElementById('backupNowBtn').addEventListener('click', exportBackup);
  document.getElementById('backupLaterBtn').addEventListener('click', snoozeBackupBanner);
  document.getElementById('waterPlus8Btn').addEventListener('click', () => addWater(8));
  document.getElementById('waterPlus36Btn').addEventListener('click', () => addWater(36));
  document.getElementById('waterMinus8Btn').addEventListener('click', () => addWater(-8));
  document.getElementById('waterMinus36Btn').addEventListener('click', () => addWater(-36));
  document.getElementById('quickAddBtn').addEventListener('click', () => { void logQuickAdd(); });
  document.getElementById('quickCal').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void logQuickAdd();
    }
  });
  document.getElementById('scanToggleBtn').addEventListener('click', () => { void toggleBarcodeScanner(); });
  document.getElementById('searchFoodBtn').addEventListener('click', () => { void searchOnlineFood(); });
  document.getElementById('searchInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void searchOnlineFood();
    }
  });
  document.getElementById('searchIngredientBtn').addEventListener('click', () => { void searchRecipeIngredient(); });
  document.getElementById('ingSearchInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void searchRecipeIngredient();
    }
  });
  document.getElementById('addIngredientBtn').addEventListener('click', addIngredientToDraft);
  document.getElementById('saveCustomFoodBtn').addEventListener('click', () => { void saveCustomRecipe(); });
  document.getElementById('historyRange').addEventListener('change', renderHistory);
  document.getElementById('exportHistoryBtn').addEventListener('click', () => { void exportHistoryCSV(); });
  document.getElementById('logWeightBtn').addEventListener('click', logWeight);
  document.getElementById('goalCal').addEventListener('change', saveGoals);
  document.getElementById('goalWater').addEventListener('change', saveGoals);
  document.getElementById('usdaApiKey').addEventListener('change', saveGoals);
  document.getElementById('exportBackupBtn').addEventListener('click', exportBackup);
  document.getElementById('importBackupBtn').addEventListener('click', triggerImport);
  document.getElementById('importFileInput').addEventListener('change', (event) => { void importBackup(event); });
  document.getElementById('enableWeightRemindersBtn').addEventListener('click', () => { void requestWeightReminderPermission(); });
  document.getElementById('testWeightReminderBtn').addEventListener('click', () => { void showWeightReminderNotification(true); });
  document.getElementById('weightReminderEnabled').addEventListener('change', saveWeightReminderSettings);
  document.getElementById('weightReminderTime').addEventListener('change', saveWeightReminderSettings);
  document.getElementById('weightReminderMode').addEventListener('change', () => {
    syncWeightReminderModeUI();
    saveWeightReminderSettings();
  });
  document.getElementById('weightReminderInterval').addEventListener('change', saveWeightReminderSettings);
  document.querySelectorAll('[data-reminder-day]').forEach(el => {
    el.addEventListener('change', saveWeightReminderSettings);
  });
  document.getElementById('nav-today').addEventListener('click', () => switchTab('today'));
  document.getElementById('nav-search').addEventListener('click', () => switchTab('search'));
  document.getElementById('nav-history').addEventListener('click', () => switchTab('history'));
  document.getElementById('nav-weight').addEventListener('click', () => switchTab('weight'));
}

// Pre-select the meal slot dropdown based on the current hour of the day
function setDefaultMealByTime() {
  const hr = new Date().getHours();
  const sel = document.getElementById('targetMealSelect');
  if (hr < 11) sel.value = 'Breakfast';
  else if (hr < 15) sel.value = 'Lunch';
  else if (hr < 21) sel.value = 'Dinner';
  else sel.value = 'Snacks';
}
setDefaultMealByTime();

// Persist current state to localStorage and refresh all visible UI components
function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  renderAll();
}

// Retrieve or initialize the log object for a given "YYYY-MM-DD" date string
function getDayLog(dateStr) {
  if (!state.logs[dateStr]) state.logs[dateStr] = { water: 0, foods: [] };
  return state.logs[dateStr];
}

// Calculate the previous calendar day's "YYYY-MM-DD" string (used by Copy Yesterday)
function getYesterdayDateStr(dateStr) {
  const parts = dateStr.split('-').map(Number);
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  d.setDate(d.getDate() - 1);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

// =========================================================================
// 2. TAB NAVIGATION & DATE JUMPING
// =========================================================================
function switchTab(tab, preselectedMeal) {
  // Stop camera stream automatically if leaving the Food tab
  if (tab !== 'search' && scannerActive) stopBarcodeScanner();

  // If "+ Add" was clicked inside a specific meal card, pre-select that meal
  if (preselectedMeal && MEAL_SLOTS.includes(preselectedMeal)) {
    document.getElementById('targetMealSelect').value = preselectedMeal;
  }

  // Show active tab panel and highlight active bottom nav button
  ['today', 'search', 'history', 'weight'].forEach(t => {
    document.getElementById(`tab-${t}`).classList.toggle('hidden', t !== tab);
    document.getElementById(`nav-${t}`).classList.toggle('active', t === tab);
  });

  // Redraw canvas charts when their parent tabs become visible
  if (tab === 'history') renderHistory();
  if (tab === 'weight') drawWeightChart();
}

// Navigate from a History list row straight to that date on the Today tab
function jumpToDate(dateStr) {
  dateInput.value = dateStr;
  renderAll();
  switchTab('today');
}

// =========================================================================
// 3. BACKUP REMINDER, JSON EXPORT/IMPORT & CSV SPREADSHEET EXPORT
// =========================================================================
function checkBackupReminder() {
  const banner = document.getElementById('backupBanner');
  const text = document.getElementById('backupBannerText');
  const now = Date.now();
  const hasData = Object.keys(state.logs).length > 0 || state.weights.length > 0 || state.customFoods.length > 0;

  // Hide banner if user has no logs yet or snoozed the reminder within the last 24h
  if (!hasData || (state.bannerSnoozedUntil && now < state.bannerSnoozedUntil)) {
    banner.classList.add('hidden');
    return;
  }

  if (!state.lastBackup) {
    text.textContent = 'Backup reminder: You have not exported a local JSON backup yet.';
    banner.classList.remove('hidden');
  } else if (now - state.lastBackup >= SEVEN_DAYS_MS) {
    const daysAgo = Math.floor((now - state.lastBackup) / (24 * 60 * 60 * 1000));
    text.textContent = `Weekly reminder: Last backup was ${daysAgo} day${daysAgo === 1 ? '' : 's'} ago.`;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }
}

// Snooze the backup warning banner for 24 hours
function snoozeBackupBanner() {
  state.bannerSnoozedUntil = Date.now() + (24 * 60 * 60 * 1000);
  saveState();
}

// Download full app state (logs, recipes, weights, goals, settings) as a JSON file
function exportBackup() {
  state.lastBackup = Date.now();
  state.bannerSnoozedUntil = 0;
  saveState();

  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `nutritrack-backup-${dateInput.value}.json`;
  a.click();
}

// Open the hidden native file picker for JSON restore
function triggerImport() {
  document.getElementById('importFileInput').click();
}

// Validate and restore state from a user-selected JSON backup file
async function importBackup(event) {
  const file = event.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = async function(e) {
    try {
      const imported = JSON.parse(e.target.result);
      // Verify expected top-level keys before overwriting local storage
      if (typeof imported !== 'object' || !imported.goals || !imported.logs || !Array.isArray(imported.weights)) {
        await showAlert('Invalid backup file format. Please select a valid NutriTrack JSON export.', 'Invalid Backup');
        return;
      }
      const confirmed = await showConfirm('Restore data from this backup? This will replace your current on-device logs with the imported file.', 'Restore Backup', 'Restore');
      if (!confirmed) return;

      state = mergeStateDefaults({ ...imported, lastBackup: Date.now(), bannerSnoozedUntil: 0 });
      saveState();
      renderHistory();
      drawWeightChart();
      await showAlert('Backup restored successfully.', 'Backup Restored');
    } catch {
      await showAlert('Could not read JSON file. Make sure the file is not corrupted.', 'Import Failed');
    } finally {
      event.target.value = '';
    }
  };
  reader.readAsText(file);
}

// Export historical daily summaries (matching the selected History range) as a CSV spreadsheet
async function exportHistoryCSV() {
  const rows = getHistoricalSummaries();
  if (rows.length === 0) {
    await showAlert('No logged days available to export for the selected date range.', 'Nothing To Export');
    return;
  }

  // CSV column headers
  const headers = [
    'Date',
    'Calories (kcal)',
    'Calorie Goal (kcal)',
    'Protein (g)',
    'Carbs (g)',
    'Fat (g)',
    'Water (oz)',
    'Water Goal (oz)',
    'Weight (lbs)'
  ];

  // Map each day's summary to a CSV row
  const csvLines = [headers.join(',')];
  rows.forEach(r => {
    const line = [
      r.date,
      r.cal,
      state.goals.calories || 2000,
      r.p,
      r.c,
      r.f,
      r.water,
      state.goals.water || 80,
      r.weight !== undefined ? r.weight : ''
    ];
    csvLines.push(line.join(','));
  });

  // Trigger file download as .csv
  const rangeTag = document.getElementById('historyRange').value;
  const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `nutritrack-history-${rangeTag}-${dateInput.value}.csv`;
  a.click();
}

// =========================================================================
// 4. WATER TRACKING, QUICK-ADD & COPY YESTERDAY'S MEAL
// =========================================================================
// Adjust water for the selected date, clamped so it never goes below zero.
function addWater(oz) {
  const day = getDayLog(dateInput.value);
  day.water = Math.max(0, day.water + oz);
  saveState();
}

// Log a one-off calorie/macro entry directly to the selected meal slot
async function logQuickAdd() {
  const calRaw = document.getElementById('quickCal').value;
  const cal = parseFloat(calRaw);
  if (calRaw === '' || isNaN(cal) || cal < 0) {
    await showAlert('Enter a valid calorie amount (0 or higher).', 'Invalid Calories');
    return;
  }

  const name = document.getElementById('quickName').value.trim() || 'Quick Entry';
  const p = round1(parseFloat(document.getElementById('quickP').value) || 0);
  const c = round1(parseFloat(document.getElementById('quickC').value) || 0);
  const f = round1(parseFloat(document.getElementById('quickF').value) || 0);
  const selectedMeal = document.getElementById('targetMealSelect').value || 'Breakfast';

  const day = getDayLog(dateInput.value);
  day.foods.push({
    meal: selectedMeal,
    name,
    calories: round1(cal),
    p,
    c,
    f
  });

  // Clear Quick-Add inputs after logging
  ['quickName', 'quickCal', 'quickP', 'quickC', 'quickF'].forEach(id => {
    document.getElementById(id).value = '';
  });

  saveState();
  switchTab('today');
}

// Duplicate all items from yesterday's matching meal slot into the active date
async function copyYesterdayMeal(mealName) {
  const yDate = getYesterdayDateStr(dateInput.value);
  const yLog = state.logs[yDate];
  if (!yLog || !Array.isArray(yLog.foods)) {
    await showAlert(`No foods logged yesterday (${yDate}).`, 'Nothing To Copy');
    return;
  }
  const itemsToCopy = yLog.foods.filter(f => (f.meal || 'Snacks') === mealName);
  if (itemsToCopy.length === 0) {
    await showAlert(`No ${mealName} items found on ${yDate}.`, 'Nothing To Copy');
    return;
  }
  const todayLog = getDayLog(dateInput.value);
  itemsToCopy.forEach(item => {
    todayLog.foods.push({ ...item, meal: mealName });
  });
  saveState();
}

// =========================================================================
// 5. UNIFIED MULTI-DATABASE FOOD SEARCH (CUSTOM + USDA + OPEN FOOD FACTS)
// =========================================================================
// Normalize a saved recipe so search/logging see consistent measures and
// one-decimal macros derived from its default portion.
function normalizeCustomFood(cf) {
  const portions = getFoodPortions({
    serving: cf.serving || '1 serving',
    calories: cf.calories || 0,
    p: cf.p || 0,
    c: cf.c || 0,
    f: cf.f || 0,
    portions: cf.portions
  });
  const def = portions.find(p => p.isDefault) || portions[0];
  return {
    ...cf,
    serving: def?.label || cf.serving || '1 serving',
    calories: round1(def?.calories || 0),
    p: roundMacro(def?.p || 0),
    c: roundMacro(def?.c || 0),
    f: roundMacro(def?.f || 0),
    portions
  };
}

// Case-insensitive match on recipe name or ingredient list, tagged source 'Custom'.
function searchLocalCustomFoods(query) {
  const q = query.toLowerCase();
  return state.customFoods
    .map(normalizeCustomFood)
    .filter(cf => cf.name.toLowerCase().includes(q) || (cf.ingredients && cf.ingredients.toLowerCase().includes(q)))
    .map(cf => ({
      ...cf,
      source: 'Custom'
    }));
}

// Build OFF measures from nutriments: a 100 g baseline when per-100 values
// exist, plus a serving measure (direct serving nutrients, else scaled per-100).
function buildOpenFoodFactsPortions(p) {
  const n = p.nutriments || {};
  const per100 = {
    calories: Number(n['energy-kcal_100g']),
    p: Number(n.proteins_100g),
    c: Number(n.carbohydrates_100g),
    f: Number(n.fat_100g)
  };
  const hasPer100 = Object.values(per100).every(v => Number.isFinite(v));
  const portions = [];

  if (hasPer100) {
    portions.push(normalizePortion({
      id: makePortionId('off', '100g', 100),
      label: '100 g',
      grams: 100,
      calories: per100.calories,
      p: per100.p,
      c: per100.c,
      f: per100.f
    }, '100 g'));
  }

  const servingQty = Number(p.serving_quantity);
  const servingLabel = (p.serving_size || '').trim();
  const hasServingNutrients = ['energy-kcal_serving', 'proteins_serving', 'carbohydrates_serving', 'fat_serving']
    .some(k => Number.isFinite(Number(n[k])));

  if (servingLabel || Number.isFinite(servingQty) || hasServingNutrients) {
    const servingCalories = Number.isFinite(Number(n['energy-kcal_serving']))
      ? Number(n['energy-kcal_serving'])
      : (hasPer100 && Number.isFinite(servingQty) ? (per100.calories * servingQty) / 100 : NaN);
    const servingP = Number.isFinite(Number(n.proteins_serving))
      ? Number(n.proteins_serving)
      : (hasPer100 && Number.isFinite(servingQty) ? (per100.p * servingQty) / 100 : NaN);
    const servingC = Number.isFinite(Number(n.carbohydrates_serving))
      ? Number(n.carbohydrates_serving)
      : (hasPer100 && Number.isFinite(servingQty) ? (per100.c * servingQty) / 100 : NaN);
    const servingF = Number.isFinite(Number(n.fat_serving))
      ? Number(n.fat_serving)
      : (hasPer100 && Number.isFinite(servingQty) ? (per100.f * servingQty) / 100 : NaN);

    if ([servingCalories, servingP, servingC, servingF].every(v => Number.isFinite(v))) {
      const grams = Number.isFinite(servingQty) ? servingQty : null;
      const label = servingLabel
        ? (grams && !/[\d.]+\s*g\b/i.test(servingLabel) ? `1 serving (${servingLabel}, ${grams} g)` : `1 serving (${servingLabel})`)
        : (grams ? `1 serving (${grams} g)` : '1 serving');
      portions.push(normalizePortion({
        id: makePortionId('off', label, grams),
        label,
        grams,
        calories: servingCalories,
        p: servingP,
        c: servingC,
        f: servingF,
        isDefault: true
      }, label));
    }
  }

  const cleaned = dedupePortions(portions.filter(Boolean));
  if (cleaned.length && !cleaned.some(p => p.isDefault)) {
    // Prefer serving when available, otherwise 100g
    const serving = cleaned.find(p => /serving/i.test(p.label));
    (serving || cleaned[0]).isDefault = true;
  }
  return cleaned;
}

// Map an OFF product to the app's item shape; null when no usable measures.
// Top-level macros mirror the default portion for quick display.
function mapOpenFoodFactsProduct(p) {
  const portions = buildOpenFoodFactsPortions(p);
  if (!portions.length) return null;
  const def = portions.find(portion => portion.isDefault) || portions[0];
  return {
    name: `${p.product_name}${p.brands ? ' (' + p.brands + ')' : ''}`,
    source: 'OFF',
    portions,
    serving: def.label,
    calories: round1(def.calories),
    p: round1(def.p),
    c: round1(def.c),
    f: round1(def.f)
  };
}

// Try two OFF endpoints in sequence; the second is a fallback for the first.
async function fetchOpenFoodFacts(query) {
  const headers = { 'User-Agent': 'NutriTrackLocal/1.0 (Personal Web App)' };
  const endpoints = [
    `https://search.openfoodfacts.org/search?q=${encodeURIComponent(query)}&page_size=8&fields=product_name,brands,serving_size,serving_quantity,nutriments`,
    `https://world.openfoodfacts.org/api/v2/search?search_terms=${encodeURIComponent(query)}&page_size=8&fields=product_name,brands,serving_size,serving_quantity,nutriments`
  ];

  let data = null;
  let lastErr = '';

  for (const url of endpoints) {
    try {
      const res = await fetch(url, { headers });
      if (!res.ok) {
        lastErr = `HTTP ${res.status}`;
        continue;
      }
      data = await res.json();
      break;
    } catch (err) {
      lastErr = err.message || 'Network failure';
    }
  }

  // Both endpoints failed; surface the last error to queryAllFoodDatabases.
  if (!data) throw new Error(`OFF (${lastErr})`);

  // v2 search uses `hits`, the older endpoint uses `products`.
  const rawList = data.hits || data.products || [];
  return rawList
    .filter(p => p.product_name && p.nutriments)
    .map(mapOpenFoodFactsProduct)
    .filter(Boolean);
}

// USDA FDC nutrients are per 100 g; scale them into every reported household
// measure (foodPortions) and the servingSize when it is gram-based.
function buildUsdaPortions(food, base) {
  const portions = [];
  portions.push(normalizePortion({
    id: makePortionId('usda', '100g', 100),
    label: '100 g',
    grams: 100,
    calories: base.calories,
    p: base.p,
    c: base.c,
    f: base.f,
    isDefault: true
  }, '100 g'));

  const foodPortions = Array.isArray(food.foodPortions) ? food.foodPortions : [];
  foodPortions.forEach((fp, idx) => {
    const grams = Number(fp.gramWeight);
    if (!Number.isFinite(grams) || grams <= 0) return;
    const amount = Number(fp.amount) || 1;
    const unit = fp.measureUnit?.name || fp.measureUnit?.abbreviation || '';
    const modifier = (fp.modifier || fp.portionDescription || fp.householdServingFullText || '').trim();
    const qtyLabel = Number.isInteger(amount) ? String(amount) : String(amount);
    const baseLabel = [qtyLabel, unit, modifier].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim() || `Portion ${idx + 1}`;
    const label = `${baseLabel} (${formatNumber1(grams)} g)`;
    portions.push(normalizePortion({
      id: makePortionId('usda', baseLabel, grams),
      label,
      grams,
      calories: (base.calories * grams) / 100,
      p: (base.p * grams) / 100,
      c: (base.c * grams) / 100,
      f: (base.f * grams) / 100
    }, label));
  });

  const servingSize = Number(food.servingSize);
  const servingUnit = (food.servingSizeUnit || '').toLowerCase();
  if (Number.isFinite(servingSize) && servingSize > 0 && ['g', 'grm', 'gram', 'grams'].includes(servingUnit)) {
    const household = (food.householdServingFullText || '').trim();
    const label = household ? `1 serving (${household}, ${servingSize} g)` : `1 serving (${servingSize} g)`;
    portions.push(normalizePortion({
      id: makePortionId('usda', label, servingSize),
      label,
      grams: servingSize,
      calories: (base.calories * servingSize) / 100,
      p: (base.p * servingSize) / 100,
      c: (base.c * servingSize) / 100,
      f: (base.f * servingSize) / 100
    }, label));
  }

  const cleaned = dedupePortions(portions.filter(Boolean));
  if (cleaned.length && !cleaned.some(p => p.isDefault)) cleaned[0].isDefault = true;
  return cleaned;
}

// Search FDC; falls back to the public DEMO_KEY when no key is configured.
async function fetchUSDAFoods(query) {
  const apiKey = (state.usdaApiKey || '').trim() || 'DEMO_KEY';
  const res = await fetch(`https://api.nal.usda.gov/fdc/v1/foods/search?query=${encodeURIComponent(query)}&pageSize=8&api_key=${encodeURIComponent(apiKey)}`);
  if (!res.ok) throw new Error(`USDA (HTTP ${res.status})`);
  const data = await res.json();

  return (data.foods || []).map(f => {
    // FDC nutrient numbers: 208 kcal, 203 protein, 205 carbs, 204 fat.
    const getN = (num) => {
      const nutrient = (f.foodNutrients || []).find(n => String(n.nutrientNumber) === String(num));
      return Number(nutrient?.value || 0);
    };
    const base = { calories: getN('208'), p: getN('203'), c: getN('205'), f: getN('204') };
    const portions = buildUsdaPortions(f, base);
    const def = portions.find(portion => portion.isDefault) || portions[0];
    return {
      name: f.description,
      source: 'USDA',
      portions,
      serving: def.label,
      calories: round1(def.calories),
      p: round1(def.p),
      c: round1(def.c),
      f: round1(def.f)
    };
  });
}

// Queries Local Custom Recipes, USDA, and Open Food Facts simultaneously
async function queryAllFoodDatabases(query) {
  const localMatches = searchLocalCustomFoods(query);

  const [usdaResult, offResult] = await Promise.allSettled([
    fetchUSDAFoods(query),
    fetchOpenFoodFacts(query)
  ]);

  const combined = [...localMatches];
  const warnings = [];

  if (usdaResult.status === 'fulfilled') {
    combined.push(...usdaResult.value);
  } else {
    warnings.push('USDA unavailable');
  }

  if (offResult.status === 'fulfilled') {
    combined.push(...offResult.value);
  } else {
    warnings.push('Open Food Facts unavailable');
  }

  return { items: combined, warnings };
}

// Search all databases and render results for direct daily logging
async function searchOnlineFood() {
  const query = document.getElementById('searchInput').value.trim();
  const status = document.getElementById('searchStatus');
  const resultsDiv = document.getElementById('searchResults');
  if (!query) return;

  status.textContent = 'Searching all databases...';
  clearElement(resultsDiv);

  const { items, warnings } = await queryAllFoodDatabases(query);

  if (!items.length) {
    status.textContent = warnings.length
      ? `No results found (${warnings.join(', ')}).`
      : 'No matching items found across any database.';
    return;
  }

  const warnNote = warnings.length ? ` • Note: ${warnings.join(', ')}` : '';
  status.textContent = `Found ${items.length} results across databases${warnNote}:`;

  items.forEach(item => {
    const row = document.createElement('div');
    row.className = 'list-item';

    const info = document.createElement('div');
    const title = document.createElement('div');
    const strong = document.createElement('strong');
    strong.textContent = item.name;
    title.appendChild(strong);

    const meta = document.createElement('div');
    meta.className = 'item-meta';
    meta.textContent = `[${item.source}] ${formatPortionSummary(item)}`;
    info.append(title, meta);

    row.appendChild(info);
    row.appendChild(createButton('Log', 'btn btn-sm', () => { void logFoodItem(item); }));
    resultsDiv.appendChild(row);
  });
}

// Prompt for measure + amount and append a food item to the active date & meal slot
async function logFoodItem(item) {
  const selectedMeal = document.getElementById('targetMealSelect').value || 'Breakfast';
  const selection = await showPortionPickerModal({
    title: 'Log Food',
    message: `Choose a measure and amount for ${item.name} to log to ${selectedMeal}.`,
    item,
    confirmText: 'Log',
    defaultQty: '1'
  });
  if (!selection) return;

  const { qty, portion } = selection;
  const scaled = scalePortion(portion, qty);
  const day = getDayLog(dateInput.value);
  day.foods.push({
    meal: selectedMeal,
    name: `${item.name} (${formatQty(qty)} x ${portion.label})`,
    baseName: item.name,
    quantity: round1(qty),
    portionLabel: portion.label,
    basePerUnit: {
      calories: round1(portion.calories),
      p: round1(portion.p),
      c: round1(portion.c),
      f: round1(portion.f)
    },
    calories: scaled.calories,
    p: scaled.p,
    c: scaled.c,
    f: scaled.f
  });
  saveState();
  switchTab('today');
}

// Remove a logged food item by its index in the active day's foods array
function removeFood(idx) {
  getDayLog(dateInput.value).foods.splice(idx, 1);
  saveState();
}

// Read an amount from a log entry: explicit `quantity` first, then the legacy
// "(N x ...)" suffix baked into the name; assumes 1 if neither is present.
function parseLoggedQuantity(item) {
  if (Number.isFinite(Number(item?.quantity)) && Number(item.quantity) > 0) return round1(Number(item.quantity));
  const match = String(item?.name || '').match(/\(([\d.]+)\s*x\s+/i);
  if (match) {
    const qty = parseFloat(match[1]);
    if (qty > 0) return round1(qty);
  }
  return 1;
}

// Prefer the stored base name; fall back to stripping the legacy quantity suffix.
function getLoggedBaseName(item) {
  if (item?.baseName) return item.baseName;
  const name = String(item?.name || 'Quick Entry');
  const stripped = name.replace(/\s*\([\d.]+\s*x\s+.*\)\s*$/i, '').trim();
  return stripped || name;
}

// Edit a logged entry. A changed quantity recomputes macros from stored
// per-unit values; otherwise manual macro edits update per-unit to match.
async function editFood(idx) {
  const item = getDayLog(dateInput.value).foods[idx];
  if (!item) return;

  const existingQty = parseLoggedQuantity(item);
  const basePerUnit = item.basePerUnit && typeof item.basePerUnit === 'object'
    ? {
        calories: Number(item.basePerUnit.calories) || 0,
        p: Number(item.basePerUnit.p) || 0,
        c: Number(item.basePerUnit.c) || 0,
        f: Number(item.basePerUnit.f) || 0
      }
    : {
        calories: (Number(item.calories) || 0) / existingQty,
        p: (Number(item.p) || 0) / existingQty,
        c: (Number(item.c) || 0) / existingQty,
        f: (Number(item.f) || 0) / existingQty
      };
  const portionLabel = item.portionLabel || (String(item.name).match(/\([\d.]+\s*x\s+(.*)\)\s*$/i)?.[1] || 'serving');

  const result = await openModal({
    title: 'Edit Food Entry',
    message: 'Update meal, quantity, or details. Changing quantity recalculates calories/macros from the logged portion.',
    confirmText: 'Save',
    fields: [
      { name: 'meal', label: 'Meal', type: 'select', value: item.meal || 'Snacks', options: MEAL_SLOTS },
      { name: 'name', label: 'Label', type: 'text', value: getLoggedBaseName(item) },
      { name: 'quantity', label: `Quantity (${portionLabel})`, type: 'text', value: formatQty(existingQty), inputMode: 'decimal', placeholder: 'e.g. 1.5' },
      { name: 'calories', label: 'Calories', type: 'text', value: formatNumber1(item.calories), inputMode: 'decimal' },
      { name: 'p', label: 'Protein (g)', type: 'text', value: formatNumber1(item.p), inputMode: 'decimal' },
      { name: 'c', label: 'Carbs (g)', type: 'text', value: formatNumber1(item.c), inputMode: 'decimal' },
      { name: 'f', label: 'Fat (g)', type: 'text', value: formatNumber1(item.f), inputMode: 'decimal' }
    ]
  });

  if (!result.confirmed) return;

  const nextMeal = result.values.meal || 'Snacks';
  const nextName = result.values.name.trim() || 'Quick Entry';
  const nextQtyRaw = parseFloat(result.values.quantity);
  const nextQty = nextQtyRaw > 0 ? round1(nextQtyRaw) : existingQty;
  const qtyChanged = Math.abs(nextQty - existingQty) > 0.0001;

  item.meal = nextMeal;
  item.baseName = nextName;
  item.quantity = nextQty;
  item.portionLabel = portionLabel;
  item.basePerUnit = basePerUnit;

  if (qtyChanged) {
    const scaled = scalePortion(basePerUnit, nextQty);
    item.calories = scaled.calories;
    item.p = scaled.p;
    item.c = scaled.c;
    item.f = scaled.f;
  } else {
    item.calories = Math.max(0, round1(parseFloat(result.values.calories) || 0));
    item.p = Math.max(0, round1(parseFloat(result.values.p) || 0));
    item.c = Math.max(0, round1(parseFloat(result.values.c) || 0));
    item.f = Math.max(0, round1(parseFloat(result.values.f) || 0));
    // Keep per-unit in sync if macros were manually adjusted without changing quantity
    item.basePerUnit = {
      calories: round1((Number(item.calories) || 0) / nextQty),
      p: round1((Number(item.p) || 0) / nextQty),
      c: round1((Number(item.c) || 0) / nextQty),
      f: round1((Number(item.f) || 0) / nextQty)
    };
  }

  item.name = `${nextName} (${formatQty(nextQty)} x ${portionLabel})`;
  saveState();
}

// Append a shallow copy of an entry to the same day's log.
function duplicateFood(idx) {
  const item = getDayLog(dateInput.value).foods[idx];
  if (!item) return;
  getDayLog(dateInput.value).foods.push({ ...item });
  saveState();
}

// =========================================================================
// 6. CAMERA UPC BARCODE SCANNER (NATIVE ANDROID + IOS SAFARI FALLBACK)
// =========================================================================
async function toggleBarcodeScanner() {
  if (scannerActive) {
    stopBarcodeScanner();
  } else {
    await startBarcodeScanner();
  }
}

async function startBarcodeScanner() {
  const status = document.getElementById('scanStatus');
  const container = document.getElementById('scannerContainer');
  const btn = document.getElementById('scanToggleBtn');
  const videoEl = document.getElementById('scannerVideo');
  const guideEl = document.getElementById('scanGuide');
  const fallbackEl = document.getElementById('fallbackScannerReader');

  // Browser security blocks getUserMedia camera access on non-HTTPS origins
  if (!window.isSecureContext) {
    status.textContent = 'Camera access requires HTTPS (host on GitHub Pages/Netlify) or localhost.';
    return;
  }

  container.classList.remove('hidden');
  btn.textContent = 'Stop Camera';
  btn.classList.remove('btn-blue');
  btn.classList.add('btn-danger');
  scannerActive = true;
  status.textContent = 'Starting rear camera...';

  // Path A: Native hardware-accelerated BarcodeDetector API (supported on Android Chrome)
  if ('BarcodeDetector' in window) {
    try {
      videoEl.classList.remove('hidden');
      guideEl.classList.remove('hidden');
      clearElement(fallbackEl);

      mediaStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false
      });
      videoEl.srcObject = mediaStream;
      await videoEl.play();

      const detector = new BarcodeDetector({
        formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128']
      });
      status.textContent = 'Scanning... Align UPC barcode inside the frame.';

      // Poll video frames every 250ms until a barcode is detected
      const detectFrame = async () => {
        if (!scannerActive) return;
        try {
          const barcodes = await detector.detect(videoEl);
          if (barcodes.length > 0 && barcodes[0].rawValue) {
            const code = barcodes[0].rawValue.trim();
            stopBarcodeScanner();
            await lookupBarcodeProduct(code);
            return;
          }
        } catch (_) {}
        scanLoopTimer = setTimeout(detectFrame, 250);
      };
      detectFrame();
      return;
    } catch (err) {
      stopBarcodeScanner();
      status.textContent = 'Camera permission denied or unavailable.';
      return;
    }
  }

  // Path B: Lightweight html5-qrcode library loaded on demand for iOS Safari
  videoEl.classList.add('hidden');
  guideEl.classList.add('hidden');
  status.textContent = 'Loading iOS barcode scanner...';

  try {
    if (!window.Html5Qrcode) {
      await new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js';
        s.onload = resolve;
        s.onerror = reject;
        document.head.appendChild(s);
      });
    }
    html5QrInstance = new Html5Qrcode('fallbackScannerReader');
    await html5QrInstance.start(
      { facingMode: 'environment' },
      { fps: 10, qrbox: { width: 250, height: 120 } },
      async (decodedText) => {
        const code = decodedText.trim();
        await stopBarcodeScanner();
        await lookupBarcodeProduct(code);
      },
      () => {}
    );
    status.textContent = 'Scanning... Align UPC barcode inside the box.';
  } catch (err) {
    stopBarcodeScanner();
    status.textContent = 'Could not start camera scanner on this browser.';
  }
}

// Cleanly release camera tracks and reset scanner UI
async function stopBarcodeScanner() {
  scannerActive = false;
  if (scanLoopTimer) {
    clearTimeout(scanLoopTimer);
    scanLoopTimer = null;
  }
  if (mediaStream) {
    mediaStream.getTracks().forEach(t => t.stop());
    mediaStream = null;
  }
  const videoEl = document.getElementById('scannerVideo');
  if (videoEl) videoEl.srcObject = null;

  if (html5QrInstance) {
    try {
      await html5QrInstance.stop();
      html5QrInstance.clear();
    } catch (_) {}
    html5QrInstance = null;
  }

  document.getElementById('scannerContainer').classList.add('hidden');
  const btn = document.getElementById('scanToggleBtn');
  btn.textContent = 'Scan Barcode';
  btn.classList.remove('btn-danger');
  btn.classList.add('btn-blue');
}

// Query Open Food Facts product v2 endpoint by scanned UPC/EAN barcode
async function lookupBarcodeProduct(barcode) {
  const status = document.getElementById('scanStatus');
  const resultDiv = document.getElementById('scanResult');
  status.textContent = `Scanned UPC ${barcode}. Fetching Open Food Facts...`;
  clearElement(resultDiv);

  try {
    const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(barcode)}.json`);
    const data = await res.json();

    if (data.status !== 1 || !data.product) {
      status.textContent = `Barcode ${barcode} was not found in Open Food Facts.`;
      return;
    }

    const p = data.product;
    const item = mapOpenFoodFactsProduct({
      ...p,
      product_name: p.product_name || 'Scanned Item'
    });
    if (!item) {
      status.textContent = `Barcode ${barcode} was found, but no usable nutrition measures were available.`;
      return;
    }

    status.textContent = `Matched UPC ${barcode}:`;
    const row = document.createElement('div');
    row.className = 'list-item';

    const info = document.createElement('div');
    const title = document.createElement('div');
    const strong = document.createElement('strong');
    strong.textContent = item.name;
    title.appendChild(strong);
    const meta = document.createElement('div');
    meta.className = 'item-meta';
    meta.textContent = formatPortionSummary(item);
    info.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'item-actions';
    actions.append(
      createButton('+ Recipe', 'btn btn-sm btn-outline', () => { void addScannedToRecipe(item); }),
      createButton('Log', 'btn btn-sm', () => { void logFoodItem(item); })
    );

    row.append(info, actions);
    resultDiv.appendChild(row);
  } catch (err) {
    status.textContent = `Error looking up barcode ${barcode}. Check your internet connection.`;
  }
}

// Send a scanned barcode product directly into the Custom Recipe Builder
async function addScannedToRecipe(item) {
  await addOnlineFoodAsIngredient(item);
  document.getElementById('recipeName').scrollIntoView({ behavior: 'smooth' });
}

// =========================================================================
// 7. CUSTOM FOOD / MULTI-INGREDIENT RECIPE BUILDER
// =========================================================================
async function searchRecipeIngredient() {
  const query = document.getElementById('ingSearchInput').value.trim();
  const status = document.getElementById('ingSearchStatus');
  const resultsDiv = document.getElementById('ingSearchResults');
  if (!query) return;

  status.textContent = 'Searching all databases for ingredients...';
  clearElement(resultsDiv);

  const { items, warnings } = await queryAllFoodDatabases(query);

  if (!items.length) {
    status.textContent = warnings.length
      ? `No ingredients found (${warnings.join(', ')}).`
      : 'No matching ingredients found.';
    return;
  }

  status.textContent = 'Tap + Add to choose measure and include in recipe:';
  items.slice(0, 10).forEach(item => {
    const row = document.createElement('div');
    row.className = 'list-item';

    const info = document.createElement('div');
    const title = document.createElement('div');
    title.style.fontSize = '0.88rem';
    const strong = document.createElement('strong');
    strong.textContent = item.name;
    title.appendChild(strong);

    const meta = document.createElement('div');
    meta.className = 'item-meta';
    meta.textContent = `[${item.source}] ${formatPortionSummary(item)}`;
    info.append(title, meta);

    row.appendChild(info);
    row.appendChild(createButton('+ Add', 'btn btn-sm btn-blue', () => { void addOnlineFoodAsIngredient(item); }));
    resultsDiv.appendChild(row);
  });
}

// Scale an online food result by selected measure and append it to the draft recipe
async function addOnlineFoodAsIngredient(item) {
  const selection = await showPortionPickerModal({
    title: 'Add Ingredient',
    message: `Choose a measure and amount for ${item.name} to include in the full recipe.`,
    item,
    confirmText: 'Add',
    defaultQty: '1'
  });
  if (!selection) return;

  const { qty, portion } = selection;
  const scaled = scalePortion(portion, qty);
  draftIngredients.push({
    name: `${item.name} (${formatQty(qty)} x ${portion.label})`,
    cal: scaled.calories,
    p: scaled.p,
    c: scaled.c,
    f: scaled.f
  });
  renderDraftIngredients();
}

// Add a manually typed ingredient to the draft recipe
function addIngredientToDraft() {
  const name = document.getElementById('ingName').value.trim();
  const cal = round1(parseFloat(document.getElementById('ingCal').value) || 0);
  const p = round1(parseFloat(document.getElementById('ingP').value) || 0);
  const c = round1(parseFloat(document.getElementById('ingC').value) || 0);
  const f = round1(parseFloat(document.getElementById('ingF').value) || 0);
  if (!name) return;

  draftIngredients.push({ name, cal, p, c, f });
  ['ingName', 'ingCal', 'ingP', 'ingC', 'ingF'].forEach(id => document.getElementById(id).value = '');
  renderDraftIngredients();
}

// Render the list of staged ingredients and show total batch calories/macros
function renderDraftIngredients() {
  const div = document.getElementById('draftIngredients');
  const summary = document.getElementById('recipeDraftSummary');

  if (draftIngredients.length === 0) {
    summary.textContent = '';
    clearElement(div);
    return;
  }

  const totals = draftIngredients.reduce((acc, cur) => ({
    cal: acc.cal + cur.cal, p: acc.p + cur.p, c: acc.c + cur.c, f: acc.f + cur.f
  }), { cal: 0, p: 0, c: 0, f: 0 });

  summary.textContent = `Batch Total: ${formatNumber1(totals.cal)} kcal | P: ${formatNumber1(totals.p)}g C: ${formatNumber1(totals.c)}g F: ${formatNumber1(totals.f)}g`;
  clearElement(div);

  draftIngredients.forEach((ing, i) => {
    const row = document.createElement('div');
    row.className = 'list-item';
    const meta = document.createElement('span');
    meta.className = 'item-meta';
    meta.textContent = `${ing.name} — ${formatNumber1(ing.cal)} kcal (P:${formatNumber1(ing.p)}g C:${formatNumber1(ing.c)}g F:${formatNumber1(ing.f)}g)`;
    row.appendChild(meta);
    row.appendChild(createButton('×', 'btn btn-sm btn-danger', () => {
      draftIngredients.splice(i, 1);
      renderDraftIngredients();
    }));
    div.appendChild(row);
  });
}

// Divide total recipe batch macros by servings and save to state.customFoods
async function saveCustomRecipe() {
  const name = document.getElementById('recipeName').value.trim();
  const servings = parseFloat(document.getElementById('recipeServings').value) || 1;
  if (!name || draftIngredients.length === 0) {
    await showAlert('Enter a recipe name and at least one ingredient.', 'Incomplete Recipe');
    return;
  }

  const totals = draftIngredients.reduce((acc, cur) => ({
    cal: acc.cal + cur.cal, p: acc.p + cur.p, c: acc.c + cur.c, f: acc.f + cur.f
  }), { cal: 0, p: 0, c: 0, f: 0 });

  const perServing = {
    calories: totals.cal / servings,
    p: totals.p / servings,
    c: totals.c / servings,
    f: totals.f / servings
  };
  const servingLabel = `1/${formatQty(servings)} recipe`;
  state.customFoods.push({
    name,
    serving: servingLabel,
    calories: round1(perServing.calories),
    p: round1(perServing.p),
    c: round1(perServing.c),
    f: round1(perServing.f),
    portions: [normalizePortion({
      id: makePortionId('custom', servingLabel, null),
      label: servingLabel,
      calories: perServing.calories,
      p: perServing.p,
      c: perServing.c,
      f: perServing.f,
      isDefault: true
    }, servingLabel)],
    ingredients: draftIngredients.map(i => i.name).join(', ')
  });

  // Reset builder form after saving
  draftIngredients = [];
  document.getElementById('recipeName').value = '';
  document.getElementById('ingSearchInput').value = '';
  clearElement(document.getElementById('ingSearchResults'));
  document.getElementById('ingSearchStatus').textContent = '';
  renderDraftIngredients();
  saveState();
}

// Remove a saved custom recipe
async function deleteCustomRecipe(idx) {
  const recipe = state.customFoods[idx];
  if (!recipe) return;
  const confirmed = await showConfirm(`Delete custom recipe "${recipe.name}"?`, 'Delete Recipe', 'Delete');
  if (!confirmed) return;
  state.customFoods.splice(idx, 1);
  saveState();
}

// =========================================================================
// 8. HISTORICAL DATA ANALYTICS & BAR CHART
// =========================================================================
function getHistoricalSummaries() {
  const rangeVal = document.getElementById('historyRange').value;
  const weightDates = state.weights.map(entry => entry.date);
  const weightByDate = Object.fromEntries(state.weights.map(entry => [entry.date, entry.weight]));

  // Collect all dates that contain food, water, or weight data.
  const allDates = Array.from(new Set([
    ...Object.keys(state.logs).filter(d => {
      const entry = state.logs[d];
      return entry && ((entry.foods && entry.foods.length > 0) || (entry.water && entry.water > 0));
    }),
    ...weightDates
  ]))
    .sort((a, b) => a.localeCompare(b));

  // Filter dates based on selected dropdown range (7 days, 30 days, or all)
  let filteredDates = allDates;
  if (rangeVal !== 'all') {
    const days = parseInt(rangeVal, 10);
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - (days - 1));
    const cutoffStr = getLocalDateString(cutoff);
    filteredDates = allDates.filter(d => d >= cutoffStr);
  }

  // Aggregate daily totals for each date in range
  return filteredDates.map(date => {
    const log = state.logs[date] || { water: 0, foods: [] };
    const sums = (log.foods || []).reduce((acc, f) => ({
      cal: acc.cal + (f.calories || 0),
      p: acc.p + (f.p || 0),
      c: acc.c + (f.c || 0),
      f: acc.f + (f.f || 0)
    }), { cal: 0, p: 0, c: 0, f: 0 });
    return {
      date,
      water: log.water || 0,
      weight: weightByDate[date],
      ...sums
    };
  });
}

// Render period averages, calorie bar chart, and clickable daily breakdown list
function renderHistory() {
  const rows = getHistoricalSummaries();
  const listEl = document.getElementById('historyList');
  const macroAvgEl = document.getElementById('histMacroAvg');

  if (rows.length === 0) {
    document.getElementById('histAvgCal').textContent = '0';
    document.getElementById('histAvgWater').textContent = '0';
    document.getElementById('histAvgPro').textContent = '0g';
    macroAvgEl.textContent = 'No logged days in this range.';
    clearElement(listEl);
    const empty = document.createElement('div');
    empty.className = 'item-meta';
    empty.textContent = 'No historical logs recorded for this period.';
    listEl.appendChild(empty);
    drawCalorieHistoryChart([]);
    return;
  }

  const n = rows.length;
  const tot = rows.reduce((a, r) => ({
    cal: a.cal + r.cal, water: a.water + r.water, p: a.p + r.p, c: a.c + r.c, f: a.f + r.f
  }), { cal: 0, water: 0, p: 0, c: 0, f: 0 });

  document.getElementById('histAvgCal').textContent = formatNumber1(tot.cal / n);
  document.getElementById('histAvgWater').textContent = `${formatNumber1(tot.water / n)}`;
  document.getElementById('histAvgPro').textContent = `${formatNumber1(tot.p / n)}g`;
  macroAvgEl.textContent = `Daily Macro Averages (${n} day${n === 1 ? '' : 's'}): P ${formatNumber1(tot.p / n)}g • C ${formatNumber1(tot.c / n)}g • F ${formatNumber1(tot.f / n)}g`;

  drawCalorieHistoryChart(rows);

  const goalCal = state.goals.calories || 2000;
  clearElement(listEl);

  [...rows].reverse().forEach(r => {
    const diff = r.cal - goalCal;
    const badgeClass = r.cal <= goalCal ? 'badge-ok' : 'badge-over';
    const badgeLabel = r.cal <= goalCal ? `${Math.abs(diff)} under` : `+${diff} over`;

    const row = document.createElement('div');
    row.className = 'list-item history-row';
    row.addEventListener('click', () => jumpToDate(r.date));

    const left = document.createElement('div');
    const top = document.createElement('div');
    const strong = document.createElement('strong');
    strong.textContent = r.date;
    const badge = document.createElement('span');
    badge.className = `badge ${badgeClass}`;
    badge.textContent = badgeLabel;
    top.append(strong, document.createTextNode(' '), badge);

    const meta = document.createElement('div');
    meta.className = 'item-meta';
    meta.textContent = `P: ${formatNumber1(r.p)}g • C: ${formatNumber1(r.c)}g • F: ${formatNumber1(r.f)}g • Water: ${formatNumber1(r.water)} oz${r.weight !== undefined ? ` • Weight: ${formatNumber1(r.weight)} lbs` : ''}`;
    left.append(top, meta);

    const right = document.createElement('div');
    right.style.textAlign = 'right';
    const kcal = document.createElement('div');
    kcal.style.fontWeight = '700';
    kcal.style.color = 'var(--text)';
    kcal.textContent = `${formatNumber1(r.cal)} kcal`;
    const view = document.createElement('div');
    view.className = 'item-meta';
    view.textContent = 'View →';
    right.append(kcal, view);

    row.append(left, right);
    listEl.appendChild(row);
  });
}

// Draw daily calorie intake bars with a horizontal dashed target reference line
function drawCalorieHistoryChart(rows) {
  const canvas = document.getElementById('calorieHistoryChart');
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (rows.length === 0) {
    ctx.fillStyle = '#94a3b8';
    ctx.font = '14px sans-serif';
    ctx.fillText('Log meals to see your daily calorie bar chart.', 20, 88);
    return;
  }

  const goal = state.goals.calories || 2000;
  const maxVal = Math.max(goal * 1.15, ...rows.map(r => r.cal), 500);
  const padL = 16, padR = 16, padT = 18, padB = 24;
  const plotW = canvas.width - padL - padR;
  const plotH = canvas.height - padT - padB;

  // Draw dashed horizontal calorie target line
  const goalY = padT + plotH - (goal / maxVal) * plotH;
  ctx.save();
  ctx.strokeStyle = '#94a3b8';
  ctx.setLineDash([5, 5]);
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(padL, goalY);
  ctx.lineTo(canvas.width - padR, goalY);
  ctx.stroke();
  ctx.restore();

  // Draw individual day bars (green if at/under goal, amber if over goal)
  const slotW = plotW / rows.length;
  const barW = Math.min(28, Math.max(6, slotW * 0.65));

  rows.forEach((r, i) => {
    const barH = (r.cal / maxVal) * plotH;
    const x = padL + i * slotW + (slotW - barW) / 2;
    const y = padT + plotH - barH;
    ctx.fillStyle = r.cal <= goal ? '#10b981' : '#f59e0b';
    ctx.fillRect(x, y, barW, barH);
  });

  // Draw start and end MM-DD labels along the bottom axis
  ctx.fillStyle = '#94a3b8';
  ctx.font = '11px sans-serif';
  ctx.fillText(rows[0].date.slice(5), padL, canvas.height - 6);
  if (rows.length > 1) {
    const endLbl = rows[rows.length - 1].date.slice(5);
    ctx.fillText(endLbl, canvas.width - padR - ctx.measureText(endLbl).width, canvas.height - 6);
  }
}

// =========================================================================
// 9. WEIGHT TRACKING & GOALS MANAGEMENT
// =========================================================================
// Log/replace a weight for the selected date; one entry per date, kept sorted.
function logWeight() {
  const w = round1(parseFloat(document.getElementById('weightInput').value));
  if (!w || w <= 0) return;
  const d = dateInput.value;
  const existingIdx = state.weights.findIndex(entry => entry.date === d);
  if (existingIdx >= 0) state.weights[existingIdx].weight = w;
  else state.weights.push({ date: d, weight: w });
  state.weights.sort((a, b) => a.date.localeCompare(b.date));
  document.getElementById('weightInput').value = '';
  saveState();
  drawWeightChart();
}

// =========================================================================
// 9b. LOCAL WEIGHT LOG REMINDERS (Notification API + next-open catch-up)
// =========================================================================
let weightReminderTimer = null; // setInterval handle for the once-a-minute due check

// Show only the inputs relevant to the selected schedule mode.
function syncWeightReminderModeUI() {
  const mode = document.getElementById('weightReminderMode').value;
  document.getElementById('weightReminderIntervalWrap').classList.toggle('hidden', mode !== 'interval');
  document.getElementById('weightReminderDaysWrap').classList.toggle('hidden', mode !== 'weekly');
}

// Mirror saved reminder settings into the form and explain permission status.
function renderWeightReminderSettings() {
  const r = state.weightReminder || DEFAULT_STATE.weightReminder;
  const enabledEl = document.getElementById('weightReminderEnabled');
  const timeEl = document.getElementById('weightReminderTime');
  const modeEl = document.getElementById('weightReminderMode');
  const intervalEl = document.getElementById('weightReminderInterval');
  if (!enabledEl || !timeEl || !modeEl || !intervalEl) return;

  enabledEl.checked = !!r.enabled;
  timeEl.value = r.time || '09:00';
  modeEl.value = r.mode || 'weekly';
  intervalEl.value = String(r.intervalDays ?? 7);
  document.querySelectorAll('[data-reminder-day]').forEach(el => {
    el.checked = Array.isArray(r.days) && r.days.includes(Number(el.dataset.reminderDay));
  });
  syncWeightReminderModeUI();

  const statusEl = document.getElementById('weightReminderStatus');
  if (!('Notification' in window)) {
    statusEl.textContent = 'This browser does not support local notifications.';
  } else if (Notification.permission === 'granted') {
    statusEl.textContent = r.enabled
      ? 'Reminder enabled. You will be notified while the app is open, or on next launch if you missed it.'
      : 'Notifications allowed. Enable the reminder above to schedule weight logs.';
  } else if (Notification.permission === 'denied') {
    statusEl.textContent = 'Notifications are blocked by this browser. Allow them in site settings to use reminders.';
  } else {
    statusEl.textContent = 'Notifications are off. Tap “Enable Notifications” to allow local reminders.';
  }
}

// Ask for local notification permission; granting it enables the reminder
// and immediately shows a test notification.
async function requestWeightReminderPermission() {
  if (!('Notification' in window)) {
    await showAlert('This browser does not support local notifications.', 'Notifications Unavailable');
    return;
  }
  let permission = Notification.permission;
  if (permission === 'default') {
    try {
      permission = await Notification.requestPermission();
    } catch {
      permission = 'denied';
    }
  }
  if (permission === 'granted') {
    state.weightReminder.enabled = true;
    saveState();
    await showWeightReminderNotification(true);
  } else {
    await showAlert('Notification permission was not granted. Reminders cannot be shown.', 'Notifications Blocked');
  }
  renderWeightReminderSettings();
}

// Persist form values, re-render the panel, and re-evaluate whether a
// reminder is due now (e.g. after changing time or enabling the schedule).
function saveWeightReminderSettings() {
  const enabledEl = document.getElementById('weightReminderEnabled');
  const timeEl = document.getElementById('weightReminderTime');
  const modeEl = document.getElementById('weightReminderMode');
  const intervalEl = document.getElementById('weightReminderInterval');
  if (!enabledEl || !timeEl || !modeEl || !intervalEl) return;

  const intervalDays = Math.round(parseFloat(intervalEl.value));
  state.weightReminder = {
    ...state.weightReminder,
    enabled: enabledEl.checked,
    time: /^\d{2}:\d{2}$/.test(timeEl.value) ? timeEl.value : '09:00',
    mode: ['daily', 'weekly', 'interval'].includes(modeEl.value) ? modeEl.value : 'weekly',
    days: [...document.querySelectorAll('[data-reminder-day]')]
      .filter(el => el.checked)
      .map(el => Number(el.dataset.reminderDay)),
    intervalDays: intervalDays > 0 ? intervalDays : 7
  };
  saveState();
  renderWeightReminderSettings();
  checkWeightReminder();
}

// Schedule check for "today" only. Interval mode measures elapsed time from
// `lastSentDate`; weekly uses weekday numbers and daily is always true.
function isWeightReminderDueToday(now = new Date()) {
  const r = state.weightReminder || DEFAULT_STATE.weightReminder;
  if (!r.enabled) return false;
  if (r.mode === 'daily') return true;
  if (r.mode === 'weekly') return Array.isArray(r.days) && r.days.includes(now.getDay());
  if (r.mode === 'interval') {
    const intervalDays = Number(r.intervalDays) || 7;
    const last = r.lastSentDate ? new Date(`${r.lastSentDate}T00:00:00`) : null;
    return !last || (now - last) >= intervalDays * 24 * 60 * 60 * 1000;
  }
  return false;
}

// Display a local notification via the service worker when available, else
// the Notification constructor. `test` only changes the message body; it does
// not mark a reminder as sent.
async function showWeightReminderNotification(test = false) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return false;
  const title = 'Log your weight';
  const body = test
    ? 'NutriTrack reminder test was successful.'
    : 'Take a moment to record today’s weight in NutriTrack.';
  const options = { body, tag: 'nutritrack-weight-reminder', icon: './icon.svg' };

  try {
    const registration = navigator.serviceWorker ? await navigator.serviceWorker.getRegistration() : null;
    if (registration?.showNotification) await registration.showNotification(title, options);
    else new Notification(title, options);
    return true;
  } catch {
    try {
      new Notification(title, options);
      return true;
    } catch {
      return false;
    }
  }
}

// One catch-up pass: due today, not already sent today, and the configured
// time has passed. `lastSentDate` is written only after a successful show.
async function checkWeightReminder() {
  const r = state.weightReminder || DEFAULT_STATE.weightReminder;
  if (!r.enabled || !isWeightReminderDueToday()) return;
  const today = getLocalDateString();
  if (r.lastSentDate === today) return;
  const dueMinutes = (() => {
    const [hh, mm] = String(r.time || '09:00').split(':').map(Number);
    return (hh || 0) * 60 + (mm || 0);
  })();
  const now = new Date();
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  if (nowMinutes < dueMinutes) return;

  const shown = await showWeightReminderNotification(false);
  if (shown) {
    r.lastSentDate = today;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }
}

// Initialize the reminder UI, check immediately (covers a missed reminder on
// next open), then poll once a minute while the app is running.
function startWeightReminderScheduler() {
  syncWeightReminderModeUI();
  renderWeightReminderSettings();
  void checkWeightReminder();
  if (weightReminderTimer) clearInterval(weightReminderTimer);
  weightReminderTimer = setInterval(() => { void checkWeightReminder(); }, 60 * 1000);
}

// Draw weight trend line on HTML5 Canvas
function drawWeightChart() {
  const canvas = document.getElementById('weightChart');
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (state.weights.length < 2) {
    ctx.fillStyle = '#94a3b8';
    ctx.font = '14px sans-serif';
    ctx.fillText('Log at least 2 weights to view trend line.', 20, 85);
    return;
  }
  const vals = state.weights.map(w => w.weight);
  const min = Math.min(...vals) - 2;
  const max = Math.max(...vals) + 2;
  const pad = 24;

  ctx.strokeStyle = '#10b981';
  ctx.lineWidth = 3;
  ctx.beginPath();
  state.weights.forEach((pt, idx) => {
    const x = pad + (idx / (state.weights.length - 1)) * (canvas.width - pad * 2);
    const y = canvas.height - pad - ((pt.weight - min) / (max - min)) * (canvas.height - pad * 2);
    idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  });
  ctx.stroke();
}

// Save updated daily calorie target, water target, and optional USDA API key
function saveGoals() {
  state.goals.calories = parseInt(document.getElementById('goalCal').value) || 2000;
  state.goals.water = parseInt(document.getElementById('goalWater').value) || 80;
  state.usdaApiKey = document.getElementById('usdaApiKey').value.trim();
  saveState();
}

// =========================================================================
// 10. MASTER UI RENDER FUNCTION
// =========================================================================
function renderAll() {
  checkBackupReminder();

  const day = getDayLog(dateInput.value);
  // Totals for the selected date across all meals: { cal, p, c, f }.
  const totals = day.foods.reduce((a, f) => ({ cal: a.cal + f.calories, p: a.p + f.p, c: a.c + f.c, f: a.f + f.f }), { cal: 0, p: 0, c: 0, f: 0 });

  // Update Daily Summary progress bars and macro readouts
  document.getElementById('calSummary').textContent = `${formatNumber1(totals.cal)} / ${formatNumber1(state.goals.calories)}`;
  document.getElementById('calBar').style.width = `${Math.min(100, (totals.cal / state.goals.calories) * 100)}%`;
  document.getElementById('waterSummary').textContent = `${formatNumber1(day.water)} / ${formatNumber1(state.goals.water)}`;
  document.getElementById('waterBar').style.width = `${Math.min(100, (day.water / state.goals.water) * 100)}%`;
  document.getElementById('macroP').textContent = `${formatNumber1(totals.p)}g`;
  document.getElementById('macroC').textContent = `${formatNumber1(totals.c)}g`;
  document.getElementById('macroF').textContent = `${formatNumber1(totals.f)}g`;

  // Sync goal inputs, USDA API key input, and last backup timestamp display
  document.getElementById('goalCal').value = state.goals.calories;
  document.getElementById('goalWater').value = state.goals.water;
  document.getElementById('usdaApiKey').value = state.usdaApiKey || '';

  const backupMeta = document.getElementById('backupStatusMeta');
  backupMeta.textContent = state.lastBackup
    ? `Last exported: ${new Date(state.lastBackup).toLocaleDateString()} at ${new Date(state.lastBackup).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
    : 'No backup exported yet.';

  // Render the 4 Meal Slot Cards (Breakfast, Lunch, Dinner, Snacks)
  const mealsContainer = document.getElementById('mealSlotsContainer');
  clearElement(mealsContainer);

  MEAL_SLOTS.forEach(meal => {
    const mealItems = day.foods
      .map((f, globalIdx) => ({ ...f, globalIdx }))
      .filter(f => (f.meal || 'Snacks') === meal);

    const mealCal = mealItems.reduce((sum, item) => sum + item.calories, 0);

    const card = document.createElement('div');
    card.className = 'card';
    const header = document.createElement('div');
    header.className = 'meal-header';

    const titleWrap = document.createElement('div');
    const title = document.createElement('span');
    title.className = 'meal-title';
    title.textContent = meal;
    const kcal = document.createElement('span');
    kcal.className = 'meal-kcal';
    kcal.textContent = `${formatNumber1(mealCal)} kcal`;
    titleWrap.append(title, kcal);

    const actions = document.createElement('div');
    actions.className = 'item-actions';
    actions.append(
      createButton('Copy Yesterday', 'btn btn-sm btn-outline', () => { void copyYesterdayMeal(meal); }),
      createButton('+ Add', 'btn btn-sm', () => switchTab('search', meal))
    );

    header.append(titleWrap, actions);
    card.appendChild(header);

    if (!mealItems.length) {
      const empty = document.createElement('div');
      empty.className = 'item-meta';
      empty.textContent = `No ${meal.toLowerCase()} items logged.`;
      card.appendChild(empty);
    } else {
      mealItems.forEach(item => {
        const row = document.createElement('div');
        row.className = 'list-item';

        const info = document.createElement('div');
        const itemTitle = document.createElement('div');
        const strong = document.createElement('strong');
        strong.textContent = item.name;
        itemTitle.appendChild(strong);
        const meta = document.createElement('div');
        meta.className = 'item-meta';
        meta.textContent = buildMacroText(item);
        info.append(itemTitle, meta);

        const itemActions = document.createElement('div');
        itemActions.className = 'item-actions';
        itemActions.append(
          createButton('Edit', 'btn btn-sm btn-outline', () => { void editFood(item.globalIdx); }),
          createButton('Duplicate', 'btn btn-sm btn-outline', () => duplicateFood(item.globalIdx)),
          createButton('×', 'btn btn-sm btn-danger', () => removeFood(item.globalIdx))
        );

        row.append(info, itemActions);
        card.appendChild(row);
      });
    }

    mealsContainer.appendChild(card);
  });

  // Render saved custom recipes list
  const customList = document.getElementById('customFoodList');
  clearElement(customList);
  if (!state.customFoods.length) {
    const empty = document.createElement('div');
    empty.className = 'item-meta';
    empty.textContent = 'No custom recipes created yet.';
    customList.appendChild(empty);
  } else {
    state.customFoods.forEach((cfRaw, idx) => {
      const cf = normalizeCustomFood(cfRaw);
      const row = document.createElement('div');
      row.className = 'list-item';
      const info = document.createElement('div');
      const title = document.createElement('div');
      const strong = document.createElement('strong');
      strong.textContent = cf.name;
      title.appendChild(strong);
      const meta = document.createElement('div');
      meta.className = 'item-meta';
      meta.textContent = `${formatPortionSummary(cf)} • (${cf.ingredients || 'no ingredients listed'})`;
      info.append(title, meta);

      const actions = document.createElement('div');
      actions.className = 'item-actions';
      actions.append(
        createButton('Log', 'btn btn-sm', () => { void logFoodItem(cf); }),
        createButton('×', 'btn btn-sm btn-danger', () => { void deleteCustomRecipe(idx); })
      );

      row.append(info, actions);
      customList.appendChild(row);
    });
  }

  // Render recent 7 weight entries
  const wHist = document.getElementById('weightHistory');
  clearElement(wHist);
  [...state.weights].reverse().slice(0, 7).forEach(w => {
    const row = document.createElement('div');
    row.className = 'list-item';
    const date = document.createElement('span');
    date.textContent = w.date;
    const weight = document.createElement('strong');
    weight.textContent = `${formatNumber1(w.weight)} lbs`;
    row.append(date, weight);
    wHist.appendChild(row);
  });

  // Refresh History tab if currently open
  if (!document.getElementById('tab-history').classList.contains('hidden')) {
    renderHistory();
  }
}

// Initial render on app startup
bindStaticEvents();
renderAll();
startWeightReminderScheduler();

// =========================================================================
// 11. SERVICE WORKER REGISTRATION (Offline PWA App Shell Support)
// =========================================================================
if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
