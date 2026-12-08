const STORAGE_KEY = "healthy_living_monopoly_hard_mode_v1";

// 28-Space Board Definition (Grid coordinates r=1..8, c=1..8)
const BOARD_SPACES = [
  { id: 0,  name: "GO (Collect $400G)", val: 400,  type: "corner", r: 8, c: 8 },
  { id: 1,  name: "Morning Walk",      val: 100,  type: "pos",    r: 8, c: 7 },
  { id: 2,  name: "Impulse Snack",     val: -50,  type: "neg",    r: 8, c: 6 },
  { id: 3,  name: "Hydration Hit",     val: 150,  type: "pos",    r: 8, c: 5 },
  { id: 4,  name: "Meal Prep Win",     val: 200,  type: "pos",    r: 8, c: 4 },
  { id: 5,  name: "Late Craving",      val: -100, type: "neg",    r: 8, c: 3 },
  { id: 6,  name: "Clean Streak",      val: 150,  type: "pos",    r: 8, c: 2 },
  { id: 7,  name: "Safe Rest / Jail",  val: 0,    type: "safe",   r: 8, c: 1 },
  { id: 8,  name: "Cardio Boost",      val: 150,  type: "pos",    r: 7, c: 1 },
  { id: 9,  name: "Skipped Stretch",   val: -50,  type: "neg",    r: 6, c: 1 },
  { id: 10, name: "Safe Rest Stop",    val: 0,    type: "safe",   r: 5, c: 1 },
  { id: 11, name: "Protein Goal",      val: 200,  type: "pos",    r: 4, c: 1 },
  { id: 12, name: "Takeout Tempt.",    val: -100, type: "neg",    r: 3, c: 1 },
  { id: 13, name: "Heavy Lift",        val: 250,  type: "pos",    r: 2, c: 1 },
  { id: 14, name: "Active Recovery + Chance", val: 150, type: "corner", r: 1, c: 1 },
  { id: 15, name: "Extra Water",       val: 100,  type: "pos",    r: 1, c: 2 },
  { id: 16, name: "Sugar Slip",        val: -100, type: "neg",    r: 1, c: 3 },
  { id: 17, name: "Safe Rest Stop",    val: 0,    type: "safe",   r: 1, c: 4 },
  { id: 18, name: "Long Dog Walk",     val: 200,  type: "pos",    r: 1, c: 5 },
  { id: 19, name: "Weekend Feast",     val: -150, type: "neg",    r: 1, c: 6 },
  { id: 20, name: "Macro Bullseye",    val: 250,  type: "pos",    r: 1, c: 7 },
  { id: 21, name: "Safe Rest Stop",    val: 0,    type: "safe",   r: 1, c: 8 },
  { id: 22, name: "Zero Alcohol",      val: 150,  type: "pos",    r: 2, c: 8 },
  { id: 23, name: "Soda / Treat Tax",  val: -50,  type: "neg",    r: 3, c: 8 },
  { id: 24, name: "PR Milestone",      val: 300,  type: "pos",    r: 4, c: 8 },
  { id: 25, name: "Missed Log",        val: -100, type: "neg",    r: 5, c: 8 },
  { id: 26, name: "Home Cooked",       val: 200,  type: "pos",    r: 6, c: 8 },
  { id: 27, name: "Full Sweep",        val: 350,  type: "pos",    r: 7, c: 8 }
];

const CHANCE_EVENTS = [
  "1 — Meal Prep Dividend: Collect +$200G immediately if tomorrow's dinner is already planned.",
  "2 — Tactical Draft: Jump forward to your partner's space (if behind) and collect that tile's effect.",
  "3 — Double-Or-Nothing: Wager up to $300G from your bank: hit 8+ AP tomorrow to double it, or lose the wager.",
  "4 — Restaurant Scout: Claim automatic restaurant/cuisine selection power for the next pooled cash-in.",
  "5 — Streak Shield: Gain 1 Freeze Token (protects your 2% Streak Buff once if you dip below 6 AP).",
  "6 — Macro Tax Refund: Collect +$150G for every consecutive day you met your Calorie Target this week."
];

const DEFAULT_STATE = {
  p1: { name: "Player 1", space: 0, bank: 0, inJail: false },
  p2: { name: "Player 2", space: 0, bank: 0, inJail: false },
  buffs: {
    p1_twoPercent: false, p2_twoPercent: false,
    p1_guiltFree: false,  p2_guiltFree: false,
    p1_autoPilot: false,  p2_autoPilot: false,
    p1_weekend: false,    p2_weekend: false,
    p1_hydro: false,      p2_hydro: false,
    p1_shield: false,     p2_shield: false,
    p1_doubleWorkout: false, p2_doubleWorkout: false
  },
  counters: {
    p1_cleanDays: 0, p2_cleanDays: 0,
    p1_prepDays: 0,  p2_prepDays: 0
  },
  coop: { mission: "", deadline: "" },
  ledger: [],
  cashouts: []
};

