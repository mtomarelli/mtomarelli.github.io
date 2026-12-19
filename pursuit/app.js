// localStorage key holding the single persisted game-state blob.
const STORAGE_KEY = "pursuit_v1";

// 28-Space Board Definition (Grid coordinates r=1..8, c=1..8)
// Fields: id = board index (0..27), val = $G payout (negative = loss), type = pos|neg|safe|corner.
const BOARD_SPACES = [
  { id: 0,  name: "Launch (+$400G)", val: 400,  type: "corner", r: 8, c: 8 },
  { id: 1,  name: "Morning Walk",      val: 100,  type: "pos",    r: 8, c: 7 },
  { id: 2,  name: "Impulse Snack",     val: -50,  type: "neg",    r: 8, c: 6 },
  { id: 3,  name: "Hydration Hit",     val: 150,  type: "pos",    r: 8, c: 5 },
  { id: 4,  name: "Meal Prep Win",     val: 200,  type: "pos",    r: 8, c: 4 },
  { id: 5,  name: "Late Craving",      val: -100, type: "neg",    r: 8, c: 3 },
  { id: 6,  name: "Clean Streak",      val: 150,  type: "pos",    r: 8, c: 2 },
  { id: 7,  name: "Reset Zone / Holding",  val: 0,    type: "safe",   r: 8, c: 1 },
  { id: 8,  name: "Cardio Boost",      val: 150,  type: "pos",    r: 7, c: 1 },
  { id: 9,  name: "Skipped Stretch",   val: -50,  type: "neg",    r: 6, c: 1 },
  { id: 10, name: "Safe Rest",         val: 0,    type: "safe",   r: 5, c: 1 },
  { id: 11, name: "Protein Goal",      val: 200,  type: "pos",    r: 4, c: 1 },
  { id: 12, name: "Takeout Tempt.",    val: -100, type: "neg",    r: 3, c: 1 },
  { id: 13, name: "Heavy Lift",        val: 250,  type: "pos",    r: 2, c: 1 },
  { id: 14, name: "Recovery Corner + Trail Card", val: 150, type: "corner", r: 1, c: 1 },
  { id: 15, name: "Extra Water",       val: 100,  type: "pos",    r: 1, c: 2 },
  { id: 16, name: "Sugar Slip",        val: -100, type: "neg",    r: 1, c: 3 },
  { id: 17, name: "Safe Rest",         val: 0,    type: "safe",   r: 1, c: 4 },
  { id: 18, name: "Long Dog Walk",     val: 200,  type: "pos",    r: 1, c: 5 },
  { id: 19, name: "Weekend Feast",     val: -150, type: "neg",    r: 1, c: 6 },
  { id: 20, name: "Macro Bullseye",    val: 250,  type: "pos",    r: 1, c: 7 },
  { id: 21, name: "Safe Rest",         val: 0,    type: "safe",   r: 1, c: 8 },
  { id: 22, name: "Zero Alcohol",      val: 150,  type: "pos",    r: 2, c: 8 },
  { id: 23, name: "Treat Tax",         val: -50,  type: "neg",    r: 3, c: 8 },
  { id: 24, name: "PR Milestone",      val: 300,  type: "pos",    r: 4, c: 8 },
  { id: 25, name: "Missed Log",        val: -100, type: "neg",    r: 5, c: 8 },
  { id: 26, name: "Home Cooked",       val: 200,  type: "pos",    r: 6, c: 8 },
  { id: 27, name: "Full Sweep",        val: 350,  type: "pos",    r: 7, c: 8 }
];

// Trail Cards (Chance events); "Draw Trail Card" picks an index 0..5.
const CHANCE_EVENTS = [
  "1 — Meal Prep Dividend: Collect +$200G immediately if tomorrow's dinner is already planned.",
  "2 — Tactical Draft: Jump forward to your partner's space (if behind) and collect that tile's effect.",
  "3 — Double-Or-Nothing: Wager up to $300G from your bank: hit 8+ AP tomorrow to double it, or lose the wager.",
  "4 — Restaurant Scout: Claim automatic restaurant/cuisine selection power for the next pooled reward redemption.",
  "5 — Streak Shield: Gain 1 Streak Shield token (protects your 2% Streak Buff once if you dip below 6 AP).",
  "6 — Macro Tax Refund: Collect +$150G for every consecutive day you met your Calorie Target this week."
];

