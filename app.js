/* ═══════════════════════════════════════════════════════════
   In-Between Game Tracker  —  Firebase Multiplayer
   ═══════════════════════════════════════════════════════════ */

// ── Firebase SDK (loaded from CDN, no npm/build needed) ─────
import { initializeApp }
  from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getDatabase, ref, set, update, push, remove, get, onValue }
  from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js';

// ── Firebase config ──────────────────────────────────────────
const firebaseConfig = {
  apiKey: "AIzaSyBNlDj-ZBwH1bqvT-Qry6ZNZoet7mkSt7E",
  authDomain: "inbetween-game-9b749.firebaseapp.com",
  databaseURL: "https://inbetween-game-9b749-default-rtdb.firebaseio.com",
  projectId: "inbetween-game-9b749",
  storageBucket: "inbetween-game-9b749.firebasestorage.app",
  messagingSenderId: "373345552651",
  appId: "1:373345552651:web:5d40eaa32e1840e7f97a0e"
};

const firebaseApp = initializeApp(firebaseConfig);
const db          = getDatabase(firebaseApp);

// ── Session state ────────────────────────────────────────────
let gameCode   = null;   // e.g. "KITE-42"
let myPlayerId = null;   // stable Firebase push key stored in localStorage
let isHost     = false;  // true if this device created the game
let gameRef    = null;   // ref to /games/<gameCode>
let unsubGame  = null;   // unsubscribe fn for the game listener

// ── Local cache (hydrated by onValue listener) ───────────────
let players    = [];
let pot        = 0;
let ledger     = [];
let rounds     = 0;
let largestBet = 0;

// ── Bet staging (local only — not synced) ────────────────────
let currentBet = null;

// ── Helpers ──────────────────────────────────────────────────
const fmt = (n) => {
  const sign = n < 0 ? '-' : '';
  return sign + '$' + Math.abs(n).toFixed(2);
};
const timestamp = () =>
  new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const playerById = (id) =>
  players.find((p) => String(p.id) === String(id));
const escHtml = (s) =>
  s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

// ── Game-code generator ──────────────────────────────────────
const CODE_WORDS = [
  'KITE','FROG','GOLD','BIRD','STAR','MOON','DECK','CARD',
  'KING','JACK','ACES','CHIP','COIN','DICE','WILD','DRAW',
  'CLUB','SPADE','HEART','DEAL','HAND','ANTE','BANK','CASH',
  'JADE','RUBY','OPAL','ZINC','BOLT','GALE','PIKE','REEF',
];
function generateGameCode() {
  const word = CODE_WORDS[Math.floor(Math.random() * CODE_WORDS.length)];
  const num  = String(Math.floor(Math.random() * 90) + 10);
  return `${word}-${num}`;
}

// Get or create a stable player ID for this browser
function getMyPlayerId() {
  let id = localStorage.getItem('ibPlayerId');
  if (!id) {
    id = push(ref(db, '_tmp')).key;   // generate a push key client-side
    localStorage.setItem('ibPlayerId', id);
  }
  return id;
}

// ── Firebase write helpers ───────────────────────────────────
function syncState(partial) {
  return update(ref(db, `games/${gameCode}`), partial);
}
function pushLedgerEntry(title, cssClass) {
  return push(ref(db, `games/${gameCode}/ledger`), {
    title, cssClass: cssClass || '', time: timestamp(), ts: Date.now(),
  });
}

/* ═══════════════════════════════════════════════════════════
   DOM REFS
   ═══════════════════════════════════════════════════════════ */

// Screens
const lobbyScreen  = document.getElementById('lobbyScreen');
const signinScreen = document.getElementById('signinScreen');
const gameScreen   = document.getElementById('gameScreen');

// Lobby
const hostGameBtn      = document.getElementById('hostGameBtn');
const joinCodeInput    = document.getElementById('joinCodeInput');
const joinGameBtn      = document.getElementById('joinGameBtn');
const lobbyError       = document.getElementById('lobbyError');
const gameCodeDisplay  = document.getElementById('gameCodeDisplay');
const gameCodeText     = document.getElementById('gameCodeText');
const copyCodeBtn      = document.getElementById('copyCodeBtn');
const connectionStatus = document.getElementById('connectionStatus');

