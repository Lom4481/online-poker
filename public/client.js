const socket = io();
const TOTAL_SEATS = 10;

const seatElements = Array.from(document.querySelectorAll(".seat"));
const awardSelect = document.getElementById("award-seat");
const nameInput = document.getElementById("name");
const joinForm = document.getElementById("join-form");
const joinBtn = document.getElementById("join-btn");
const leaveBtn = document.getElementById("leave-btn");

const potTotal = document.getElementById("pot-total");
const statusMessage = document.getElementById("status-message");
const stageLabel = document.getElementById("stage-label");
const playerCountLabel = document.getElementById("player-count");
const lastWinnerLabel = document.getElementById("last-winner");
const communityCardsEl = document.getElementById("community-cards");

const startHandBtn = document.getElementById("start-hand-btn");
const revealBtn = document.getElementById("reveal-btn");
const awardBtn = document.getElementById("award-btn");

const checkBtn = document.getElementById("check-btn");
const callBtn = document.getElementById("call-btn");
const foldBtn = document.getElementById("fold-btn");
const betBtn = document.getElementById("bet-btn");
const betAmountInput = document.getElementById("bet-amount");
const betSlider = document.getElementById("bet-slider");
const allInBtn = document.getElementById("all-in-btn");

const actionLogEl = document.getElementById("action-log");
const chatLogEl = document.getElementById("chat-log");
const chatForm = document.getElementById("chat-form");
const chatInput = document.getElementById("chat-input");

let currentState = null;
let mySeat = null;

function populateAwardSelect() {
  awardSelect.innerHTML = "";
  for (let i = 1; i <= TOTAL_SEATS; i += 1) {
    const opt = document.createElement("option");
    opt.value = i;
    opt.textContent = `Seat ${i}`;
    awardSelect.appendChild(opt);
  }
}

populateAwardSelect();

function promptForChips(defaultValue = 2000) {
  const initial = Math.max(100, Number(defaultValue) || 2000);
  const response = window.prompt("How many chips would you like?", initial);
  if (response === null) return null;
  const chips = Number(response);
  if (!Number.isFinite(chips) || chips <= 0) {
    window.alert("Please enter a positive number of chips.");
    return null;
  }
  return Math.min(Math.floor(chips), 50000);
}

seatElements.forEach((seatEl) => {
  seatEl.addEventListener("click", () => {
    const seatNumber = Number(seatEl.dataset.actualSeat || seatEl.dataset.seat);
    if (!seatNumber) return;
    if (!currentState) return;
    if (currentState.handActive && mySeat && seatNumber !== mySeat) {
      window.alert("Wait for the current hand to finish before changing seats.");
      return;
    }
    const occupant = currentState.seats?.[seatNumber - 1];
    if (occupant && seatNumber !== mySeat) {
      window.alert("That seat is taken.");
      return;
    }
    const name = nameInput.value.trim() || "Player";
    const defaultChips = occupant && seatNumber === mySeat ? occupant.chips : 2000;
    const chips = promptForChips(defaultChips);
    if (chips === null) return;
    socket.emit("joinSeat", { name, seat: seatNumber, chips });
  });
});

function prettyNumber(value) {
  const number = Number(value) || 0;
  return number.toLocaleString();
}

function stageName(stage) {
  const map = {
    waiting: "Waiting",
    preflop: "Pre-flop",
    flop: "Flop",
    turn: "Turn",
    river: "River",
    showdown: "Showdown"
  };
  return map[stage] || stage || "Waiting";
}

function createCard(cardValue) {
  const card = document.createElement("div");
  card.className = "card";
  if (cardValue === "🂠") {
    card.classList.add("back");
    card.textContent = "🂠";
    return card;
  }
  if (cardValue.includes("♥") || cardValue.includes("♦")) {
    card.classList.add("red");
  }
  card.textContent = cardValue;
  return card;
}

