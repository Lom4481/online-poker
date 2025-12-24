// server.js
const path = require("path");
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const NUM_SEATS = 10;
const SMALL_BLIND = 25;
const BIG_BLIND = 50;
const STAGES = ["waiting", "preflop", "flop", "turn", "river", "showdown"];

app.use(express.static(path.join(__dirname, "public")));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

const seatBySocket = new Map();
const joinOrderBySocket = new Map();
let nextJoinOrder = 1;
let hostSocketId = null;
let deck = [];

const tableState = {
  seats: Array(NUM_SEATS).fill(null),
  pot: 0,
  communityCards: [],
  handActive: false,
  stage: "waiting",
  dealerSeat: null,
  smallBlindSeat: null,
  bigBlindSeat: null,
  currentTurn: null,
  currentBet: 0,
  minRaise: BIG_BLIND,
  smallBlindAmount: SMALL_BLIND,
  bigBlindAmount: BIG_BLIND,
  actionLog: [],
  chat: [],
  showAllHands: false,
  lastWinner: null,
  autoRun: false
};

const suits = ["♠", "♥", "♦", "♣"];
const ranks = ["2", "3", "4", "5", "6", "7", "8", "9", "T", "J", "Q", "K", "A"];
const rankValues = {
  "2": 2,
  "3": 3,
  "4": 4,
  "5": 5,
  "6": 6,
  "7": 7,
  "8": 8,
  "9": 9,
  T: 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14
};
const rankNames = {
  2: "Two",
  3: "Three",
  4: "Four",
  5: "Five",
  6: "Six",
  7: "Seven",
  8: "Eight",
  9: "Nine",
  10: "Ten",
  11: "Jack",
  12: "Queen",
  13: "King",
  14: "Ace"
};
const handLabels = [
  "High card",
  "One pair",
  "Two pair",
  "Three of a kind",
  "Straight",
  "Flush",
  "Full house",
  "Four of a kind",
  "Straight flush"
];

function buildDeck() {
  const fresh = [];
  for (const r of ranks) {
    for (const s of suits) {
      fresh.push(`${r}${s}`);
    }
  }
  for (let i = fresh.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [fresh[i], fresh[j]] = [fresh[j], fresh[i]];
  }
  return fresh;
}

function logAction(message) {
  tableState.actionLog.push({ id: Date.now() + Math.random(), message, timestamp: Date.now() });
  if (tableState.actionLog.length > 60) {
    tableState.actionLog.shift();
  }
}

function addChatEntry(entry) {
  tableState.chat.push(entry);
  if (tableState.chat.length > 80) {
    tableState.chat.shift();
  }
}

function getSeatNumberFromSocket(socketId) {
  return seatBySocket.get(socketId) || null;
}

function sanitizeSeats(viewerSocketId) {
  return tableState.seats.map((player) => {
    if (!player) return null;
    const canSeeCards =
      tableState.showAllHands || !tableState.handActive || player.socketId === viewerSocketId;
    return {
      name: player.name,
      chips: player.chips,
      cards: canSeeCards ? [...player.cards] : Array(player.cards.length).fill("🂠"),
      folded: player.folded,
      seat: player.seat,
      betThisRound: player.betThisRound || 0,
      isAllIn: !!player.isAllIn,
      hasCards: player.cards.length > 0
    };
  });
}

function parseCard(cardValue) {
  if (!cardValue || typeof cardValue !== "string") return null;
  const rankSymbol = cardValue[0];
  const suitSymbol = cardValue.slice(-1);
  const rank = rankValues[rankSymbol];
  if (!rank || !suitSymbol) return null;
  return { rank, suit: suitSymbol };
}

function detectStraight(ranksList) {
  if (!ranksList.length) return null;
  const uniqueAsc = [...new Set(ranksList)].sort((a, b) => a - b);
  if (uniqueAsc.includes(14)) {
    uniqueAsc.unshift(1);
  }
  let run = 1;
  let bestHigh = null;
  for (let i = 1; i < uniqueAsc.length; i += 1) {
    if (uniqueAsc[i] === uniqueAsc[i - 1] + 1) {
      run += 1;
      if (run >= 5) {
        bestHigh = uniqueAsc[i];
      }
    } else if (uniqueAsc[i] !== uniqueAsc[i - 1]) {
      run = 1;
    }
  }
  if (bestHigh) {
    return bestHigh === 1 ? 5 : bestHigh;
  }
  return null;
}

