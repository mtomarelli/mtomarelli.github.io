// =========================================================================
// NUTRITRACK LOCAL - APPLICATION LOGIC (app.js)
// =========================================================================

// =========================================================================
// 1. CONSTANTS & ON-DEVICE STATE INITIALIZATION
// =========================================================================
const STORAGE_KEY = 'nutritrack_local_v1';       // Key used in browser localStorage
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;   // 7 days in milliseconds for backup reminder
const MEAL_SLOTS = ['Breakfast', 'Lunch', 'Dinner', 'Snacks']; // Fixed daily meal categories

// Load existing data from localStorage, or initialize a clean state object
let state = JSON.parse(localStorage.getItem(STORAGE_KEY)) || {
  goals: { calories: 2000, water: 80 },
  logs: {},           // Keyed by "YYYY-MM-DD": { water: number, foods: Array }
  customFoods: [],    // Saved multi-ingredient custom recipes
  weights: [],        // Array of { date: "YYYY-MM-DD", weight: number }
  lastBackup: null,   // Timestamp (ms) of last JSON export
  bannerSnoozedUntil: 0
};

// Temporary runtime variables (not persisted until saved)
let draftIngredients = []; // Ingredients currently staged in the Custom Recipe Builder
let scannerActive = false; // Tracks whether the camera barcode scanner is running
let mediaStream = null;    // Active WebRTC camera stream
let scanLoopTimer = null;  // Interval timer for native BarcodeDetector polling
let html5QrInstance = null;// Fallback scanner instance for iOS Safari

// Set date picker to today's local date on initial load
const dateInput = document.getElementById('activeDate');
dateInput.value = new Date().toISOString().split('T')[0];
dateInput.addEventListener('change', renderAll);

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

// Download full app state (logs, recipes, weights, goals) as a JSON file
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
function importBackup(event) {
  const file = event.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = function(e) {
    try {
      const imported = JSON.parse(e.target.result);
      // Verify expected top-level keys before overwriting local storage
      if (typeof imported !== 'object' || !imported.goals || !imported.logs || !Array.isArray(imported.weights)) {
        alert('Invalid backup file format. Please select a valid NutriTrack JSON export.');
        return;
      }
      if (!confirm('Restore data from this backup? This will replace your current on-device logs with the imported file.')) return;

      state = {
        goals: imported.goals || { calories: 2000, water: 80 },
        logs: imported.logs || {},
        customFoods: Array.isArray(imported.customFoods) ? imported.customFoods : [],
        weights: Array.isArray(imported.weights) ? imported.weights : [],
        lastBackup: Date.now(),
        bannerSnoozedUntil: 0
      };
      saveState();
      renderHistory();
      drawWeightChart();
      alert('Backup restored successfully.');
    } catch (err) {
      alert('Could not read JSON file. Make sure the file is not corrupted.');
    } finally {
      event.target.value = '';
    }
  };
  reader.readAsText(file);
}