function renderCommunityCards(state) {
  communityCardsEl.innerHTML = "";
  (state.communityCards || []).forEach((cardValue) => {
    communityCardsEl.appendChild(createCard(cardValue));
  });
}

function renderSeat(seatEl, seatNumber, displaySeatNumber, player, state) {
  seatEl.className = `seat seat-${displaySeatNumber}`;
  seatEl.dataset.actualSeat = seatNumber;
  seatEl.dataset.seat = seatNumber;
  if (!player) {
    seatEl.classList.add("is-empty");
    seatEl.innerHTML = `
      <div class="seat__name">Seat ${seatNumber}</div>
      <div class="seat__status">Tap to sit</div>
    `;
    return;
  }

  const badges = [];
  if (state.hostSeat === seatNumber) badges.push("Host");
  if (state.dealerSeat === seatNumber) badges.push("D");
  if (state.smallBlindSeat === seatNumber) badges.push("SB");
  if (state.bigBlindSeat === seatNumber) badges.push("BB");
  if (state.currentTurn === seatNumber && state.handActive) {
    seatEl.classList.add("is-turn");
  }
  if (state.viewerSeat === seatNumber) {
    seatEl.classList.add("is-me");
  }

  const lines = [];
  lines.push(`<div class="seat__name">${player.name}</div>`);
  lines.push(`<div class="seat__chips">${prettyNumber(player.chips)} chips</div>`);

  const statusParts = [];
  if (state.viewerSeat === seatNumber) statusParts.push("You");
  if (state.hostSeat === seatNumber) statusParts.push("Host");
  if (player.folded) statusParts.push("Folded");
  if (player.isAllIn) statusParts.push("All-in");
  if (!statusParts.length) statusParts.push("Player");
  lines.push(`<div class="seat__status">${statusParts.join(" • ")}</div>`);

  const cardsRow = document.createElement("div");
  cardsRow.className = "seat__cards";
  (player.cards || []).forEach((cardValue) => {
    cardsRow.appendChild(createCard(cardValue));
  });

  const badgeRow = document.createElement("div");
  badgeRow.className = "seat__badges";
  badges.forEach((label) => {
    const badge = document.createElement("span");
    badge.className = "seat__badge";
    badge.textContent = label;
    badgeRow.appendChild(badge);
  });

  seatEl.innerHTML = lines.join("\n");
  if ((player.cards || []).length) {
    seatEl.appendChild(cardsRow);
  }
  if (badges.length) {
    seatEl.appendChild(badgeRow);
  }
}

function renderSeats(state) {
  const viewerSeat = state.viewerSeat;
  const rotationOffset = viewerSeat ? viewerSeat - 1 : 0;

  seatElements.forEach((seatEl, displayIndex) => {
    const seatNumber = viewerSeat
      ? ((rotationOffset + displayIndex) % TOTAL_SEATS) + 1
      : displayIndex + 1;
    const player = state.seats ? state.seats[seatNumber - 1] : null;
    renderSeat(seatEl, seatNumber, displayIndex + 1, player, state);
  });
}

function renderBadges(state) {
  const seated = (state.seats || []).filter(Boolean).length;
  const hostSeat = state.hostSeat || null;
  playerCountLabel.textContent = `${seated} / ${TOTAL_SEATS}`;
  stageLabel.textContent = stageName(state.stage);
  potTotal.textContent = prettyNumber(state.pot);

  if (state.lastWinner) {
    const winnerSeat = state.lastWinner;
    const winner = state.seats?.[winnerSeat - 1];
    lastWinnerLabel.textContent = winner ? `${winner.name}` : `Seat ${winnerSeat}`;
  } else {
    lastWinnerLabel.textContent = "—";
  }

  const stageText = stageName(state.stage);
  if (!state.handActive) {
    if (seated < 2) {
      statusMessage.textContent = state.autoRun
        ? "Auto-play waiting for players"
        : "Waiting for at least 2 players";
    } else if (state.autoRun) {
      statusMessage.textContent = "Auto-play running";
    } else if (hostSeat && state.viewerSeat === hostSeat) {
      statusMessage.textContent = "Ready – press Start when you're ready";
    } else if (hostSeat) {
      statusMessage.textContent = `Ready – waiting for Seat ${hostSeat}`;
    } else {
      statusMessage.textContent = "Waiting for host";
    }
  } else if (state.stage === "showdown") {
    statusMessage.textContent = "Showdown – award the pot or reveal cards";
  } else if (state.currentTurn) {
    statusMessage.textContent = `${stageText} – Seat ${state.currentTurn} to act`;
  } else {
    statusMessage.textContent = `${stageText} in progress`;
  }
}