function evaluateFiveCards(cards) {
  const ranksInHand = cards.map((card) => card.rank).sort((a, b) => b - a);
  const suitsInHand = cards.map((card) => card.suit);
  const isFlush = suitsInHand.every((suit) => suit === suitsInHand[0]);
  const straightHigh = detectStraight(ranksInHand);

  const counts = {};
  ranksInHand.forEach((rank) => {
    counts[rank] = (counts[rank] || 0) + 1;
  });
  const entries = Object.entries(counts)
    .map(([rank, count]) => ({ rank: Number(rank), count }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return b.rank - a.rank;
    });

  const quads = entries.find((entry) => entry.count === 4)?.rank || null;
  const trips = entries.filter((entry) => entry.count === 3).map((entry) => entry.rank).sort((a, b) => b - a);
  const pairs = entries.filter((entry) => entry.count === 2).map((entry) => entry.rank).sort((a, b) => b - a);

  if (straightHigh && isFlush) {
    return { category: 8, tiebreak: [straightHigh], highCard: straightHigh };
  }
  if (quads) {
    const kicker = ranksInHand.find((value) => value !== quads) || 0;
    return { category: 7, tiebreak: [quads, kicker], primary: quads };
  }
  if (trips.length && (pairs.length || trips.length > 1)) {
    const tripRank = trips[0];
    const pairRank = pairs[0] || trips[1];
    return { category: 6, tiebreak: [tripRank, pairRank], primary: tripRank, secondary: pairRank };
  }
  if (isFlush) {
    return { category: 5, tiebreak: ranksInHand.slice(0, 5), highCard: ranksInHand[0] };
  }
  if (straightHigh) {
    return { category: 4, tiebreak: [straightHigh], highCard: straightHigh };
  }
  if (trips.length) {
    const tripRank = trips[0];
    const kickers = ranksInHand.filter((value) => value !== tripRank).slice(0, 2);
    return { category: 3, tiebreak: [tripRank, ...kickers], primary: tripRank };
  }
  if (pairs.length >= 2) {
    const highPair = pairs[0];
    const lowPair = pairs[1];
    const kicker = ranksInHand.find((value) => value !== highPair && value !== lowPair) || 0;
    return { category: 2, tiebreak: [highPair, lowPair, kicker], primary: highPair, secondary: lowPair };
  }
  if (pairs.length === 1) {
    const pairRank = pairs[0];
    const kickers = ranksInHand.filter((value) => value !== pairRank).slice(0, 3);
    return { category: 1, tiebreak: [pairRank, ...kickers], primary: pairRank };
  }
  return { category: 0, tiebreak: ranksInHand.slice(0, 5), highCard: ranksInHand[0] };
}