// Canonical state shape; missing fields are backfilled from this on load/import.
const DEFAULT_STATE = {
  p1: { name: "Player 1", space: 0, bank: 0, inHolding: false },
  p2: { name: "Player 2", space: 0, bank: 0, inHolding: false },
  // Per-player buff toggles (twoPercent, guiltFree, autoPilot, weekend, hydro, shield, doubleWorkout).
  buffs: {
    p1_twoPercent: false, p2_twoPercent: false,
    p1_guiltFree: false,  p2_guiltFree: false,
    p1_autoPilot: false,  p2_autoPilot: false,
    p1_weekend: false,    p2_weekend: false,
    p1_hydro: false,      p2_hydro: false,
    p1_shield: false,     p2_shield: false,
    p1_doubleWorkout: false, p2_doubleWorkout: false
  },
  // Per-player day counters entered in the UI (clean days /14, prep days /5).
  counters: {
    p1_cleanDays: 0, p2_cleanDays: 0,
    p1_prepDays: 0,  p2_prepDays: 0
  },
  // Active shared 7-day rendezvous challenge; the three lists below are newest-first.
  challenge: { mission: "", deadline: "" },
  ledger: [],
  redemptions: [],
  history: []
};

// Load persisted state (or defaults) once at startup; mutated in place and re-saved on change.
let state = loadState();

// Recursively overlay saved values onto DEFAULT_STATE so older/partial saves stay valid.
function mergeStateDefaults(defaults, incoming) {
  if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) {
    return structuredClone(defaults);
  }

  const merged = Array.isArray(defaults) ? [] : { ...defaults };
  Object.entries(incoming).forEach(([key, value]) => {
    const defaultValue = defaults[key];
    // Lists (ledger/redemptions/history) are used as-is, not merged item by item.
    if (Array.isArray(defaultValue)) {
      merged[key] = Array.isArray(value) ? value : structuredClone(defaultValue);
    } else if (defaultValue && typeof defaultValue === "object") {
      merged[key] = mergeStateDefaults(defaultValue, value);
    } else {
      merged[key] = value;
    }
  });
  return merged;
}

// Rename legacy keys (inJail->inHolding, coop->challenge, cashouts->redemptions)
// recursively across objects and arrays before merging with defaults.
function migrateLegacyStateKeys(value) {
  if (!value || typeof value !== "object") {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map(migrateLegacyStateKeys);
  }

  const migrated = {};
  Object.entries(value).forEach(([key, entryValue]) => {
    let nextKey = key;
    if (key === "inJail") nextKey = "inHolding";
    if (key === "coop") nextKey = "challenge";
    if (key === "cashouts") nextKey = "redemptions";
    migrated[nextKey] = migrateLegacyStateKeys(entryValue);
  });
  return migrated;
}

// Format a Date as YYYY-MM-DD in local time (avoids ISO/UTC day-boundary drift).
function getLocalDateString(date = new Date()) {
  const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return localDate.toISOString().split("T")[0];
}

// Snapshot of undo-able state; history is excluded to avoid nesting snapshots.
function createUndoSnapshot() {
  return mergeStateDefaults(DEFAULT_STATE, { ...structuredClone(state), history: [] });
}

// Push the pre-action state onto the undo stack (newest first).
function pushHistorySnapshot() {
  state.history.unshift(createUndoSnapshot());
}

// Read/parse localStorage, migrate legacy keys, backfill defaults; fall back on any error.
function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_STATE);
    return mergeStateDefaults(DEFAULT_STATE, migrateLegacyStateKeys(JSON.parse(raw)));
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

// Persist state to localStorage and re-render all UI sections from it.
function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  renderAll();
}

// AP needed to leave Holding: 6 with Hydration Carryover buff, otherwise 8.
function getHoldingEscapeAP(pk) {
  return state.buffs[`${pk}_hydro`] ? 6 : 8;
}

// Format $G amounts, including a minus sign for penalties.
function formatG(val) {
  return val < 0 ? `-$${Math.abs(val)}G` : `$${val}G`;
}