function renderActionLog(state) {
  actionLogEl.innerHTML = "";
  (state.actionLog || []).slice(-30).forEach((entry) => {
    const item = document.createElement("li");
    const time = new Date(entry.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    item.innerHTML = `<strong>${time}</strong> – ${entry.message}`;
    actionLogEl.prepend(item);
  });
}

function renderChat(state) {
  chatLogEl.innerHTML = "";
  (state.chat || []).slice(-40).forEach((entry) => {
    const item = document.createElement("li");
    const label = entry.seat ? `Seat ${entry.seat}` : entry.name;
    const time = new Date(entry.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    item.innerHTML = `<strong>${entry.name || label}</strong> <span>• ${time}</span><br/>${entry.message}`;
    chatLogEl.prepend(item);
  });
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function syncSliderToInput() {
  if (!betSlider || betSlider.disabled) return;
  const sliderMin = Number(betSlider.min) || 0;
  const sliderMax = Number(betSlider.max) || sliderMin;
  const amount = Number(betAmountInput.value) || sliderMin;
  betSlider.value = String(clamp(amount, sliderMin, sliderMax));
}

function updateControls(state) {
  const hostSeat = state.hostSeat || null;
  revealBtn.disabled = !state.handActive || state.showAllHands;
  awardBtn.disabled = state.pot <= 0;

  mySeat = state.viewerSeat || null;
  const player = mySeat ? state.seats?.[mySeat - 1] : null;
  const isTurn = state.handActive && state.currentTurn === mySeat && player && !player.folded && !player.isAllIn;
  const toCall = Math.max(0, (state.currentBet || 0) - (player?.betThisRound || 0));

  const isHost = mySeat && hostSeat === mySeat;
  startHandBtn.textContent = state.autoRun ? "Pause game" : "Start game";
  startHandBtn.disabled = !isHost;
  startHandBtn.title = isHost ? "" : "Only the host can start or pause the game";

  callBtn.textContent = toCall > 0 ? `Call ${prettyNumber(toCall)}` : "Call";

  checkBtn.disabled = !(isTurn && toCall === 0);
  callBtn.disabled = !(isTurn && toCall > 0);
  foldBtn.disabled = !isTurn;

  const canBet = isTurn && player && player.chips > 0;
  const maxTotal = player ? (player.betThisRound || 0) + player.chips : 0;
  betBtn.disabled = !canBet;
  betAmountInput.disabled = !canBet;
  betAmountInput.max = canBet && maxTotal ? maxTotal : "";

  const minRaise = state.currentBet === 0 ? state.bigBlindAmount : (state.currentBet || 0) + state.minRaise;
  betAmountInput.min = minRaise || state.bigBlindAmount;
  betAmountInput.placeholder = `≥ ${prettyNumber(betAmountInput.min)}`;
  if (!betAmountInput.value || Number(betAmountInput.value) < betAmountInput.min) {
    betAmountInput.value = betAmountInput.min || "";
  }
  if (betAmountInput.value && maxTotal && Number(betAmountInput.value) > maxTotal) {
    betAmountInput.value = maxTotal;
  }

  if (betSlider) {
    const sliderMin = Math.min(Number(betAmountInput.min) || 0, maxTotal || 0);
    const sliderMax = Math.max(sliderMin || 0, maxTotal || 0);
    betSlider.min = sliderMin || 0;
    betSlider.max = sliderMax || 0;
    betSlider.step = Number(betAmountInput.step) || 50;
    betSlider.disabled = !canBet || !sliderMax;
    if (!betSlider.disabled) {
      syncSliderToInput();
    } else {
      betSlider.value = "0";
    }
  }

  if (allInBtn) {
    allInBtn.disabled = !canBet;
  }

  joinBtn.disabled = !mySeat;
  joinBtn.title = mySeat ? "" : "Sit at a seat to update your name";
  leaveBtn.disabled = !mySeat || (state.handActive && mySeat && state.stage !== "waiting");
}

function render(state) {
  currentState = state;
  renderBadges(state);
  renderCommunityCards(state);
  renderSeats(state);
  renderActionLog(state);
  renderChat(state);
  updateControls(state);
}

socket.on("tableState", render);
socket.emit("requestState");

joinForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!mySeat) {
    window.alert("Click an open seat on the table to sit down first.");
    return;
  }
  const name = nameInput.value.trim() || "Player";
  const chips = currentState?.seats?.[mySeat - 1]?.chips || 2000;
  socket.emit("joinSeat", { name, seat: mySeat, chips });
});