// Sign-in
const signinGameCode  = document.getElementById('signinGameCode');
const signinForm      = document.getElementById('signinForm');
const signinName      = document.getElementById('signinName');
const signinWallet    = document.getElementById('signinWallet');
const waitingList     = document.getElementById('waitingList');
const waitingPlayers  = document.getElementById('waitingPlayers');
const startGameBtn    = document.getElementById('startGameBtn');
const waitingForHost  = document.getElementById('waitingForHost');

// Game
const potTotalEl        = document.getElementById('potTotal');
const largestBetEl      = document.getElementById('largestBet');
const totalRoundsEl     = document.getElementById('totalRounds');
const betPlayerSelect   = document.getElementById('betPlayerSelect');
const betCustomInput    = document.getElementById('betCustom');
const setBetCustomBtn   = document.getElementById('setBetCustom');
const allInBtn          = document.getElementById('allInBtn');
const allInAmount       = document.getElementById('allInAmount');
const currentBetDisplay = document.getElementById('currentBetDisplay');
const winBtn            = document.getElementById('winBtn');
const loseBtn           = document.getElementById('loseBtn');
const postBtn           = document.getElementById('postBtn');
const betWarning        = document.getElementById('betWarning');
const playerCardsEl     = document.getElementById('playerCards');
const ledgerListEl      = document.getElementById('ledgerList');
const ledgerEmptyEl     = document.getElementById('ledgerEmpty');
const footerSummaryEl   = document.getElementById('footerSummary');
const headerGameCode    = document.getElementById('headerGameCode');

// Modals
const summaryModal   = document.getElementById('summaryModal');
const summaryContent = document.getElementById('summaryContent');
const addPlayerModal = document.getElementById('addPlayerModal');
const addPlayerForm  = document.getElementById('addPlayerForm');
const addPlayerName  = document.getElementById('addPlayerName');
const addPlayerWallet= document.getElementById('addPlayerWallet');

/* ═══════════════════════════════════════════════════════════
   SCREEN SWITCHER
   ═══════════════════════════════════════════════════════════ */