// Initialize Board Tiles: create one grid-positioned div per space with its
// number/title/value and an empty token container that renderAll() fills later.
function buildBoardDOM() {
  const grid = document.getElementById("board-grid");
  BOARD_SPACES.forEach((sp) => {
    const div = document.createElement("div");
    div.className = `tile ${sp.type}`;
    div.style.gridRow = sp.r;
    div.style.gridColumn = sp.c;
    div.id = `tile-${sp.id}`;

    const valStr = sp.val > 0 ? `+$${sp.val}G` : sp.val < 0 ? `-$${Math.abs(sp.val)}G` : "$0G";
    div.innerHTML = `
      <div class="tile-num">#${sp.id}</div>
      <div class="tile-title">${sp.name}</div>
      <div class="tile-val">${valStr}</div>
      <div class="token-row" id="tokens-${sp.id}"></div>
    `;
    grid.appendChild(div);
  });
}

// Full UI refresh from state: names, stats/flags, tokens, buffs/counters, challenge,
// board guide, ledger/redemptions tables, then the redemption preview.
function renderAll() {
  // Names: keep inputs, hub headings, and every player <option> label in sync.
  document.getElementById("p1-name").value = state.p1.name;
  document.getElementById("p2-name").value = state.p2.name;
  document.getElementById("hub-p1-col").textContent = state.p1.name;
  document.getElementById("hub-p2-col").textContent = state.p2.name;
  document.querySelector('#turn-player option[value="p1"]').textContent = state.p1.name;
  document.querySelector('#turn-player option[value="p2"]').textContent = state.p2.name;
  document.querySelector('#man-player option[value="p1"]').textContent = state.p1.name;
  document.querySelector('#man-player option[value="p2"]').textContent = state.p2.name;
  document.querySelector('#redemption-player option[value="p1"]').textContent = `${state.p1.name} Only`;
  document.querySelector('#redemption-player option[value="p2"]').textContent = `${state.p2.name} Only`;

  // Stats & Rates: bank, reward rate (1% or 2% buff), real-dollar value, and space badge.
  ["p1", "p2"].forEach((pk) => {
    const p = state[pk];
    const hasTwoPct = state.buffs[`${pk}_twoPercent`];
    const rate = hasTwoPct ? 0.02 : 0.01;
    const realDollars = p.bank > 0 ? (p.bank * rate).toFixed(2) : "0.00";

    const bankEl = document.getElementById(`${pk}-bank`);
    bankEl.textContent = formatG(p.bank);
    bankEl.className = `stat-value ${p.bank < 0 ? "highlight-red" : ""}`;

    document.getElementById(`${pk}-rate`).textContent = hasTwoPct ? "2% (Buff)" : "1%";
    document.getElementById(`${pk}-real`).textContent = `$${realDollars}`;
    document.getElementById(`${pk}-space-badge`).textContent = `Space ${p.space} • ${BOARD_SPACES[p.space].name}`;

    // Status flags: derived pills for underdog, overdraft, hoarding, and Holding.
    const flagsEl = document.getElementById(`${pk}-flags`);
    flagsEl.innerHTML = "";
    const otherKey = pk === "p1" ? "p2" : "p1";
    if (state[otherKey].bank - p.bank > 1000) {
      flagsEl.innerHTML += `<span class="flag-pill">Underdog Bank Heist (+$50G on +$G tiles)</span>`;
    }
    if (p.bank < 0) {
      flagsEl.innerHTML += `<span class="flag-pill danger">Overdraft (Half Launch / No Reward Redemption)</span>`;
    }
    if (p.bank > 3000) {
      flagsEl.innerHTML += `<span class="flag-pill danger">Hoarding Alert (&gt;$3,000G: -$100G Sun unless 50+ AP)</span>`;
    }
    if (p.inHolding) {
      flagsEl.innerHTML += `<span class="flag-pill danger">IN HOLDING (Need ${getHoldingEscapeAP(pk)}+ AP to escape)</span>`;
    }
  });

  const selectedPlayerKey = document.getElementById('turn-player').value;
  document.getElementById('turn-holding-label').textContent = `Currently in Holding (${getHoldingEscapeAP(selectedPlayerKey)}+ AP escapes; forfeits movement)`;

  // Tokens on board: clear all containers, then place each player's token on their space.
  BOARD_SPACES.forEach((sp) => {
    const container = document.getElementById(`tokens-${sp.id}`);
    if (container) container.innerHTML = "";
  });
  const t1 = document.getElementById(`tokens-${state.p1.space}`);
  if (t1) t1.innerHTML += `<span class="token p1">${state.p1.name.slice(0, 6)}</span>`;
  const t2 = document.getElementById(`tokens-${state.p2.space}`);
  if (t2) t2.innerHTML += `<span class="token p2">${state.p2.name.slice(0, 6)}</span>`;

  // Buff checkboxes & counters: mirror stored toggles and values back into the form.
  document.querySelectorAll("[data-buff]").forEach((cb) => {
    cb.checked = !!state.buffs[cb.dataset.buff];
  });
  document.querySelectorAll("[data-counter]").forEach((inp) => {
    inp.value = state.counters[inp.dataset.counter] || 0;
  });

  // Active rendezvous challenge: populate the mission/deadline fields for editing.
  document.getElementById("challenge-mission-select").value = state.challenge.mission || "";
  document.getElementById("challenge-deadline").value = state.challenge.deadline || "";

  // Board guide: rebuild explanatory rows from BOARD_SPACES via getBoardGuideText().
  const boardGuideBody = document.getElementById("board-guide-tbody");
  if (boardGuideBody) {
    boardGuideBody.innerHTML = BOARD_SPACES.map((space) => `
      <tr>
        <td>#${space.id}</td>
        <td><strong>${space.name}</strong></td>
        <td>${getBoardGuideText(space)}</td>
      </tr>
    `).join("");
  }

  // Ledger table: newest-first turn log, with a placeholder row when empty.
  const ledgerBody = document.getElementById("ledger-tbody");
  ledgerBody.innerHTML = state.ledger.length
    ? state.ledger.map((row) => `
      <tr>
        <td>${row.date}</td>
        <td><strong>${row.playerName}</strong></td>
        <td>${row.apInfo}</td>
        <td>${row.spaceInfo}</td>
        <td class="${row.delta < 0 ? "highlight-red" : "highlight-green"}"><strong>${row.delta >= 0 ? "+" : ""}${formatG(row.delta)}</strong></td>
        <td><strong>${formatG(row.newBank)}</strong></td>
        <td>${row.note}</td>
      </tr>
    `).join("")
    : `<tr><td colspan="7" style="text-align:center;color:#64748b;">No turns logged yet.</td></tr>`;

  // Redemption table: newest-first reward redemptions; refresh the preview afterwards.
  const redemptionBody = document.getElementById("redemption-tbody");
  redemptionBody.innerHTML = state.redemptions.length
    ? state.redemptions.map((c) => `
      <tr>
        <td>${c.date}</td>
        <td>${c.who}</td>
        <td>${formatG(c.gSpent)}</td>
        <td><strong>$${c.realUnlocked}</strong></td>
        <td>${c.desc}</td>
      </tr>
    `).join("")
    : `<tr><td colspan="5" style="text-align:center;color:#64748b;">No rewards redeemed yet.</td></tr>`;

  updateRedemptionPreview();
}