function compareScores(a, b) {
  if (a && !b) return 1;
  if (!a && b) return -1;
  if (!a && !b) return 0;
  if (a.category !== b.category) {
    return a.category - b.category;
  }
  const maxLength = Math.max(a.tiebreak.length, b.tiebreak.length);
  for (let i = 0; i < maxLength; i += 1) {
    const diff = (a.tiebreak[i] || 0) - (b.tiebreak[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function describeHand(score) {
  const base = handLabels[score.category] || "Hand";
  const rankLabel = rankNames[score.primary || score.secondary || score.highCard || score.tiebreak?.[0]];
  if (score.category === 0) {
    return `${base} (${rankLabel || "Ace"} high)`;
  }
  if (score.category === 4 || score.category === 8) {
    return `${base} (${rankLabel || "Ace"} high)`;
  }
  if (score.category === 1 || score.category === 3 || score.category === 7) {
    return `${base} of ${rankLabel || "high cards"}`;
  }
  if (score.category === 2) {
    const low = rankNames[score.secondary || score.tiebreak?.[1]];
    return `${base} (${rankLabel || "high cards"} and ${low || "low cards"})`;
  }
  if (score.category === 6) {
    const low = rankNames[score.secondary || score.tiebreak?.[1]];
    return `${base} (${rankLabel || "high cards"} over ${low || "low cards"})`;
  }
  return base;
}

function bestHandFromCards(cardValues) {
  const parsed = cardValues.map(parseCard).filter(Boolean);
  if (parsed.length < 5) return null;
  let best = null;
  const combo = [];
  function choose(startIndex) {
    if (combo.length === 5) {
      const evaluated = evaluateFiveCards(combo);
      if (!best || compareScores(evaluated, best) > 0) {
        best = { ...evaluated };
      }
      return;
    }
    for (let i = startIndex; i <= parsed.length - (5 - combo.length); i += 1) {
      combo.push(parsed[i]);
      choose(i + 1);
      combo.pop();
    }
  }
  choose(0);
  if (best) {
    best.label = describeHand(best);
  }
  return best;
}

function assignNextHost() {
  if (hostSocketId && seatBySocket.has(hostSocketId)) {
    return;
  }
  let candidate = null;
  seatBySocket.forEach((seat, socketId) => {
    const order = joinOrderBySocket.get(socketId) || Infinity;
    if (seat && (!candidate || order < candidate.order)) {
      candidate = { socketId, order };
    }
  });
  hostSocketId = candidate ? candidate.socketId : null;
}

function emitStateTo(socket) {
  const viewerSeat = getSeatNumberFromSocket(socket.id);
  const hostSeat = hostSocketId ? seatBySocket.get(hostSocketId) || null : null;
  socket.emit("tableState", {
    ...tableState,
    seats: sanitizeSeats(socket.id),
    viewerSeat,
    hostSeat
  });
}

function broadcastState() {
  io.sockets.sockets.forEach((socket) => {
    emitStateTo(socket);
  });
}

function iterateSeats(start, predicate) {
  for (let i = 1; i <= NUM_SEATS; i += 1) {
    const seat = ((start + i - 1) % NUM_SEATS) + 1;
    const player = tableState.seats[seat - 1];
    if (player && (!predicate || predicate(player))) {
      return seat;
    }
  }
  return null;
}

function eligiblePlayers() {
  return tableState.seats
    .map((player, idx) => ({ player, seat: idx + 1 }))
    .filter(({ player }) => player && player.chips > 0);
}

function contestingPlayers() {
  return tableState.seats
    .map((player, idx) => ({ player, seat: idx + 1 }))
    .filter(({ player }) => player && !player.folded && player.hasCards !== false && player.cards.length);
}

function resetPlayerForNewHand(player) {
  player.cards = [deck.pop(), deck.pop()];
  player.folded = false;
  player.betThisRound = 0;
  player.isAllIn = false;
}

function resetBettingRound() {
  tableState.currentBet = 0;
  tableState.minRaise = tableState.bigBlindAmount;
  tableState.seats.forEach((player) => {
    if (player) player.betThisRound = 0;
  });
}

function postBlind(seatNumber, amount, label) {
  if (!seatNumber) return;
  const player = tableState.seats[seatNumber - 1];
  if (!player) return;
  const contribution = Math.min(player.chips, amount);
  player.chips -= contribution;
  player.betThisRound = (player.betThisRound || 0) + contribution;
  if (player.chips === 0) player.isAllIn = true;
  tableState.pot += contribution;
  tableState.currentBet = Math.max(tableState.currentBet, player.betThisRound);
  logAction(`${player.name} posts ${label} ${contribution}`);
}

function firstToAct(stage) {
  if (stage === "preflop") {
    if (contestingPlayers().length === 2) {
      return tableState.dealerSeat;
    }
    return iterateSeats(tableState.bigBlindSeat || tableState.dealerSeat || 0, (p) => !p.folded && !p.isAllIn);
  }
  return iterateSeats(tableState.dealerSeat || 0, (p) => !p.folded && !p.isAllIn);
}

function resetHandState() {
  tableState.handActive = false;
  tableState.stage = "waiting";
  tableState.communityCards = [];
  tableState.currentTurn = null;
  tableState.currentBet = 0;
  tableState.minRaise = tableState.bigBlindAmount;
  tableState.smallBlindSeat = null;
  tableState.bigBlindSeat = null;
  tableState.showAllHands = false;
  tableState.seats.forEach((player) => {
    if (player) {
      player.cards = [];
      player.folded = false;
      player.betThisRound = 0;
      player.isAllIn = false;
    }
  });
  deck = [];
}

function awardToSeat(seatNumber, reason = "wins the pot") {
  if (!seatNumber) return;
  const player = tableState.seats[seatNumber - 1];
  if (!player) return;
  player.chips += tableState.pot;
  logAction(`${player.name} ${reason} (${tableState.pot} chips)`);
  tableState.lastWinner = seatNumber;
  tableState.pot = 0;
  const resumeAutoRun = tableState.autoRun;
  resetHandState();
  broadcastState();
  if (resumeAutoRun) {
    tryAutoStartHand();
  }
}

function distributePotToWinners(winners) {
  if (!winners || !winners.length) {
    resetHandState();
    broadcastState();
    return;
  }
  const totalPot = tableState.pot;
  const share = winners.length ? Math.floor(totalPot / winners.length) : 0;
  let remainder = totalPot - share * winners.length;
  winners.forEach((entry) => {
    const player = tableState.seats[entry.seat - 1];
    if (!player) return;
    const payout = share + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder -= 1;
    const splitText = winners.length > 1 ? " (split pot)" : "";
    player.chips += payout;
    logAction(`${player.name} wins ${payout} chips${splitText} with ${entry.best.label}`);
  });
  if (winners[0]) {
    tableState.lastWinner = winners[0].seat;
  }
  tableState.pot = 0;
  const resumeAutoRun = tableState.autoRun;
  resetHandState();
  broadcastState();
  if (resumeAutoRun) {
    tryAutoStartHand();
  }
}

function resolveShowdown() {
  if (!tableState.handActive) return false;
  if ((tableState.communityCards || []).length < 5) return false;
  const contenders = contestingPlayers();
  if (!contenders.length) {
    resetHandState();
    broadcastState();
    return true;
  }
  const evaluations = contenders
    .map(({ player, seat }) => {
      const cards = [...player.cards, ...tableState.communityCards];
      const best = bestHandFromCards(cards);
      return best ? { seat, player, best } : null;
    })
    .filter(Boolean);
  if (!evaluations.length) {
    resetHandState();
    broadcastState();
    return true;
  }
  let winners = [evaluations[0]];
  for (let i = 1; i < evaluations.length; i += 1) {
    const candidate = evaluations[i];
    const cmp = compareScores(candidate.best, winners[0].best);
    if (cmp > 0) {
      winners = [candidate];
    } else if (cmp === 0) {
      winners.push(candidate);
    }
  }
  distributePotToWinners(winners);
  return true;
}

function checkForAutoWinner() {
  const inHand = contestingPlayers();
  if (inHand.length === 1 && tableState.handActive) {
    awardToSeat(inHand[0].seat, "wins uncontested");
    return true;
  }
  return false;
}

function bettingRoundComplete() {
  const contenders = contestingPlayers();
  const active = contenders.filter(({ player }) => !player.isAllIn);
  if (active.length === 0) return true;
  return active.every(({ player }) => (player.betThisRound || 0) === tableState.currentBet);
}

function nextTurnSeat(fromSeat) {
  return iterateSeats(fromSeat || (tableState.dealerSeat || 0), (player) => !player.folded && !player.isAllIn);
}

function dealCommunityCards(count) {
  for (let i = 0; i < count; i += 1) {
    tableState.communityCards.push(deck.pop());
  }
}

function advanceStage() {
  while (tableState.handActive) {
    if (tableState.stage === "preflop") {
      dealCommunityCards(3);
      tableState.stage = "flop";
      resetBettingRound();
      tableState.currentTurn = firstToAct("flop");
      logAction("Flop dealt");
    } else if (tableState.stage === "flop") {
      dealCommunityCards(1);
      tableState.stage = "turn";
      resetBettingRound();
      tableState.currentTurn = firstToAct("turn");
      logAction("Turn dealt");
    } else if (tableState.stage === "turn") {
      dealCommunityCards(1);
      tableState.stage = "river";
      resetBettingRound();
      tableState.currentTurn = firstToAct("river");
      logAction("River dealt");
    } else if (tableState.stage === "river") {
      tableState.stage = "showdown";
      tableState.currentTurn = null;
      tableState.showAllHands = true;
      logAction("Showdown – reveal hands");
      resolveShowdown();
      return;
    } else {
      return;
    }

    if (!tableState.currentTurn) {
      // Nobody left to act (all-in), so immediately move to the next stage.
      continue;
    }
    return;
  }
}

function progressHand(lastActorSeat) {
  if (checkForAutoWinner()) {
    return;
  }

  if (bettingRoundComplete()) {
    advanceStage();
    if (!tableState.handActive) {
      return;
    }
    broadcastState();
    return;
  }

  const next = iterateSeats(lastActorSeat, (player) => !player.folded && !player.isAllIn);
  tableState.currentTurn = next;
  broadcastState();
}

function handlePlayerAction(player, seatNumber, action, requestedAmount) {
  if (action === "fold") {
    player.folded = true;
    logAction(`${player.name} folds`);
    progressHand(seatNumber);
    return;
  }

  if (action === "check") {
    if ((player.betThisRound || 0) !== tableState.currentBet) return;
    logAction(`${player.name} checks`);
    progressHand(seatNumber);
    return;
  }

  if (action === "call") {
    const toCall = tableState.currentBet - (player.betThisRound || 0);
    if (toCall <= 0) return;
    const contribution = Math.min(player.chips, toCall);
    player.chips -= contribution;
    player.betThisRound = (player.betThisRound || 0) + contribution;
    tableState.pot += contribution;
    if (player.chips === 0) player.isAllIn = true;
    logAction(`${player.name} calls ${player.betThisRound}`);
    progressHand(seatNumber);
    return;
  }

  if (action === "bet") {
    const desiredTotal = parseInt(requestedAmount, 10);
    if (!desiredTotal || desiredTotal <= (player.betThisRound || 0)) return;
    const maxTotal = (player.betThisRound || 0) + player.chips;
    if (desiredTotal > maxTotal) return;
    const finalTotal = desiredTotal;
    const priorBet = tableState.currentBet;
    const minRaiseTarget = priorBet === 0 ? tableState.bigBlindAmount : priorBet + tableState.minRaise;
    if (finalTotal < Math.min(maxTotal, minRaiseTarget) && finalTotal !== maxTotal) {
      return;
    }
    const contribution = finalTotal - (player.betThisRound || 0);
    player.chips -= contribution;
    player.betThisRound = finalTotal;
    tableState.pot += contribution;
    tableState.minRaise = finalTotal - priorBet || tableState.bigBlindAmount;
    tableState.currentBet = Math.max(tableState.currentBet, finalTotal);
    if (player.chips === 0) player.isAllIn = true;
    logAction(`${player.name} ${priorBet === 0 ? "bets" : "raises to"} ${finalTotal}`);
    progressHand(seatNumber);
  }
}

function startNewHand() {
  const contenders = eligiblePlayers();
  if (contenders.length < 2) return false;
  tableState.handActive = true;
  tableState.stage = "preflop";
  tableState.communityCards = [];
  tableState.pot = 0;
  tableState.showAllHands = false;
  tableState.currentBet = 0;
  tableState.minRaise = tableState.bigBlindAmount;
  deck = buildDeck();

  tableState.seats.forEach((player) => {
    if (player) resetPlayerForNewHand(player);
  });

  tableState.dealerSeat = iterateSeats(tableState.dealerSeat || 0);
  tableState.smallBlindSeat = iterateSeats(tableState.dealerSeat || 0, Boolean);
  tableState.bigBlindSeat = iterateSeats(tableState.smallBlindSeat || tableState.dealerSeat || 0, Boolean);

  postBlind(tableState.smallBlindSeat, tableState.smallBlindAmount, "small blind");
  postBlind(tableState.bigBlindSeat, tableState.bigBlindAmount, "big blind");

  tableState.currentTurn = firstToAct("preflop");
  logAction("New hand started");
  return true;
}

function tryAutoStartHand() {
  if (!tableState.autoRun || tableState.handActive) return false;
  const started = startNewHand();
  if (started) {
    broadcastState();
  }
  return started;
}

io.on("connection", (socket) => {
  console.log("Client connected", socket.id);
  emitStateTo(socket);

  socket.on("requestState", () => emitStateTo(socket));

  socket.on("joinSeat", ({ name, seat, chips }) => {
    if (!seat || seat < 1 || seat > NUM_SEATS) return;
    const idx = seat - 1;
    const existing = tableState.seats[idx];
    if (existing && existing.socketId && existing.socketId !== socket.id) return;

    const previousSeat = getSeatNumberFromSocket(socket.id);
    if (previousSeat && previousSeat !== seat) {
      tableState.seats[previousSeat - 1] = null;
    }

    if (!joinOrderBySocket.has(socket.id)) {
      joinOrderBySocket.set(socket.id, nextJoinOrder);
      nextJoinOrder += 1;
    }
    seatBySocket.set(socket.id, seat);
    const stack = typeof chips === "number" && chips > 0 ? Math.min(chips, 50000) : 1000;
    tableState.seats[idx] = {
      name: name?.trim() || "Player",
      chips: existing ? existing.chips : stack,
      cards: existing ? existing.cards : [],
      folded: false,
      seat,
      socketId: socket.id,
      betThisRound: 0,
      isAllIn: false
    };

    assignNextHost();
    logAction(`${tableState.seats[idx].name} sits in seat ${seat}`);
    if (!tryAutoStartHand()) {
      broadcastState();
    }
  });

  socket.on("leaveSeat", ({ seat } = {}) => {
    const currentSeat = seat || getSeatNumberFromSocket(socket.id);
    if (!currentSeat) return;
    const idx = currentSeat - 1;
    const player = tableState.seats[idx];
    if (!player || player.socketId !== socket.id) return;

    tableState.seats[idx] = null;
    seatBySocket.delete(socket.id);
    joinOrderBySocket.delete(socket.id);
    if (socket.id === hostSocketId) {
      hostSocketId = null;
      if (tableState.autoRun) {
        tableState.autoRun = false;
        logAction("Auto play paused (host left the table)");
      }
    }
    assignNextHost();
    logAction(`${player.name} leaves seat ${currentSeat}`);
    if (tableState.currentTurn === currentSeat) {
      progressHand(currentSeat);
    } else {
      broadcastState();
    }
  });

  socket.on("setAutoRun", ({ enabled } = {}) => {
    const seatNumber = getSeatNumberFromSocket(socket.id);
    if (!seatNumber) return;
    if (socket.id !== hostSocketId) return;
    const desired = Boolean(enabled);
    if (tableState.autoRun === desired) return;
    tableState.autoRun = desired;
    const player = tableState.seats[seatNumber - 1];
    logAction(`${player?.name || "Host"} ${desired ? "starts" : "pauses"} auto play`);
    if (desired) {
      if (!tryAutoStartHand()) {
        broadcastState();
      }
    } else {
      broadcastState();
    }
  });

  socket.on("playerAction", ({ action, amount }) => {
    if (!action || !tableState.handActive) return;
    const seatNumber = getSeatNumberFromSocket(socket.id);
    if (!seatNumber || tableState.currentTurn !== seatNumber) return;
    const player = tableState.seats[seatNumber - 1];
    if (!player) return;
    handlePlayerAction(player, seatNumber, action, amount);
  });

  socket.on("revealHands", () => {
    if (!tableState.handActive) return;
    tableState.showAllHands = true;
    logAction("Hole cards revealed");
    broadcastState();
  });

  socket.on("awardPot", ({ seat }) => {
    if (!seat || seat < 1 || seat > NUM_SEATS) return;
    if (tableState.pot <= 0) return;
    awardToSeat(seat, "is awarded the pot");
  });

  socket.on("chatMessage", ({ message }) => {
    if (!message) return;
    const seatNumber = getSeatNumberFromSocket(socket.id);
    const player = seatNumber ? tableState.seats[seatNumber - 1] : null;
    const trimmed = String(message).trim().slice(0, 160);
    if (!trimmed) return;
    addChatEntry({
      id: Date.now() + Math.random(),
      seat: seatNumber,
      name: player ? player.name : "Spectator",
      message: trimmed,
      timestamp: Date.now()
    });
    broadcastState();
  });

  socket.on("disconnect", () => {
    const seatNumber = getSeatNumberFromSocket(socket.id);
    if (seatNumber) {
      const idx = seatNumber - 1;
      const player = tableState.seats[idx];
      if (player && player.socketId === socket.id) {
        tableState.seats[idx] = null;
        logAction(`${player.name} disconnected`);
      }
      seatBySocket.delete(socket.id);
      joinOrderBySocket.delete(socket.id);
      if (socket.id === hostSocketId) {
        hostSocketId = null;
        if (tableState.autoRun) {
          tableState.autoRun = false;
          logAction("Auto play paused (host disconnected)");
        }
      }
      assignNextHost();
      if (tableState.currentTurn === seatNumber) {
        progressHand(seatNumber);
      } else {
        broadcastState();
      }
    }
    console.log("Client disconnected", socket.id);
  });
});

server.listen(PORT, () => {
  console.log(`Poker server listening on http://localhost:${PORT}`);
});