function showScreen(id) {
  [lobbyScreen, signinScreen, gameScreen].forEach((s) => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
}

/* ═══════════════════════════════════════════════════════════
   CONNECTION STATUS  (Firebase .info/connected)
   ═══════════════════════════════════════════════════════════ */
onValue(ref(db, '.info/connected'), (snap) => {
  if (snap.val() === true) {
    connectionStatus.textContent = '🟢 Connected';
    connectionStatus.className   = 'conn-status connected';
  } else {
    connectionStatus.textContent = '🟡 Reconnecting…';
    connectionStatus.className   = 'conn-status connecting';
  }
});

/* ═══════════════════════════════════════════════════════════
   LOBBY — HOST
   ═══════════════════════════════════════════════════════════ */
hostGameBtn.addEventListener('click', async () => {
  hostGameBtn.disabled = true;
  hostGameBtn.textContent = 'Creating…';

  gameCode   = generateGameCode();
  isHost     = true;
  myPlayerId = getMyPlayerId();

  try {
    await set(ref(db, `games/${gameCode}`), {
      status:     'waiting',
      hostId:     myPlayerId,
      createdAt:  Date.now(),
      pot:        0,
      rounds:     0,
      largestBet: 0,
      players:    {},
      ledger:     {},
    });

    attachGameListener();
    gameCodeText.textContent = gameCode;
    gameCodeDisplay.classList.remove('hidden');
    lobbyError.style.display = 'none';

    // Move to sign-in screen
    signinGameCode.textContent = gameCode;
    showScreen('signinScreen');
    signinName.focus();

  } catch (err) {
    showLobbyError('Failed to create game. Check your Firebase config.');
    console.error(err);
  } finally {
    hostGameBtn.disabled = false;
    hostGameBtn.textContent = '🎲 Host New Game';
  }
});

/* ═══════════════════════════════════════════════════════════
   LOBBY — JOIN
   ═══════════════════════════════════════════════════════════ */
joinGameBtn.addEventListener('click', joinGame);
joinCodeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') joinGame(); });

async function joinGame() {
  const code = joinCodeInput.value.trim().toUpperCase().replace(/\s+/g,'');
  if (!code) { showLobbyError('Please enter a game code.'); return; }

  joinGameBtn.disabled = true;
  joinGameBtn.textContent = 'Joining…';
  lobbyError.style.display = 'none';

  try {
    const snap = await get(ref(db, `games/${code}`));
    if (!snap.exists()) {
      showLobbyError(`Game "${code}" not found. Double-check the code.`);
      return;
    }

    gameCode   = code;
    isHost     = false;
    myPlayerId = getMyPlayerId();

    attachGameListener();

    // If game already active, go straight to game screen
    const data = snap.val();
    if (data.status === 'active') {
      hydrateState(data);
      showScreen('gameScreen');
      headerGameCode.textContent = gameCode;
      renderAll();
    } else {
      signinGameCode.textContent = gameCode;
      showScreen('signinScreen');
      signinName.focus();
    }

  } catch (err) {
    showLobbyError('Could not connect. Check your internet and try again.');
    console.error(err);
  } finally {
    joinGameBtn.disabled = false;
    joinGameBtn.textContent = 'Join';
  }
}

function showLobbyError(msg) {
  lobbyError.textContent   = msg;
  lobbyError.style.display = '';
}

/* ═══════════════════════════════════════════════════════════
   COPY GAME CODE
   ═══════════════════════════════════════════════════════════ */
copyCodeBtn.addEventListener('click', () => {
  navigator.clipboard.writeText(gameCode).then(() => {
    copyCodeBtn.textContent = 'Copied!';
    setTimeout(() => { copyCodeBtn.textContent = 'Copy'; }, 2000);
  });
});

/* ═══════════════════════════════════════════════════════════
   FIREBASE LISTENER — single source of truth
   ═══════════════════════════════════════════════════════════ */
function attachGameListener() {
  if (unsubGame) unsubGame();
  gameRef  = ref(db, `games/${gameCode}`);
  unsubGame = onValue(gameRef, (snap) => {
    if (!snap.exists()) return;
    const data = snap.val();
    hydrateState(data);

    if (data.status === 'active') {
      headerGameCode.textContent = gameCode;
      showScreen('gameScreen');
      renderAll();
    } else {
      // Still in waiting room — update the waiting list
      renderWaitingList(data);
      // Show/hide start button depending on host status
      startGameBtn.style.display  = isHost ? 'block' : 'none';
      waitingForHost.style.display = isHost ? 'none'  : '';
    }
  });
}

function hydrateState(data) {
  players    = data.players
    ? Object.values(data.players)
    : [];
  pot        = data.pot        ?? 0;
  rounds     = data.rounds     ?? 0;
  largestBet = data.largestBet ?? 0;
  ledger     = data.ledger
    ? Object.values(data.ledger).sort((a, b) => a.ts - b.ts)
    : [];
}

/* ═══════════════════════════════════════════════════════════
   SIGN-IN FLOW
   ═══════════════════════════════════════════════════════════ */

// Wallet preset buttons
document.querySelectorAll('.preset-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    signinWallet.value = btn.dataset.val;
    document.querySelectorAll('.preset-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
  });
});
signinWallet.addEventListener('input', () => {
  document.querySelectorAll('.preset-btn').forEach((b) => b.classList.remove('active'));
});

signinForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name   = signinName.value.trim();
  const amount = parseFloat(signinWallet.value);
  if (!name || !amount || amount <= 0) return;

  if (players.find((p) => p.name.toLowerCase() === name.toLowerCase())) {
    alert(`"${name}" has already joined. Use a different name.`);
    return;
  }

  const submitBtn = signinForm.querySelector('button[type="submit"]');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Joining…';

  try {
    await set(ref(db, `games/${gameCode}/players/${myPlayerId}`), {
      id: myPlayerId, name, startWallet: amount, wallet: amount,
    });

    waitingList.classList.remove('hidden');
    signinForm.reset();
    document.querySelectorAll('.preset-btn').forEach((b) => b.classList.remove('active'));
  } catch (err) {
    alert('Failed to join. Please try again.');
    console.error(err);
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Join Game';
  }
});

function renderWaitingList(data) {
  waitingPlayers.innerHTML = '';
  waitingList.classList.remove('hidden');
  const ps = data?.players ? Object.values(data.players) : players;
  ps.forEach((p) => {
    const row = document.createElement('div');
    row.className = 'waiting-player-row';
    row.innerHTML = `
      <span class="name">${escHtml(p.name)}</span>
      <span class="wallet-tag">${fmt(p.wallet)}</span>
    `;
    waitingPlayers.appendChild(row);
  });
}

