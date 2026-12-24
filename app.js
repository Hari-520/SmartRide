const API = "https://smartride-3tv6.onrender.com";
const HISTORY_KEY = "smartride_scan_history";
const MAX_HISTORY = 100;

let currentRole = null;
let currentCoords = { lat: 13.1225, lon: 77.6201 };
let html5QrCode = null;
let isScanning = false;
let lastScannedCode = "";
let lastScanAt = 0;

const FALLBACK_STOPS = [
  "Dwaraka Nagar",
  "Bagalur Cross",
  "Palanahalli Gate",
  "Venkatala",
  "Yelahanka Old Town",
  "Aerodrome (Jakkur)",
  "Byatarayanapura",
  "Esteem Mall",
  "Majestic",
];

function playTone(type) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    if (type === "green") {
      osc.type = "sine";
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      gain.gain.setValueAtTime(0.12, ctx.currentTime);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.16);
    } else {
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(240, ctx.currentTime);
      gain.gain.setValueAtTime(0.15, ctx.currentTime);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.35);
    }
  } catch {
    // Ignore autoplay errors
  }
}

function showView(viewId) {
  ["loginView", "conductorView", "tcView", "resultView"].forEach((id) => {
    document.getElementById(id)?.classList.toggle("hidden", id !== viewId);
  });
}

async function selectRole(role) {
  currentRole = role;
  if (role === "conductor") {
    await stopScanner();
    showView("conductorView");
    loadStops();
  } else if (role === "tc") {
    showView("tcView");
    renderScanHistory();
    startGpsTracking();
  } else {
    currentRole = null;
    await stopScanner();
    showView("loginView");
  }
}

function setConductorAlert(kind, message) {
  const banner = document.getElementById("conductorAlert");
  if (!banner) return;
  banner.className = `alert ${kind} no-print`;
  banner.textContent = message;
}

function loadScanHistory() {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
  } catch {
    return [];
  }
}

function saveScanHistory(items) {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(items.slice(0, MAX_HISTORY)));
}

function addScanHistory(ticketId, status, reason = "", timeStr = "") {
  const items = loadScanHistory();
  items.unshift({
    ticket_id: ticketId,
    status,
    reason,
    time:
      timeStr ||
      new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
  });
  saveScanHistory(items);
  renderScanHistory();
}

function renderScanHistory() {
  const container = document.getElementById("scanHistory");
  if (!container) return;

  const items = loadScanHistory();
  if (!items.length) {
    container.innerHTML = `<div class="history-empty">No scans yet.</div>`;
    return;
  }

  container.innerHTML = items
    .map(
      (item) => `
      <div class="history-grid history-row">
        <span class="status-${item.status.toLowerCase()}">${item.status}</span>
        <span>${item.ticket_id}</span>
        <span>${item.reason || "-"}</span>
        <span>${item.time}</span>
      </div>
    `
    )
    .join("");
}

function updateGpsLabel(suffix = "") {
  const el = document.getElementById("gpsStatus");
  if (!el) return;
  const coords = `${currentCoords.lat.toFixed(4)}, ${currentCoords.lon.toFixed(4)}`;
  el.textContent = suffix ? `GPS: ${coords} (${suffix})` : `GPS: ${coords}`;
}

function startGpsTracking() {
  updateGpsLabel("default");
  if (!navigator.geolocation) return;

  navigator.geolocation.watchPosition(
    (pos) => {
      currentCoords = {
        lat: pos.coords.latitude,
        lon: pos.coords.longitude,
      };
      updateGpsLabel("live");
    },
    () => updateGpsLabel("fallback"),
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
  );
}

function fillStopSelects(stops) {
  const sourceSelect = document.getElementById("sourceStop");
  const destSelect = document.getElementById("destStop");

  [
    [sourceSelect, 0],
    [destSelect, Math.min(stops.length - 1, 4)],
  ].forEach(([select, defaultIdx]) => {
    if (!select) return;
    select.innerHTML = "";
    stops.forEach((stop, idx) => {
      const opt = document.createElement("option");
      opt.value = stop;
      opt.textContent = stop;
      if (idx === defaultIdx) opt.selected = true;
      select.appendChild(opt);
    });
  });
}