// Calculate AP in real time: sum checked habit points (+2 for double workout), capped at 10.
function getSelectedAP() {
  let total = 0;
  document.querySelectorAll(".ap-check:checked").forEach((cb) => {
    total += Number(cb.dataset.ap);
  });
  if (document.getElementById("hab-double-wkout").checked) {
    total += 2;
  }
  return Math.min(10, total);
}

// Translate AP into dice text (0 -> Holding, 1-3 stay, 4-7 1d6, 8-10 2d6; 10 adds 2x pay).
function updateAPSummary() {
  const ap = getSelectedAP();
  document.getElementById("calc-ap").textContent = ap;
  let rollText = "0 Rolls -> HOLDING";
  if (ap >= 1 && ap <= 3) rollText = "0 Rolls (Stay Put)";
  else if (ap >= 4 && ap <= 7) rollText = "1 Die (1d6)";
  else if (ap >= 8 && ap <= 9) rollText = "2 Dice (2d6)";
  else if (ap === 10) rollText = "2 Dice (2d6) + 2x Pay!";
  document.getElementById("calc-dice").textContent = rollText;
}

// Human-readable rule summary shown for a space in the board guide table.
function getBoardGuideText(space) {
  if (space.id === 0) {
    return "Land on or pass Launch for +$400G, or +$200G while overdrafted. Add +$200G for the stronger AP day, and +$100G with Hydration Carryover.";
  }

  if (space.id === 7) {
    return "Reset Zone and Holding. Landing here normally is neutral. A 0 AP day sends you here as Holding; escape with 8+ AP, or 6+ AP while Hydration Carryover is active, or pay -$50G upkeep.";
  }

  if (space.id === 14) {
    return "Collect +$150G and draw a Trail Card immediately.";
  }

  if (space.type === "safe") {
    return "Safe Rest space. No bank change. If your 2% reward buff is active, also draw a Trail Card.";
  }

  if (space.val > 0) {
    return `Collect +$${space.val}G. Positive spaces can gain +$50G from the underdog boost, and 10 AP doubles the payout.`;
  }

  return `Lose -$${Math.abs(space.val)}G when you land here.`;
}