// Start game (host only)
startGameBtn.addEventListener('click', async () => {
  if (!isHost) return;
  startGameBtn.disabled = true;
  try {
    await update(ref(db, `games/${gameCode}`), { status: 'active' });
    // onValue fires → switches all devices to game screen automatically
  } catch (err) {
    console.error(err);
    startGameBtn.disabled = false;
  }
});

/* ═══════════════════════════════════════════════════════════
   RENDERING
   ═══════════════════════════════════════════════════════════ */
function renderAll() {
  renderPot();
  renderSelects();
  renderPlayerCards();
  renderLedger();
  renderFooter();
}

function renderPot() {
  potTotalEl.textContent    = fmt(pot);
  largestBetEl.textContent  = fmt(largestBet);
  totalRoundsEl.textContent = rounds;
  allInAmount.textContent   = fmt(pot);
  allInBtn.disabled         = pot <= 0;
}

function renderSelects() {
  const prev = betPlayerSelect.value;
  betPlayerSelect.innerHTML = '';
  players.forEach((p) => {
    const opt = document.createElement('option');
    opt.value       = p.id;
    opt.textContent = `${p.name}  (${fmt(p.wallet)})`;
    betPlayerSelect.appendChild(opt);
  });
  if ([...betPlayerSelect.options].some((o) => o.value === prev)) {
    betPlayerSelect.value = prev;
  }
}

function renderPlayerCards() {
  playerCardsEl.innerHTML = '';
  [...players].sort((a, b) => b.wallet - a.wallet).forEach((p) => {
    const pnl   = p.wallet - p.startWallet;
    const cls   = pnl > 0 ? 'up' : pnl < 0 ? 'down' : 'even';
    const badge = pnl > 0 ? `+${fmt(pnl)}` : pnl < 0 ? `-${fmt(Math.abs(pnl))}` : 'Even';
    const card  = document.createElement('div');
    card.className = 'player-card';
    card.innerHTML = `
      <div>
        <p class="player-name">${escHtml(p.name)}</p>
        <p class="wallet-amt">Wallet: <strong>${fmt(p.wallet)}</strong></p>
        <p class="wallet-amt">Started: ${fmt(p.startWallet)}</p>
      </div>
      <div class="player-card-right">
        <span class="pnl-badge ${cls}">${badge}</span>
      </div>`;
    playerCardsEl.appendChild(card);
  });
}

function renderLedger() {
  ledgerListEl.innerHTML = '';
  if (ledger.length === 0) { ledgerEmptyEl.style.display = ''; return; }
  ledgerEmptyEl.style.display = 'none';
  [...ledger].reverse().forEach((entry) => {
    const item = document.createElement('div');
    item.className = `ledger-item ${entry.cssClass || ''}`;
    item.innerHTML = `
      <span class="l-title">${escHtml(entry.title)}</span>
      <span class="l-meta">${entry.time}</span>`;
    ledgerListEl.appendChild(item);
  });
}

function renderFooter() {
  const totalWallets = players.reduce((s, p) => s + p.wallet, 0);
  footerSummaryEl.textContent =
    `${players.length} players · Pot: ${fmt(pot)} · Total wallets: ${fmt(totalWallets)}`;
}

/* ═══════════════════════════════════════════════════════════
   BETTING — STAGE BET
   ═══════════════════════════════════════════════════════════ */