let state = loadState();

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_STATE);
    return { ...structuredClone(DEFAULT_STATE), ...JSON.parse(raw) };
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  renderAll();
}

function formatG(val) {
  return val < 0 ? `-$${Math.abs(val)}G` : `$${val}G`;
}

// Initialize Board Tiles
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

function renderAll() {
  // Names
  document.getElementById("p1-name").value = state.p1.name;
  document.getElementById("p2-name").value = state.p2.name;
  document.getElementById("hub-p1-col").textContent = state.p1.name;
  document.getElementById("hub-p2-col").textContent = state.p2.name;
  document.querySelector('#turn-player option[value="p1"]').textContent = state.p1.name;
  document.querySelector('#turn-player option[value="p2"]').textContent = state.p2.name;
  document.querySelector('#man-player option[value="p1"]').textContent = state.p1.name;
  document.querySelector('#man-player option[value="p2"]').textContent = state.p2.name;
  document.querySelector('#co-player option[value="p1"]').textContent = `${state.p1.name} Only`;
  document.querySelector('#co-player option[value="p2"]').textContent = `${state.p2.name} Only`;

  // Stats & Rates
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

    // Status flags
    const flagsEl = document.getElementById(`${pk}-flags`);
    flagsEl.innerHTML = "";
    const otherKey = pk === "p1" ? "p2" : "p1";
    if (state[otherKey].bank - p.bank > 1000) {
      flagsEl.innerHTML += `<span class="flag-pill">Underdog Bank Heist (+$50G on +$G tiles)</span>`;
    }
    if (p.bank < 0) {
      flagsEl.innerHTML += `<span class="flag-pill danger">Overdraft (Half GO / No Cash-Out)</span>`;
    }
    if (p.bank > 3000) {
      flagsEl.innerHTML += `<span class="flag-pill danger">Hoarding Alert (&gt;$3,000G: -$100G Sun unless 50+ AP)</span>`;
    }
    if (p.inJail) {
      flagsEl.innerHTML += `<span class="flag-pill danger">IN JAIL (Need 8+ AP to escape)</span>`;
    }
  });

  // Tokens on board
  BOARD_SPACES.forEach((sp) => {
    const container = document.getElementById(`tokens-${sp.id}`);
    if (container) container.innerHTML = "";
  });
  const t1 = document.getElementById(`tokens-${state.p1.space}`);
  if (t1) t1.innerHTML += `<span class="token p1">${state.p1.name.slice(0, 6)}</span>`;
  const t2 = document.getElementById(`tokens-${state.p2.space}`);
  if (t2) t2.innerHTML += `<span class="token p2">${state.p2.name.slice(0, 6)}</span>`;

  // Buff checkboxes & counters
  document.querySelectorAll("[data-buff]").forEach((cb) => {
    cb.checked = !!state.buffs[cb.dataset.buff];
  });
  document.querySelectorAll("[data-counter]").forEach((inp) => {
    inp.value = state.counters[inp.dataset.counter] || 0;
  });

  // Co-op mission
  document.getElementById("coop-mission-select").value = state.coop.mission || "";
  document.getElementById("coop-deadline").value = state.coop.deadline || "";

  // Ledger table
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

  // Cashout table
  const coBody = document.getElementById("cashout-tbody");
  coBody.innerHTML = state.cashouts.length
    ? state.cashouts.map((c) => `
      <tr>
        <td>${c.date}</td>
        <td>${c.who}</td>
        <td>${formatG(c.gSpent)}</td>
        <td><strong>$${c.realUnlocked}</strong></td>
        <td>${c.desc}</td>
      </tr>
    `).join("")
    : `<tr><td colspan="5" style="text-align:center;color:#64748b;">No rewards redeemed yet.</td></tr>`;

  updateCashoutPreview();
}

// Calculate AP in real time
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

function updateAPSummary() {
  const ap = getSelectedAP();
  document.getElementById("calc-ap").textContent = ap;
  let rollText = "0 Rolls -> JAIL";
  if (ap >= 1 && ap <= 3) rollText = "0 Rolls (Stay Put)";
  else if (ap >= 4 && ap <= 7) rollText = "1 Die (1d6)";
  else if (ap >= 8 && ap <= 9) rollText = "2 Dice (2d6)";
  else if (ap === 10) rollText = "2 Dice (2d6) + 2x Pay!";
  document.getElementById("calc-dice").textContent = rollText;
}