// Show the real-dollar value of the entered $G amounts at the active reward rates.
function updateRedemptionPreview() {
  const { g1, g2 } = getRedemptionAmounts();
  const r1 = state.buffs.p1_twoPercent ? 0.02 : 0.01;
  const r2 = state.buffs.p2_twoPercent ? 0.02 : 0.01;
  const totalReal = (g1 * r1 + g2 * r2).toFixed(2);
  document.getElementById("redemption-preview").textContent = `Preview Real Dollar Value: $${totalReal} (Full amount is spent; no remainder carries over)`;
}

// Mode selector: enable only the chosen player's $G input, zero the other, then refresh preview.
function updateRedemptionInputs() {
  const mode = document.getElementById("redemption-player").value;
  const p1Input = document.getElementById("redemption-p1-g");
  const p2Input = document.getElementById("redemption-p2-g");

  p1Input.disabled = mode === "p2";
  p2Input.disabled = mode === "p1";

  if (mode === "p1") p2Input.value = 0;
  if (mode === "p2") p1Input.value = 0;

  updateRedemptionPreview();
}

// Read $G inputs, forcing the non-selected player's amount to 0 based on mode.
function getRedemptionAmounts() {
  const mode = document.getElementById("redemption-player").value;
  let g1 = Number(document.getElementById("redemption-p1-g").value) || 0;
  let g2 = Number(document.getElementById("redemption-p2-g").value) || 0;

  if (mode === "p1") g2 = 0;
  if (mode === "p2") g1 = 0;

  return { g1, g2 };
}