document.querySelectorAll('[data-betamount]').forEach((btn) => {
  btn.addEventListener('click', () => {
    stageBet(parseFloat(btn.dataset.betamount));
    document.querySelectorAll('[data-betamount]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    betCustomInput.value = '';
  });
});

setBetCustomBtn.addEventListener('click', () => {
  const val = parseFloat(betCustomInput.value);
  if (!val || val <= 0) return;
  stageBet(val);
  document.querySelectorAll('[data-betamount]').forEach((b) => b.classList.remove('active'));
});

allInBtn.addEventListener('click', () => {
  if (pot <= 0) return;
  stageBet(pot);
  document.querySelectorAll('[data-betamount]').forEach((b) => b.classList.remove('active'));
  betCustomInput.value = '';
});

function stageBet(amount) {
  currentBet = amount;
  currentBetDisplay.textContent = fmt(amount);
  winBtn.disabled  = false;
  loseBtn.disabled = false;
  postBtn.disabled = false;
  betWarning.style.display = 'none';
}

function clearBet() {
  currentBet = null;
  currentBetDisplay.textContent = '—';
  winBtn.disabled  = true;
  loseBtn.disabled = true;
  postBtn.disabled = true;
  document.querySelectorAll('[data-betamount]').forEach((b) => b.classList.remove('active'));
  betCustomInput.value = '';
}

/* ═══════════════════════════════════════════════════════════
   OUTCOMES  (writes to Firebase)
   ═══════════════════════════════════════════════════════════ */
winBtn.addEventListener('click',  () => resolveRound('win'));
loseBtn.addEventListener('click', () => resolveRound('lose'));
postBtn.addEventListener('click', () => resolveRound('post'));

async function resolveRound(outcome) {
  if (currentBet === null) return;
  const pid    = String(betPlayerSelect.value);
  const player = playerById(pid);
  if (!player) return;

  const bet = currentBet;
  // Disable buttons while writing
  [winBtn, loseBtn, postBtn].forEach((b) => { b.disabled = true; });

  try {
    if (outcome === 'win') {
      const actualWin = Math.min(bet, pot);
      if (actualWin <= 0) { showWarning('The pot is empty — nothing to win!'); return; }
      await syncState({
        pot:                                  +(pot - actualWin).toFixed(2),
        [`players/${player.id}/wallet`]:      +(player.wallet + actualWin).toFixed(2),
        largestBet:                           Math.max(bet, largestBet),
        rounds:                               rounds + 1,
      });
      await pushLedgerEntry(`${player.name} won ${fmt(actualWin)} from the pot`, 'win-entry');

    } else if (outcome === 'lose') {
      if (player.wallet < bet) { showWarning(`${player.name} only has ${fmt(player.wallet)} — can't cover this bet.`); return; }
      await syncState({
        pot:                                  +(pot + bet).toFixed(2),
        [`players/${player.id}/wallet`]:      +(player.wallet - bet).toFixed(2),
        largestBet:                           Math.max(bet, largestBet),
        rounds:                               rounds + 1,
      });
      await pushLedgerEntry(`${player.name} lost ${fmt(bet)} to the pot`, 'lose-entry');

    } else if (outcome === 'post') {
      const penalty = +(bet * 2).toFixed(2);
      if (player.wallet < penalty) { showWarning(`${player.name} only has ${fmt(player.wallet)} — can't cover the Post penalty of ${fmt(penalty)}.`); return; }
      await syncState({
        pot:                                  +(pot + penalty).toFixed(2),
        [`players/${player.id}/wallet`]:      +(player.wallet - penalty).toFixed(2),
        largestBet:                           Math.max(bet, largestBet),
        rounds:                               rounds + 1,
      });
      await pushLedgerEntry(`${player.name} POSTED ${fmt(penalty)} (matching card — 2× ${fmt(bet)})`, 'post-entry');
    }
  } catch (err) {
    console.error(err);
    showWarning('Write failed — check your connection.');
  }

  clearBet();
  // renderAll() is triggered by the onValue listener automatically
}

function showWarning(msg) {
  betWarning.textContent   = msg;
  betWarning.style.display = '';
  setTimeout(() => { betWarning.style.display = 'none'; }, 4000);
}

/* ═══════════════════════════════════════════════════════════
   LEDGER CLEAR
   ═══════════════════════════════════════════════════════════ */
document.getElementById('clearLedgerBtn').addEventListener('click', async () => {
  await update(ref(db, `games/${gameCode}`), { ledger: {} });
});

/* ═══════════════════════════════════════════════════════════
   HEADER BUTTONS
   ═══════════════════════════════════════════════════════════ */
document.getElementById('newRoundBtn').addEventListener('click', async () => {
  clearBet();
  await syncState({ rounds: rounds + 1 });
  await pushLedgerEntry('— New Round Started —', '');
});

document.getElementById('endGameBtn').addEventListener('click', showSummary);
document.getElementById('summaryBtn').addEventListener('click', showSummary);

// Add Player mid-game
document.getElementById('addPlayerBtn').addEventListener('click', () => {
  addPlayerModal.classList.remove('hidden');
  addPlayerName.focus();
});
document.getElementById('closeAddPlayerBtn').addEventListener('click', () => {
  addPlayerModal.classList.add('hidden');
  addPlayerForm.reset();
});
addPlayerForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name   = addPlayerName.value.trim();
  const amount = parseFloat(addPlayerWallet.value);
  if (!name || !amount || amount <= 0) return;
  if (players.find((p) => p.name.toLowerCase() === name.toLowerCase())) {
    alert(`"${name}" is already in the game.`);
    return;
  }
  const newId = push(ref(db, `games/${gameCode}/players`)).key;
  await set(ref(db, `games/${gameCode}/players/${newId}`), {
    id: newId, name, startWallet: amount, wallet: amount,
  });
  await pushLedgerEntry(`${name} joined the game with ${fmt(amount)}`, '');
  addPlayerModal.classList.add('hidden');
  addPlayerForm.reset();
});