async function loadStops() {
  try {
    const res = await fetch(`${API}/stops`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const stops =
      Array.isArray(data.order) && data.order.length
        ? data.order
        : Object.keys(data.stops || {});
    fillStopSelects(stops.length ? stops : FALLBACK_STOPS);
  } catch {
    fillStopSelects(FALLBACK_STOPS);
  }
}

function renderIssuedTicket(ticketId, source, destination) {
  const box = document.getElementById("issuedBox");
  const idEl = document.getElementById("issuedId");
  const routeEl = document.getElementById("issuedRoute");
  const metaEl = document.getElementById("issuedMeta");
  const qrContainer = document.getElementById("qrCanvas");

  if (!box || !qrContainer) return;

  box.classList.remove("hidden");
  if (idEl) idEl.textContent = ticketId;
  if (routeEl) routeEl.textContent = `${source}  ->  ${destination}`;
  if (metaEl) metaEl.textContent = `Issued: ${new Date().toLocaleString()}`;

  qrContainer.innerHTML = "";
  if (typeof QRCode !== "undefined") {
    new QRCode(qrContainer, {
      text: ticketId,
      width: 164,
      height: 164,
    });
  }
}

async function issueTicket() {
  const source = document.getElementById("sourceStop")?.value.trim() || "";
  const destination = document.getElementById("destStop")?.value.trim() || "";

  if (!source || !destination) {
    setConductorAlert("red", "ERROR: Select both source and destination stops.");
    return;
  }

  try {
    const res = await fetch(`${API}/tickets/issue`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source, destination }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const data = await res.json();
    if (data.status === "RED") {
      setConductorAlert("red", `ERROR: ${data.reason || "Could not issue ticket."}`);
      return;
    }

    const ticketId = data.ticket_id || data.id || "";
    const input = document.getElementById("ticketInput");
    if (input && ticketId) input.value = ticketId;

    renderIssuedTicket(ticketId, source, destination);
    setConductorAlert("green", `ISSUED: ${ticketId} — Ready to print.`);
  } catch {
    setConductorAlert("red", "ERROR: Could not reach backend to issue ticket.");
  }
}

function openResultPage({ status, ticketId, reason, message, time }) {
  const isGreen = status === "GREEN";
  const card = document.getElementById("resultCard");
  const sign = document.getElementById("resultSign");
  const details = document.getElementById("resultDetails");
  const toggleBtn = document.getElementById("toggleDetailsBtn");

  if (card) {
    card.className = `result-card ${isGreen ? "green" : "red"}`;
  }
  if (sign) {
    sign.innerHTML = isGreen ? "&#10003;" : "&#10005;";
    sign.setAttribute("aria-label", isGreen ? "Valid ticket" : "Invalid ticket");
  }

  const ticketEl = document.getElementById("resultTicketId");
  const reasonEl = document.getElementById("resultReason");
  const gpsEl = document.getElementById("resultGps");
  const timeEl = document.getElementById("resultTime");
  const msgEl = document.getElementById("resultMessage");

  if (ticketEl) ticketEl.textContent = ticketId || "-";
  if (reasonEl) reasonEl.textContent = reason || "-";
  if (gpsEl) {
    gpsEl.textContent = `${currentCoords.lat.toFixed(4)}, ${currentCoords.lon.toFixed(4)}`;
  }
  if (timeEl) timeEl.textContent = time || "-";
  if (msgEl) msgEl.textContent = message || "";

  if (details) details.classList.add("hidden");
  if (toggleBtn) {
    toggleBtn.textContent = "Show Details";
    toggleBtn.setAttribute("aria-expanded", "false");
  }

  playTone(isGreen ? "green" : "red");
  showView("resultView");
}

async function verifyTicket(id) {
  const cleanId = id.trim().toUpperCase();
  if (!cleanId) return;

  const timeStr = new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  try {
    const res = await fetch(`${API}/tickets/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ticket_id: cleanId,
        lat: currentCoords.lat,
        lon: currentCoords.lon,
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const result = await res.json();
    const status = result.status === "GREEN" ? "GREEN" : "RED";
    const reason = result.reason || "";
    const message = result.message || status;

    addScanHistory(cleanId, status, reason, timeStr);
    await stopScanner();
    openResultPage({ status, ticketId: cleanId, reason, message, time: timeStr });
  } catch {
    addScanHistory(cleanId, "RED", "NETWORK_ERROR", timeStr);
    await stopScanner();
    openResultPage({
      status: "RED",
      ticketId: cleanId,
      reason: "NETWORK_ERROR",
      message: "Could not reach backend.",
      time: timeStr,
    });
  }
}

async function startScanner() {
  if (isScanning || typeof Html5Qrcode === "undefined") return;
  const readerEl = document.getElementById("reader");
  if (!readerEl) return;

  html5QrCode = new Html5Qrcode("reader");
  try {
    const cameras = await Html5Qrcode.getCameras();
    const chosen =
      cameras.find((c) => /back|rear|environment/i.test(c.label)) || cameras[0];
    const source = chosen ? chosen.id : { facingMode: "environment" };

    await html5QrCode.start(
      source,
      { fps: 12, qrbox: { width: 220, height: 220 } },
      async (decodedText) => {
        const clean = decodedText.trim().toUpperCase();
        const now = Date.now();
        if (clean === lastScannedCode && now - lastScanAt < 2500) return;
        lastScannedCode = clean;
        lastScanAt = now;

        const input = document.getElementById("ticketInput");
        if (input) input.value = clean;
        await verifyTicket(clean);
      },
      () => {}
    );
    isScanning = true;
  } catch {
    openResultPage({
      status: "RED",
      ticketId: "CAMERA",
      reason: "CAMERA_DENIED",
      message: "Camera unavailable or permission denied.",
      time: new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
    });
  }
}

async function stopScanner() {
  if (!html5QrCode || !isScanning) return;
  try {
    await html5QrCode.stop();
    await html5QrCode.clear();
  } catch {
    // Ignore stop errors
  } finally {
    isScanning = false;
  }
}

async function resetDemoDb() {
  try {
    const res = await fetch(`${API}/tickets/reset`, { method: "POST" });
    if (!res.ok) {
      await fetch(`${API}/demo/reset`, { method: "POST" });
    }
  } catch {
    // Ignore if backend is offline
  }
  localStorage.removeItem(HISTORY_KEY);
  localStorage.removeItem("smartride_offline_scans");
  renderScanHistory();
}

function bindEvents() {
  document.getElementById("chooseConductorBtn")?.addEventListener("click", () => selectRole("conductor"));
  document.getElementById("chooseTcBtn")?.addEventListener("click", () => selectRole("tc"));

  document.querySelectorAll(".switch-role-btn").forEach((btn) => {
    btn.addEventListener("click", () => selectRole(null));
  });

  document.getElementById("issueBtn")?.addEventListener("click", issueTicket);
  document.getElementById("printBtn")?.addEventListener("click", () => window.print());

  document.getElementById("startScanBtn")?.addEventListener("click", startScanner);
  document.getElementById("stopScanBtn")?.addEventListener("click", stopScanner);

  document.getElementById("verifyBtn")?.addEventListener("click", () => {
    verifyTicket(document.getElementById("ticketInput")?.value || "");
  });

  document.getElementById("ticketInput")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      verifyTicket(e.target.value);
    }
  });

  document.getElementById("toggleDetailsBtn")?.addEventListener("click", () => {
    const details = document.getElementById("resultDetails");
    const btn = document.getElementById("toggleDetailsBtn");
    if (!details || !btn) return;
    const willShow = details.classList.contains("hidden");
    details.classList.toggle("hidden", !willShow);
    btn.textContent = willShow ? "Hide Details" : "Show Details";
    btn.setAttribute("aria-expanded", String(willShow));
  });

  document.getElementById("scanNextBtn")?.addEventListener("click", async () => {
    const input = document.getElementById("ticketInput");
    if (input) input.value = "";
    showView("tcView");
    renderScanHistory();
    await startScanner();
  });

  document.getElementById("clearDbBtn")?.addEventListener("click", resetDemoDb);
}

bindEvents();
showView("loginView");
renderScanHistory();