// Event Listeners
// Wire all controls once the DOM is ready, then perform an initial render.
document.addEventListener("DOMContentLoaded", () => {
  buildBoardDOM();

  // Default the turn date to today in local time.
  const today = getLocalDateString();
  document.getElementById("turn-date").value = today;

  // Tabs: toggle the active button/panel so only one section is visible.
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
    });
  });

  // Name inputs: persist trimmed names on change, falling back to defaults when blank.
  document.getElementById("p1-name").addEventListener("change", (e) => {
    state.p1.name = e.target.value.trim() || "Player 1";
    saveState();
  });
  document.getElementById("p2-name").addEventListener("change", (e) => {
    state.p2.name = e.target.value.trim() || "Player 2";
    saveState();
  });

  // Buff checkboxes & counters: persist toggles and numeric values as they change.
  document.querySelectorAll("[data-buff]").forEach((cb) => {
    cb.addEventListener("change", () => {
      state.buffs[cb.dataset.buff] = cb.checked;
      saveState();
    });
  });
  document.querySelectorAll("[data-counter]").forEach((inp) => {
    inp.addEventListener("change", () => {
      state.counters[inp.dataset.counter] = Number(inp.value) || 0;
      saveState();
    });
  });

  // AP checkboxes: recalculate the AP/dice summary whenever a habit input changes.
  document.querySelectorAll(".ap-check, #hab-double-wkout").forEach((el) => {
    el.addEventListener("change", updateAPSummary);
  });

  // Sync holding checkbox when switching player: reflect that player's Holding status and escape threshold.
  document.getElementById("turn-player").addEventListener("change", (e) => {
    document.getElementById("turn-in-holding").checked = state[e.target.value].inHolding;
    document.getElementById('turn-holding-label').textContent = `Currently in Holding (${getHoldingEscapeAP(e.target.value)}+ AP escapes; forfeits movement)`;
  });

  // Dice Roller Button: convert selected AP into 0/1/2 dice and prefill move-spaces.
  document.getElementById("btn-roll-dice").addEventListener("click", () => {
    const ap = getSelectedAP();
    const out = document.getElementById("dice-output");
    if (ap < 4) {
      document.getElementById("move-spaces").value = 0;
      out.textContent = ap === 0 ? "0 AP earned: Sent to Holding (0 spaces)." : "1–3 AP earned: 0 dice rolls (stay put).";
      return;
    }
    const d1 = Math.floor(Math.random() * 6) + 1;
    if (ap <= 7) {
      document.getElementById("move-spaces").value = d1;
      out.textContent = `Rolled 1d6: [${d1}] -> Move ${d1} spaces.`;
    } else {
      const d2 = Math.floor(Math.random() * 6) + 1;
      const sum = d1 + d2;
      document.getElementById("move-spaces").value = sum;
      out.textContent = `Rolled 2d6: [${d1}] + [${d2}] = ${sum} spaces${ap === 10 ? " (2x Pay Active!)" : ""}!`;
    }
  });

  // Submit Turn: snapshot for undo, resolve Holding/movement/payouts, log the ledger, reset the form.
  document.getElementById("turn-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const pk = document.getElementById("turn-player").value;
    const otherKey = pk === "p1" ? "p2" : "p1";
    const player = state[pk];
    const date = document.getElementById("turn-date").value || getLocalDateString();
    const ap = getSelectedAP();
    const spacesMoved = Number(document.getElementById("move-spaces").value) || 0;
    const isHighAP = document.getElementById("turn-high-ap").checked;
    const wasInHolding = document.getElementById("turn-in-holding").checked;

    let delta = 0;
    let notes = [];
    let newSpace = player.space;
    const holdingEscapeAP = getHoldingEscapeAP(pk);

    pushHistorySnapshot();

    // 1. Holding logic: escape with enough AP (movement forfeited) or pay $50 upkeep;
    // 0 AP sends a player who was not in Holding to space 7.
    if (wasInHolding) {
      if (ap >= holdingEscapeAP) {
        player.inHolding = false;
        notes.push(`Escaped Holding with ${holdingEscapeAP}+ AP (movement forfeited)`);
      } else {
        delta -= 50;
        notes.push(`Stayed in Holding (-$50G upkeep; need ${holdingEscapeAP}+ AP to escape)`);
      }
    } else if (ap === 0) {
      player.inHolding = true;
      newSpace = 7;
      notes.push("0 AP -> Sent to Holding (Space 7)");
    } else if (spacesMoved > 0) {
      // 2. Normal movement: wrap past space 27 and apply Launch payout modifiers on pass.
      const rawNext = player.space + spacesMoved;
      const passedGo = rawNext >= 28;
      newSpace = rawNext % 28;

      if (passedGo) {
        let goPay = player.bank < 0 ? 200 : 400;
        if (state.buffs[`${pk}_hydro`]) goPay += 100;
        if (isHighAP && player.bank >= 0) goPay += 200;
        if (ap === 10) goPay *= 2;
        delta += goPay;
        notes.push(`Passed Launch (+$${goPay}G)`);
      }

      // 3. Landed-space effect: tile payout with underdog/10-AP boosts, plus trail-card and rendezvous flags.
      const landed = BOARD_SPACES[newSpace];
      let tilePay = landed.val;
      if (tilePay > 0) {
        // Underdog catch-up (+$50G if trailing by > $1000G)
        if (state[otherKey].bank - player.bank > 1000) {
          tilePay += 50;
          notes.push("Underdog +$50G");
        }
        // Perfect 10 AP doubles positive tile payout
        if (ap === 10) {
          tilePay *= 2;
          notes.push("10 AP 2x Tile Pay");
        }
      }
      delta += tilePay;

      if (newSpace === 14) {
        notes.push("Space 14 Recovery Corner -> Draw Trail Card!");
      } else if (landed.type === "safe" && newSpace !== 7 && state.buffs[`${pk}_twoPercent`]) {
        notes.push("Buffed Safe Rest -> Draw Trail Card!");
      }

      // Check same-space rendezvous trigger
      if (newSpace !== 0 && newSpace !== 7 && newSpace === state[otherKey].space && !state[otherKey].inHolding) {
        notes.push("RENDEZVOUS! Landed on partner's space — roll a 7-day challenge!");
      }
    } else {
      notes.push("1–3 AP (0 Rolls, stayed put)");
    }

    player.space = newSpace;
    player.bank += delta;

    state.ledger.unshift({
      date,
      playerName: player.name,
      apInfo: `${ap} AP (${spacesMoved} sp)`,
      spaceInfo: `#${newSpace} ${BOARD_SPACES[newSpace].name}`,
      delta,
      newBank: player.bank,
      note: notes.join(" • ")
    });

    // Reset form: clear AP/high-AP checkboxes, move count, and dice output after a successful turn.
    document.querySelectorAll(".ap-check, #hab-double-wkout, #turn-high-ap").forEach((c) => (c.checked = false));
    document.getElementById("move-spaces").value = 0;
    document.getElementById("dice-output").textContent = "";
    updateAPSummary();
    saveState();
  });

  // Trail card roller: pick one of six CHANCE_EVENTS and reveal the result box.
  document.getElementById("btn-draw-trail-card").addEventListener("click", () => {
    const roll = Math.floor(Math.random() * 6);
    const box = document.getElementById("trail-card-result");
    box.textContent = `Trail Card: ${CHANCE_EVENTS[roll]}`;
    box.classList.remove("hidden");
  });

  // Manual Adjustment: add an arbitrary $G delta to a player and log it (undoable).
  document.getElementById("manual-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const pk = document.getElementById("man-player").value;
    const amt = Number(document.getElementById("man-amount").value) || 0;
    const note = document.getElementById("man-note").value.trim();
    pushHistorySnapshot();
    state[pk].bank += amt;
    state.ledger.unshift({
      date: getLocalDateString(),
      playerName: state[pk].name,
      apInfo: "Manual",
      spaceInfo: `#${state[pk].space}`,
      delta: amt,
      newBank: state[pk].bank,
      note
    });
    document.getElementById("man-note").value = "";
    saveState();
  });

  // Rendezvous challenge controls: roll a 1-6 mission with a 7-day deadline (or edit it);
  // win/fail pays or penalizes both players and clears the challenge.
  document.getElementById("btn-roll-challenge").addEventListener("click", () => {
    const roll = String(Math.floor(Math.random() * 6) + 1);
    const deadlineDate = new Date();
    deadlineDate.setDate(deadlineDate.getDate() + 7);
    state.challenge.mission = roll;
    state.challenge.deadline = getLocalDateString(deadlineDate);
    saveState();
  });

  document.getElementById("challenge-mission-select").addEventListener("change", (e) => {
    state.challenge.mission = e.target.value;
    saveState();
  });

  document.getElementById("challenge-deadline").addEventListener("change", (e) => {
    state.challenge.deadline = e.target.value;
    saveState();
  });

  document.getElementById("btn-challenge-win").addEventListener("click", () => {
    // $G payout by mission number; #5's reward is the shield granted below instead.
    const rewards = { "1": 350, "2": 250, "3": 300, "4": 350, "5": 0, "6": 500 };
    const m = state.challenge.mission;
    if (!m) return alert("Select or roll an active rendezvous challenge first.");
    const payout = rewards[m] || 0;
    pushHistorySnapshot();
    ["p1", "p2"].forEach((pk) => {
      if (m === "5") state.buffs[`${pk}_shield`] = true;
      state[pk].bank += payout;
      state.ledger.unshift({
        date: getLocalDateString(),
        playerName: state[pk].name,
        apInfo: "Challenge Win",
        spaceInfo: `#${state[pk].space}`,
        delta: payout,
        newBank: state[pk].bank,
        note: m === "5" ? "Rendezvous #5 completed: earned 1 Streak Shield!" : `Rendezvous #${m} completed (+$${payout}G)`
      });
    });
    state.challenge = { mission: "", deadline: "" };
    saveState();
  });

  document.getElementById("btn-challenge-fail").addEventListener("click", () => {
    if (!state.challenge.mission) return alert("No active rendezvous challenge to fail.");
    pushHistorySnapshot();
    ["p1", "p2"].forEach((pk) => {
      state[pk].bank -= 150;
      state.ledger.unshift({
        date: getLocalDateString(),
        playerName: state[pk].name,
        apInfo: "Challenge Miss",
        spaceInfo: `#${state[pk].space}`,
        delta: -150,
        newBank: state[pk].bank,
        note: `Rendezvous #${state.challenge.mission} failed (-$150G penalty)`
      });
    });
    state.challenge = { mission: "", deadline: "" };
    saveState();
  });

  // Reward redemption form: validate balances, spend $G at each player's reward rate, and log real dollars.
  ["redemption-p1-g", "redemption-p2-g", "redemption-player"].forEach((id) => {
    const eventName = id === "redemption-player" ? "change" : "input";
    document.getElementById(id).addEventListener(eventName, id === "redemption-player" ? updateRedemptionInputs : updateRedemptionPreview);
  });

  document.getElementById("redemption-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const { g1, g2 } = getRedemptionAmounts();
    const desc = document.getElementById("redemption-desc").value.trim();

    if (g1 <= 0 && g2 <= 0) return alert("Enter a bank amount above $0G.");
    if (g1 > 0 && state.p1.bank < g1) return alert(`${state.p1.name} does not have enough positive $G.`);
    if (g2 > 0 && state.p2.bank < g2) return alert(`${state.p2.name} does not have enough positive $G.`);

    const r1 = state.buffs.p1_twoPercent ? 0.02 : 0.01;
    const r2 = state.buffs.p2_twoPercent ? 0.02 : 0.01;
    const realUnlocked = (g1 * r1 + g2 * r2).toFixed(2);

    const names = [];
    pushHistorySnapshot();
    if (g1 > 0) {
      state.p1.bank -= g1;
      names.push(`${state.p1.name} ($${g1}G)`);
    }
    if (g2 > 0) {
      state.p2.bank -= g2;
      names.push(`${state.p2.name} ($${g2}G)`);
    }

    state.redemptions.unshift({
      date: getLocalDateString(),
      who: names.join(" + "),
      gSpent: g1 + g2,
      realUnlocked,
      desc
    });

    document.getElementById("redemption-p1-g").value = 0;
    document.getElementById("redemption-p2-g").value = 0;
    document.getElementById("redemption-desc").value = "";
    saveState();
  });

  // Undo Last Ledger Entry: restore the newest pre-action snapshot and keep the remaining stack.
  document.getElementById("btn-undo-last").addEventListener("click", () => {
    if (!state.history.length) return;
    const previous = state.history.shift();
    state = mergeStateDefaults(DEFAULT_STATE, { ...previous, history: state.history });
    saveState();
  });

  // Export / Import / Reset: back up to JSON, restore (with legacy migration), or wipe all progress.
  document.getElementById("btn-export").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `pursuit-backup-${today}.json`;
      a.click();
      URL.revokeObjectURL(url);
  });

  document.getElementById("input-import").addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const parsed = migrateLegacyStateKeys(JSON.parse(ev.target.result));
        state = mergeStateDefaults(DEFAULT_STATE, parsed);
        saveState();
        alert("Backup restored successfully!");
      } catch {
        alert("Invalid JSON backup file.");
      }
    };
    reader.readAsText(file);
  });

  document.getElementById("btn-reset").addEventListener("click", () => {
    if (confirm("Reset all game progress, bank balances, and ledger history?")) {
      state = structuredClone(DEFAULT_STATE);
      saveState();
    }
  });

  // Initial UI state: sync redemption inputs, AP summary, and the fully rendered view.
  updateRedemptionInputs();
  updateAPSummary();
  renderAll();
});