/* ═══════════════════════════════════════════════════════════
   SUMMARY MODAL
   ═══════════════════════════════════════════════════════════ */
function showSummary() {
  summaryContent.innerHTML = '';

  const sorted = [...players].sort(
    (a, b) => (b.wallet - b.startWallet) - (a.wallet - a.startWallet)
  );
  sorted.forEach((p) => {
    const pnl    = p.wallet - p.startWallet;
    const cls    = pnl > 0 ? 'winner' : pnl < 0 ? 'loser' : '';
    const pnlStr = pnl >= 0 ? `+${fmt(pnl)}` : `-${fmt(Math.abs(pnl))}`;
    const row    = document.createElement('div');
    row.className = `summary-row ${cls}`;
    row.innerHTML = `
      <span class="s-name">${escHtml(p.name)}</span>
      <span class="s-pnl" style="color:${pnl>0?'var(--green)':pnl<0?'var(--red)':'var(--muted)'}">${pnlStr} · wallet ${fmt(p.wallet)}</span>`;
    summaryContent.appendChild(row);
  });

  if (pot > 0) {
    const note = document.createElement('p');
    note.className = 'subtext';
    note.style.marginTop = '8px';
    note.textContent = `${fmt(pot)} remains in the pot.`;
    summaryContent.appendChild(note);
  }

  renderSettleUp();
  summaryModal.classList.remove('hidden');
}

function renderSettleUp() {
  const settleList = document.getElementById('settleList');
  settleList.innerHTML = '';

  const balances  = players.map((p) => ({
    name: p.name,
    bal:  Math.round((p.wallet - p.startWallet) * 100),
  }));
  const creditors = balances.filter((b) => b.bal > 0).sort((a, b) => b.bal - a.bal);
  const debtors   = balances.filter((b) => b.bal < 0).sort((a, b) => a.bal - b.bal);
  const transactions = [];

  let ci = 0, di = 0;
  while (ci < creditors.length && di < debtors.length) {
    const credit = creditors[ci];
    const debt   = debtors[di];
    const amount = Math.min(credit.bal, -debt.bal);
    transactions.push({ from: debt.name, to: credit.name, amount: amount / 100 });
    credit.bal += debt.bal;
    debt.bal    = 0;
    if (credit.bal === 0) ci++;
    di++;
  }

  if (transactions.length === 0) {
    const even = document.createElement('p');
    even.className = 'settle-even';
    even.textContent = '🎉 Everyone is even — no payments needed!';
    settleList.appendChild(even);
    return;
  }

  transactions.forEach((t) => {
    const row = document.createElement('div');
    row.className = 'settle-row';
    row.innerHTML = `
      <span class="s-from">${escHtml(t.from)}</span>
      <span class="s-arrow">→</span>
      <span class="s-to">${escHtml(t.to)}</span>
      <span class="s-amt">${fmt(t.amount)}</span>`;
    settleList.appendChild(row);
  });
}

document.getElementById('closeSummaryBtn').addEventListener('click',  () => summaryModal.classList.add('hidden'));
document.getElementById('closeSummaryBtn2').addEventListener('click', () => summaryModal.classList.add('hidden'));

document.getElementById('newGameBtn').addEventListener('click', () => {
  if (!confirm('Start a completely new game? All data will be cleared.')) return;
  resetGame();
});

async function resetGame() {
  summaryModal.classList.add('hidden');
  if (gameRef) await remove(gameRef);   // wipe game from Firebase
  if (unsubGame) { unsubGame(); unsubGame = null; }

  // Reset local state
  players = []; pot = 0; ledger = []; rounds = 0; largestBet = 0; currentBet = null;
  gameCode = null; isHost = false; gameRef = null; myPlayerId = null;
  localStorage.removeItem('ibPlayerId');

  // Back to lobby
  clearBet();
  joinCodeInput.value = '';
  gameCodeDisplay.classList.add('hidden');
  lobbyError.style.display = 'none';
  showScreen('lobbyScreen');
}