function updateCashoutPreview() {
  const g1 = Number(document.getElementById("co-p1-g").value) || 0;
  const g2 = Number(document.getElementById("co-p2-g").value) || 0;
  const r1 = state.buffs.p1_twoPercent ? 0.02 : 0.01;
  const r2 = state.buffs.p2_twoPercent ? 0.02 : 0.01;
  const totalReal = (g1 * r1 + g2 * r2).toFixed(2);
  document.getElementById("co-preview").textContent = `Preview Real Dollar Value: $${totalReal} (Full amount is spent; no remainder carries over)`;
}

// Event Listeners
document.addEventListener("DOMContentLoaded", () => {
  buildBoardDOM();

  const today = new Date().toISOString().split("T")[0];
  document.getElementById("turn-date").value = today;

  // Tabs
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
    });
  });

  // Name inputs
  document.getElementById("p1-name").addEventListener("change", (e) => {
    state.p1.name = e.target.value.trim() || "Player 1";
    saveState();
  });
  document.getElementById("p2-name").addEventListener("change", (e) => {
    state.p2.name = e.target.value.trim() || "Player 2";
    saveState();
  });

  // Buff checkboxes & counters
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

  // AP checkboxes
  document.querySelectorAll(".ap-check, #hab-double-wkout").forEach((el) => {
    el.addEventListener("change", updateAPSummary);
  });

  // Sync jail checkbox when switching player
  document.getElementById("turn-player").addEventListener("change", (e) => {
    document.getElementById("turn-in-jail").checked = state[e.target.value].inJail;
  });

  // Dice Roller Button
  document.getElementById("btn-roll-dice").addEventListener("click", () => {
    const ap = getSelectedAP();
    const out = document.getElementById("dice-output");
    if (ap < 4) {
      document.getElementById("move-spaces").value = 0;
      out.textContent = ap === 0 ? "0 AP earned: Sent to Jail (0 spaces)." : "1–3 AP earned: 0 dice rolls (stay put).";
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

  // Submit Turn
  document.getElementById("turn-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const pk = document.getElementById("turn-player").value;
    const otherKey = pk === "p1" ? "p2" : "p1";
    const player = state[pk];
    const date = document.getElementById("turn-date").value || today;
    const ap = getSelectedAP();
    const spacesMoved = Number(document.getElementById("move-spaces").value) || 0;
    const isHighAP = document.getElementById("turn-high-ap").checked;
    const wasInJail = document.getElementById("turn-in-jail").checked;

    let delta = 0;
    let notes = [];
    let newSpace = player.space;

    // 1. Handle Jail Logic
    if (wasInJail) {
      if (ap >= 8) {
        player.inJail = false;
        notes.push("Escaped Jail with 8+ AP (movement forfeited)");
      } else {
        delta -= 50;
        notes.push("Stayed in Jail (-$50G upkeep; need 8+ AP to escape)");
      }
    } else if (ap === 0) {
      player.inJail = true;
      newSpace = 7;
      notes.push("0 AP -> Sent to Jail (Space 7)");
    } else if (spacesMoved > 0) {
      // 2. Normal Movement
      const rawNext = player.space + spacesMoved;
      const passedGo = rawNext >= 28;
      newSpace = rawNext % 28;

      if (passedGo) {
        let goPay = player.bank < 0 ? 200 : 400;
        if (state.buffs[`${pk}_hydro`]) goPay += 100;
        if (isHighAP && player.bank >= 0) goPay += 200;
        if (ap === 10) goPay *= 2;
        delta += goPay;
        notes.push(`Passed GO (+$${goPay}G)`);
      }

      // 3. Landed Space Effect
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
        notes.push("Space 14 Active Recovery -> Roll Chance Die!");
      } else if (landed.type === "safe" && state.buffs[`${pk}_twoPercent`]) {
        notes.push("Buffed Safe Stop -> Roll Chance Die!");
      }

      // Check Same-Space Co-op Rendezvous
      if (newSpace !== 0 && newSpace !== 7 && newSpace === state[otherKey].space && !state[otherKey].inJail) {
        notes.push("CO-OP RENDEZVOUS! Landed on partner's space — roll 7-day mission!");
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

    // Reset form checkboxes
    document.querySelectorAll(".ap-check, #hab-double-wkout, #turn-high-ap").forEach((c) => (c.checked = false));
    document.getElementById("move-spaces").value = 0;
    document.getElementById("dice-output").textContent = "";
    updateAPSummary();
    saveState();
  });

  // Chance Roller
  document.getElementById("btn-roll-chance").addEventListener("click", () => {
    const roll = Math.floor(Math.random() * 6);
    const box = document.getElementById("chance-result");
    box.textContent = `Rolled ${CHANCE_EVENTS[roll]}`;
    box.classList.remove("hidden");
  });

  // Manual Adjustment
  document.getElementById("manual-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const pk = document.getElementById("man-player").value;
    const amt = Number(document.getElementById("man-amount").value) || 0;
    const note = document.getElementById("man-note").value.trim();
    state[pk].bank += amt;
    state.ledger.unshift({
      date: today,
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

  // Co-op Mission Controls
  document.getElementById("btn-roll-coop").addEventListener("click", () => {
    const roll = String(Math.floor(Math.random() * 6) + 1);
    const deadlineDate = new Date();
    deadlineDate.setDate(deadlineDate.getDate() + 7);
    state.coop.mission = roll;
    state.coop.deadline = deadlineDate.toISOString().split("T")[0];
    saveState();
  });

  document.getElementById("coop-mission-select").addEventListener("change", (e) => {
    state.coop.mission = e.target.value;
    saveState();
  });

  document.getElementById("coop-deadline").addEventListener("change", (e) => {
    state.coop.deadline = e.target.value;
    saveState();
  });

  document.getElementById("btn-coop-win").addEventListener("click", () => {
    const rewards = { "1": 350, "2": 250, "3": 300, "4": 350, "5": 0, "6": 500 };
    const m = state.coop.mission;
    if (!m) return alert("Select or roll an active Co-op mission first.");
    const payout = rewards[m] || 0;
    ["p1", "p2"].forEach((pk) => {
      if (m === "5") state.buffs[`${pk}_shield`] = true;
      state[pk].bank += payout;
      state.ledger.unshift({
        date: today,
        playerName: state[pk].name,
        apInfo: "Co-op Win",
        spaceInfo: `#${state[pk].space}`,
        delta: payout,
        newBank: state[pk].bank,
        note: m === "5" ? "Co-op #5 Completed: Earned 1 Streak Shield!" : `Co-op #${m} Completed (+$${payout}G)`
      });
    });
    state.coop = { mission: "", deadline: "" };
    saveState();
  });

  document.getElementById("btn-coop-fail").addEventListener("click", () => {
    if (!state.coop.mission) return alert("No active Co-op mission to fail.");
    ["p1", "p2"].forEach((pk) => {
      state[pk].bank -= 150;
      state.ledger.unshift({
        date: today,
        playerName: state[pk].name,
        apInfo: "Co-op Fail",
        spaceInfo: `#${state[pk].space}`,
        delta: -150,
        newBank: state[pk].bank,
        note: `Co-op #${state.coop.mission} Failed (-$150G penalty)`
      });
    });
    state.coop = { mission: "", deadline: "" };
    saveState();
  });

  // Cash-Out Form
  ["co-p1-g", "co-p2-g", "co-player"].forEach((id) => {
    document.getElementById(id).addEventListener("input", updateCashoutPreview);
  });

  document.getElementById("cashout-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const g1 = Number(document.getElementById("co-p1-g").value) || 0;
    const g2 = Number(document.getElementById("co-p2-g").value) || 0;
    const desc = document.getElementById("co-desc").value.trim();

    if (g1 <= 0 && g2 <= 0) return alert("Enter a Game Dollar amount above $0G.");
    if (g1 > 0 && state.p1.bank < g1) return alert(`${state.p1.name} does not have enough positive $G.`);
    if (g2 > 0 && state.p2.bank < g2) return alert(`${state.p2.name} does not have enough positive $G.`);

    const r1 = state.buffs.p1_twoPercent ? 0.02 : 0.01;
    const r2 = state.buffs.p2_twoPercent ? 0.02 : 0.01;
    const realUnlocked = (g1 * r1 + g2 * r2).toFixed(2);

    const names = [];
    if (g1 > 0) {
      state.p1.bank -= g1;
      names.push(`${state.p1.name} ($${g1}G)`);
    }
    if (g2 > 0) {
      state.p2.bank -= g2;
      names.push(`${state.p2.name} ($${g2}G)`);
    }

    state.cashouts.unshift({
      date: today,
      who: names.join(" + "),
      gSpent: g1 + g2,
      realUnlocked,
      desc
    });

    document.getElementById("co-p1-g").value = 0;
    document.getElementById("co-p2-g").value = 0;
    document.getElementById("co-desc").value = "";
    saveState();
  });

  // Undo Last Ledger Entry
  document.getElementById("btn-undo-last").addEventListener("click", () => {
    if (!state.ledger.length) return;
    const last = state.ledger.shift();
    const pk = last.playerName === state.p2.name ? "p2" : "p1";
    state[pk].bank -= last.delta;
    saveState();
  });

  // Export / Import / Reset
  document.getElementById("btn-export").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `healthy-living-monopoly-backup-${today}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById("input-import").addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const parsed = JSON.parse(ev.target.result);
        state = { ...structuredClone(DEFAULT_STATE), ...parsed };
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

  updateAPSummary();
  renderAll();
});