// Export historical daily summaries (matching the selected History range) as a CSV spreadsheet
function exportHistoryCSV() {
  const rows = getHistoricalSummaries();
  if (rows.length === 0) {
    alert('No logged days available to export for the selected date range.');
    return;
  }

  // Build a quick lookup map of logged weights by date
  const weightByDate = {};
  state.weights.forEach(w => { weightByDate[w.date] = w.weight; });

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
      weightByDate[r.date] !== undefined ? weightByDate[r.date] : ''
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
function addWater(oz) {
  const day = getDayLog(dateInput.value);
  day.water = Math.max(0, day.water + oz);
  saveState();
}

// Log a one-off calorie/macro entry directly to the selected meal slot
function logQuickAdd() {
  const calRaw = document.getElementById('quickCal').value;
  const cal = parseFloat(calRaw);
  if (calRaw === '' || isNaN(cal) || cal < 0) {
    alert('Enter a valid calorie amount (0 or higher).');
    return;
  }

  const name = document.getElementById('quickName').value.trim() || 'Quick Entry';
  const p = Math.round(parseFloat(document.getElementById('quickP').value) || 0);
  const c = Math.round(parseFloat(document.getElementById('quickC').value) || 0);
  const f = Math.round(parseFloat(document.getElementById('quickF').value) || 0);
  const selectedMeal = document.getElementById('targetMealSelect').value || 'Breakfast';

  const day = getDayLog(dateInput.value);
  day.foods.push({
    meal: selectedMeal,
    name,
    calories: Math.round(cal),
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
function copyYesterdayMeal(mealName) {
  const yDate = getYesterdayDateStr(dateInput.value);
  const yLog = state.logs[yDate];
  if (!yLog || !Array.isArray(yLog.foods)) {
    alert(`No foods logged yesterday (${yDate}).`);
    return;
  }
  const itemsToCopy = yLog.foods.filter(f => (f.meal || 'Snacks') === mealName);
  if (itemsToCopy.length === 0) {
    alert(`No ${mealName} items found on ${yDate}.`);
    return;
  }
  const todayLog = getDayLog(dateInput.value);
  itemsToCopy.forEach(item => {
    todayLog.foods.push({ ...item, meal: mealName });
  });
  saveState();
}

// =========================================================================
// 5. ONLINE FOOD DATABASE SEARCH (OPEN FOOD FACTS & USDA FOODDATA CENTRAL)
// =========================================================================
async function queryFoodDatabases(query, source) {
  if (source === 'off') {
    // Open Food Facts public search endpoint (no API key required)
    const res = await fetch(`https://world.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(query)}&search_simple=1&action=process&json=1&page_size=10`);
    const data = await res.json();
    return (data.products || []).filter(p => p.product_name && p.nutriments).map(p => ({
      name: `${p.product_name}${p.brands ? ' (' + p.brands + ')' : ''}`,
      serving: p.serving_size || '100g',
      calories: Math.round(p.nutriments['energy-kcal_serving'] || p.nutriments['energy-kcal_100g'] || 0),
      p: Math.round(p.nutriments.proteins_serving || p.nutriments.proteins_100g || 0),
      c: Math.round(p.nutriments.carbohydrates_serving || p.nutriments.carbohydrates_100g || 0),
      f: Math.round(p.nutriments.fat_serving || p.nutriments.fat_100g || 0)
    }));
  } else {
    // USDA FoodData Central search endpoint (nutrient IDs: 208=kcal, 203=Protein, 205=Carbs, 204=Fat)
    const res = await fetch(`https://api.nal.usda.gov/fdc/v1/foods/search?query=${encodeURIComponent(query)}&pageSize=10&api_key=DEMO_KEY`);
    const data = await res.json();
    return (data.foods || []).map(f => {
      const getN = (num) => Math.round((f.foodNutrients.find(n => n.nutrientNumber === num) || {}).value || 0);
      return {
        name: f.description,
        serving: '100g',
        calories: getN('208'),
        p: getN('203'),
        c: getN('205'),
        f: getN('204')
      };
    });
  }
}

// Search online databases and render results for direct daily logging
async function searchOnlineFood() {
  const query = document.getElementById('searchInput').value.trim();
  const source = document.getElementById('dbSource').value;
  const status = document.getElementById('searchStatus');
  const resultsDiv = document.getElementById('searchResults');
  if (!query) return;

  status.textContent = 'Searching online database...';
  resultsDiv.innerHTML = '';

  try {
    const items = await queryFoodDatabases(query, source);
    status.textContent = items.length ? `Found ${items.length} results:` : 'No matching items found.';
    items.forEach(item => {
      const row = document.createElement('div');
      row.className = 'list-item';
      row.innerHTML = `
        <div>
          <div><strong>${item.name}</strong></div>
          <div class="item-meta">${item.serving} • ${item.calories} kcal | P: ${item.p}g C: ${item.c}g F: ${item.f}g</div>
        </div>
        <button class="btn btn-sm" onclick='logFoodItem(${JSON.stringify(item).replace(/'/g, "&apos;")})'>Log</button>
      `;
      resultsDiv.appendChild(row);
    });
  } catch (err) {
    status.textContent = 'Network error or rate limit reached. Try again shortly.';
  }
}

// Prompt for serving multiplier and append a food item to the active date & meal slot
function logFoodItem(item) {
  const selectedMeal = document.getElementById('targetMealSelect').value || 'Breakfast';
  const qty = parseFloat(prompt(`Servings of "${item.name}" (${item.calories} kcal/serving) for ${selectedMeal}:`, '1'));
  if (!qty || qty <= 0) return;

  const day = getDayLog(dateInput.value);
  day.foods.push({
    meal: selectedMeal,
    name: `${item.name} (x${qty})`,
    calories: Math.round(item.calories * qty),
    p: Math.round(item.p * qty),
    c: Math.round(item.c * qty),
    f: Math.round(item.f * qty)
  });
  saveState();
  switchTab('today');
}

// Remove a logged food item by its index in the active day's foods array
function removeFood(idx) {
  getDayLog(dateInput.value).foods.splice(idx, 1);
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
      fallbackEl.innerHTML = '';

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
  resultDiv.innerHTML = '';

  try {
    const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(barcode)}.json`);
    const data = await res.json();

    if (data.status !== 1 || !data.product) {
      status.textContent = `Barcode ${barcode} was not found in Open Food Facts.`;
      return;
    }

    const p = data.product;
    const n = p.nutriments || {};
    const item = {
      name: `${p.product_name || 'Scanned Item'}${p.brands ? ' (' + p.brands + ')' : ''}`,
      serving: p.serving_size || '100g',
      calories: Math.round(n['energy-kcal_serving'] || n['energy-kcal_100g'] || 0),
      p: Math.round(n.proteins_serving || n.proteins_100g || 0),
      c: Math.round(n.carbohydrates_serving || n.carbohydrates_100g || 0),
      f: Math.round(n.fat_serving || n.fat_100g || 0)
    };

    status.textContent = `Matched UPC ${barcode}:`;
    const row = document.createElement('div');
    row.className = 'list-item';
    row.innerHTML = `
      <div>
        <div><strong>${item.name}</strong></div>
        <div class="item-meta">${item.serving} • ${item.calories} kcal | P: ${item.p}g C: ${item.c}g F: ${item.f}g</div>
      </div>
      <div style="display:flex; gap:6px;">
        <button class="btn btn-sm btn-outline" onclick='addScannedToRecipe(${JSON.stringify(item).replace(/'/g, "&apos;")})'>+ Recipe</button>
        <button class="btn btn-sm" onclick='logFoodItem(${JSON.stringify(item).replace(/'/g, "&apos;")})'>Log</button>
      </div>
    `;
    resultDiv.appendChild(row);
  } catch (err) {
    status.textContent = `Error looking up barcode ${barcode}. Check your internet connection.`;
  }
}

// Send a scanned barcode product directly into the Custom Recipe Builder
function addScannedToRecipe(item) {
  addOnlineFoodAsIngredient(item);
  document.getElementById('recipeName').scrollIntoView({ behavior: 'smooth' });
}

// =========================================================================
// 7. CUSTOM FOOD / MULTI-INGREDIENT RECIPE BUILDER
// =========================================================================
async function searchRecipeIngredient() {
  const query = document.getElementById('ingSearchInput').value.trim();
  const source = document.getElementById('ingDbSource').value;
  const status = document.getElementById('ingSearchStatus');
  const resultsDiv = document.getElementById('ingSearchResults');
  if (!query) return;

  status.textContent = 'Searching ingredients...';
  resultsDiv.innerHTML = '';

  try {
    const items = await queryFoodDatabases(query, source);
    status.textContent = items.length ? 'Tap + Add to scale and include in recipe:' : 'No matching ingredients found.';
    items.slice(0, 6).forEach(item => {
      const row = document.createElement('div');
      row.className = 'list-item';
      row.innerHTML = `
        <div>
          <div style="font-size:0.88rem;"><strong>${item.name}</strong></div>
          <div class="item-meta">${item.serving} • ${item.calories} kcal | P:${item.p}g C:${item.c}g F:${item.f}g</div>
        </div>
        <button class="btn btn-sm btn-blue" onclick='addOnlineFoodAsIngredient(${JSON.stringify(item).replace(/'/g, "&apos;")})'>+ Add</button>
      `;
      resultsDiv.appendChild(row);
    });
  } catch (err) {
    status.textContent = 'Network error or rate limit reached. Try again shortly.';
  }
}

// Scale an online food result by servings and append it to the draft recipe
function addOnlineFoodAsIngredient(item) {
  const qty = parseFloat(prompt(`How many servings (${item.serving} each) of "${item.name}" are in the full recipe?`, '1'));
  if (!qty || qty <= 0) return;

  draftIngredients.push({
    name: `${item.name} (${qty} x ${item.serving})`,
    cal: Math.round(item.calories * qty),
    p: Math.round(item.p * qty),
    c: Math.round(item.c * qty),
    f: Math.round(item.f * qty)
  });
  renderDraftIngredients();
}

// Add a manually typed ingredient to the draft recipe
function addIngredientToDraft() {
  const name = document.getElementById('ingName').value.trim();
  const cal = parseFloat(document.getElementById('ingCal').value) || 0;
  const p = parseFloat(document.getElementById('ingP').value) || 0;
  const c = parseFloat(document.getElementById('ingC').value) || 0;
  const f = parseFloat(document.getElementById('ingF').value) || 0;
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
    div.innerHTML = '';
    return;
  }

  const totals = draftIngredients.reduce((acc, cur) => ({
    cal: acc.cal + cur.cal, p: acc.p + cur.p, c: acc.c + cur.c, f: acc.f + cur.f
  }), { cal: 0, p: 0, c: 0, f: 0 });

  summary.textContent = `Batch Total: ${totals.cal} kcal | P: ${totals.p}g C: ${totals.c}g F: ${totals.f}g`;
  div.innerHTML = draftIngredients.map((ing, i) => `
    <div class="list-item">
      <span class="item-meta">${ing.name} — ${ing.cal} kcal (P:${ing.p}g C:${ing.c}g F:${ing.f}g)</span>
      <button class="btn btn-sm btn-danger" onclick="draftIngredients.splice(${i},1);renderDraftIngredients()">×</button>
    </div>
  `).join('');
}

// Divide total recipe batch macros by servings and save to state.customFoods
function saveCustomRecipe() {
  const name = document.getElementById('recipeName').value.trim();
  const servings = parseFloat(document.getElementById('recipeServings').value) || 1;
  if (!name || draftIngredients.length === 0) return alert('Enter a recipe name and at least one ingredient.');

  const totals = draftIngredients.reduce((acc, cur) => ({
    cal: acc.cal + cur.cal, p: acc.p + cur.p, c: acc.c + cur.c, f: acc.f + cur.f
  }), { cal: 0, p: 0, c: 0, f: 0 });

  state.customFoods.push({
    name,
    serving: `1/${servings} recipe`,
    calories: Math.round(totals.cal / servings),
    p: Math.round(totals.p / servings),
    c: Math.round(totals.c / servings),
    f: Math.round(totals.f / servings),
    ingredients: draftIngredients.map(i => i.name).join(', ')
  });

  // Reset builder form after saving
  draftIngredients = [];
  document.getElementById('recipeName').value = '';
  document.getElementById('ingSearchInput').value = '';
  document.getElementById('ingSearchResults').innerHTML = '';
  document.getElementById('ingSearchStatus').textContent = '';
  renderDraftIngredients();
  saveState();
}

// Remove a saved custom recipe
function deleteCustomRecipe(idx) {
  if (!confirm(`Delete custom recipe "${state.customFoods[idx].name}"?`)) return;
  state.customFoods.splice(idx, 1);
  saveState();
}

// =========================================================================
// 8. HISTORICAL DATA ANALYTICS & BAR CHART
// =========================================================================
function getHistoricalSummaries() {
  const rangeVal = document.getElementById('historyRange').value;
  // Collect all dates that contain either logged foods or water intake
  const allDates = Object.keys(state.logs)
    .filter(d => {
      const entry = state.logs[d];
      return entry && ((entry.foods && entry.foods.length > 0) || (entry.water && entry.water > 0));
    })
    .sort((a, b) => a.localeCompare(b));

  // Filter dates based on selected dropdown range (7 days, 30 days, or all)
  let filteredDates = allDates;
  if (rangeVal !== 'all') {
    const days = parseInt(rangeVal, 10);
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - (days - 1));
    const cutoffStr = cutoff.toISOString().split('T')[0];
    filteredDates = allDates.filter(d => d >= cutoffStr);
  }

  // Aggregate daily totals for each date in range
  return filteredDates.map(date => {
    const log = state.logs[date];
    const sums = (log.foods || []).reduce((acc, f) => ({
      cal: acc.cal + (f.calories || 0),
      p: acc.p + (f.p || 0),
      c: acc.c + (f.c || 0),
      f: acc.f + (f.f || 0)
    }), { cal: 0, p: 0, c: 0, f: 0 });
    return {
      date,
      water: log.water || 0,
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
    listEl.innerHTML = '<div class="item-meta">No historical logs recorded for this period.</div>';
    drawCalorieHistoryChart([]);
    return;
  }

  const n = rows.length;
  const tot = rows.reduce((a, r) => ({
    cal: a.cal + r.cal, water: a.water + r.water, p: a.p + r.p, c: a.c + r.c, f: a.f + r.f
  }), { cal: 0, water: 0, p: 0, c: 0, f: 0 });

  document.getElementById('histAvgCal').textContent = Math.round(tot.cal / n);
  document.getElementById('histAvgWater').textContent = `${Math.round(tot.water / n)}`;
  document.getElementById('histAvgPro').textContent = `${Math.round(tot.p / n)}g`;
  macroAvgEl.textContent = `Daily Macro Averages (${n} day${n === 1 ? '' : 's'}): P ${Math.round(tot.p / n)}g • C ${Math.round(tot.c / n)}g • F ${Math.round(tot.f / n)}g`;

  drawCalorieHistoryChart(rows);

  const goalCal = state.goals.calories || 2000;
  listEl.innerHTML = [...rows].reverse().map(r => {
    const diff = r.cal - goalCal;
    const badgeClass = r.cal <= goalCal ? 'badge-ok' : 'badge-over';
    const badgeLabel = r.cal <= goalCal ? `${Math.abs(diff)} under` : `+${diff} over`;
    return `
      <div class="list-item history-row" onclick="jumpToDate('${r.date}')">
        <div>
          <div><strong>${r.date}</strong> <span class="badge ${badgeClass}">${badgeLabel}</span></div>
          <div class="item-meta">P: ${r.p}g • C: ${r.c}g • F: ${r.f}g • Water: ${r.water} oz</div>
        </div>
        <div style="text-align:right;">
          <div style="font-weight:700; color:var(--text);">${r.cal} kcal</div>
          <div class="item-meta">View →</div>
        </div>
      </div>
    `;
  }).join('');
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
function logWeight() {
  const w = parseFloat(document.getElementById('weightInput').value);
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

// Save updated daily calorie and water targets
function saveGoals() {
  state.goals.calories = parseInt(document.getElementById('goalCal').value) || 2000;
  state.goals.water = parseInt(document.getElementById('goalWater').value) || 80;
  saveState();
}

// =========================================================================
// 10. MASTER UI RENDER FUNCTION
// =========================================================================
function renderAll() {
  checkBackupReminder();

  const day = getDayLog(dateInput.value);
  const totals = day.foods.reduce((a, f) => ({ cal: a.cal + f.calories, p: a.p + f.p, c: a.c + f.c, f: a.f + f.f }), { cal: 0, p: 0, c: 0, f: 0 });

  // Update Daily Summary progress bars and macro readouts
  document.getElementById('calSummary').textContent = `${totals.cal} / ${state.goals.calories}`;
  document.getElementById('calBar').style.width = `${Math.min(100, (totals.cal / state.goals.calories) * 100)}%`;
  document.getElementById('waterSummary').textContent = `${day.water} / ${state.goals.water}`;
  document.getElementById('waterBar').style.width = `${Math.min(100, (day.water / state.goals.water) * 100)}%`;
  document.getElementById('macroP').textContent = `${totals.p}g`;
  document.getElementById('macroC').textContent = `${totals.c}g`;
  document.getElementById('macroF').textContent = `${totals.f}g`;

  // Sync goal inputs and last backup timestamp display
  document.getElementById('goalCal').value = state.goals.calories;
  document.getElementById('goalWater').value = state.goals.water;

  const backupMeta = document.getElementById('backupStatusMeta');
  backupMeta.textContent = state.lastBackup
    ? `Last exported: ${new Date(state.lastBackup).toLocaleDateString()} at ${new Date(state.lastBackup).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
    : 'No backup exported yet.';

  // Render the 4 Meal Slot Cards (Breakfast, Lunch, Dinner, Snacks)
  const mealsContainer = document.getElementById('mealSlotsContainer');
  mealsContainer.innerHTML = MEAL_SLOTS.map(meal => {
    const mealItems = day.foods
      .map((f, globalIdx) => ({ ...f, globalIdx }))
      .filter(f => (f.meal || 'Snacks') === meal);

    const mealCal = mealItems.reduce((sum, item) => sum + item.calories, 0);

    const itemsHtml = mealItems.length
      ? mealItems.map(item => `
          <div class="list-item">
            <div>
              <div><strong>${item.name}</strong></div>
              <div class="item-meta">${item.calories} kcal • P: ${item.p}g C: ${item.c}g F: ${item.f}g</div>
            </div>
            <button class="btn btn-sm btn-danger" onclick="removeFood(${item.globalIdx})">×</button>
          </div>
        `).join('')
      : `<div class="item-meta">No ${meal.toLowerCase()} items logged.</div>`;

    return `
      <div class="card">
        <div class="meal-header">
          <div>
            <span class="meal-title">${meal}</span>
            <span class="meal-kcal">${mealCal} kcal</span>
          </div>
          <div style="display:flex; gap:6px;">
            <button class="btn btn-sm btn-outline" onclick="copyYesterdayMeal('${meal}')">Copy Yesterday</button>
            <button class="btn btn-sm" onclick="switchTab('search', '${meal}')">+ Add</button>
          </div>
        </div>
        ${itemsHtml}
      </div>
    `;
  }).join('');

  // Render saved custom recipes list
  const customList = document.getElementById('customFoodList');
  customList.innerHTML = state.customFoods.length ? state.customFoods.map((cf, idx) => `
    <div class="list-item">
      <div>
        <div><strong>${cf.name}</strong></div>
        <div class="item-meta">${cf.calories} kcal/serving • (${cf.ingredients})</div>
      </div>
      <div style="display:flex; gap:6px;">
        <button class="btn btn-sm" onclick='logFoodItem(${JSON.stringify(cf).replace(/'/g, "&apos;")})'>Log</button>
        <button class="btn btn-sm btn-danger" onclick="deleteCustomRecipe(${idx})">×</button>
      </div>
    </div>
  `).join('') : '<div class="item-meta">No custom recipes created yet.</div>';

  // Render recent 7 weight entries
  const wHist = document.getElementById('weightHistory');
  wHist.innerHTML = [...state.weights].reverse().slice(0, 7).map(w => `
    <div class="list-item"><span>${w.date}</span><strong>${w.weight} lbs</strong></div>
  `).join('');

  // Refresh History tab if currently open
  if (!document.getElementById('tab-history').classList.contains('hidden')) {
    renderHistory();
  }
}

// Initial render on app startup
renderAll();
// =========================================================================
// 11. SERVICE WORKER REGISTRATION (Offline PWA App Shell Support)
// =========================================================================
if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