leaveBtn.addEventListener("click", () => {
  if (!mySeat) return;
  socket.emit("leaveSeat", { seat: mySeat });
});

startHandBtn.addEventListener("click", () => {
  if (!currentState || startHandBtn.disabled) return;
  socket.emit("setAutoRun", { enabled: !currentState.autoRun });
});

revealBtn.addEventListener("click", () => {
  socket.emit("revealHands");
});

awardBtn.addEventListener("click", () => {
  const seat = Number(awardSelect.value);
  if (!seat) return;
  socket.emit("awardPot", { seat });
});

checkBtn.addEventListener("click", () => {
  socket.emit("playerAction", { action: "check" });
});

callBtn.addEventListener("click", () => {
  socket.emit("playerAction", { action: "call" });
});

foldBtn.addEventListener("click", () => {
  socket.emit("playerAction", { action: "fold" });
});

betBtn.addEventListener("click", () => {
  let amount = Number(betAmountInput.value);
  if (!amount) return;
  if (currentState && mySeat) {
    const player = currentState.seats?.[mySeat - 1];
    if (player) {
      const maxTotal = (player.betThisRound || 0) + player.chips;
      if (maxTotal && amount > maxTotal) {
        amount = maxTotal;
        betAmountInput.value = maxTotal;
      }
    }
  }
  socket.emit("playerAction", { action: "bet", amount });
});

if (betSlider) {
  betSlider.addEventListener("input", () => {
    if (betSlider.disabled) return;
    const value = Number(betSlider.value);
    if (value) {
      betAmountInput.value = value;
    }
  });
}

betAmountInput.addEventListener("input", () => {
  syncSliderToInput();
});

if (allInBtn) {
  allInBtn.addEventListener("click", () => {
    if (!currentState || !mySeat || allInBtn.disabled) return;
    const player = currentState.seats?.[mySeat - 1];
    if (!player || player.chips <= 0) return;
    const toCall = Math.max(0, (currentState.currentBet || 0) - (player.betThisRound || 0));
    if (player.chips <= toCall) {
      socket.emit("playerAction", { action: "call" });
      return;
    }
    const target = (player.betThisRound || 0) + player.chips;
    betAmountInput.value = target;
    syncSliderToInput();
    socket.emit("playerAction", { action: "bet", amount: target });
  });
}

chatForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const message = chatInput.value.trim();
  if (!message) return;
  socket.emit("chatMessage", { message });
  chatInput.value = "";
});
