const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const envPath = path.join(__dirname, ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*)?\s*$/);
    if (!match) continue;
    const key = match[1];
    let value = (match[2] || "").trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

const app = express();
app.use(express.json({ limit: "1mb" }));

const DATA_DIR = path.join(__dirname, "data", "vendors");
fs.mkdirSync(DATA_DIR, { recursive: true });
const publicDir = path.join(__dirname, "public");

const WA_SESSIONS_DIR = path.join(__dirname, "data", "whatsapp-sessions");
fs.mkdirSync(WA_SESSIONS_DIR, { recursive: true });
const whatsappSockets = new Map();
const whatsappConnectionState = new Map();
let baileysModule = null;

async function getBaileys() {
  if (!baileysModule) baileysModule = await import("@whiskeysockets/baileys");
  return baileysModule;
}

function waJid(number) {
  const digits = String(number || "").replace(/\D/g, "");
  return `${digits}@s.whatsapp.net`;
}

async function sendViaBaileys(vendor, to, text) {
  const socket = whatsappSockets.get(vendor.id);
  if (!socket || whatsappConnectionState.get(vendor.id) !== "open") {
    throw new Error("This vendor's WhatsApp is not connected.");
  }
  await socket.sendMessage(String(to).includes("@") ? to : waJid(to), { text });
}

const slugify = (value) => String(value || "shop")
  .toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "shop";
const vendorPath = (id) => path.join(DATA_DIR, `${id}.json`);

function readVendor(id) {
  const file = vendorPath(id);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function writeVendor(vendor) {
  fs.writeFileSync(vendorPath(vendor.id), JSON.stringify(vendor, null, 2));
}

function publicVendor(vendor) {
  const { connectPassword, passwordHash, passwordExpiresAt, ...safe } = vendor;
  delete safe.authPasswordHash;
  delete safe.authToken;
  delete safe.resetCodeHash;
  return safe;
}

const OWNER_NUMBERS = new Set(["08081840722", "2348081840722", "+2348081840722"]);
function normalizePhone(value) {
  let digits = String(value || "").replace(/\D/g, "");
  if (digits.startsWith("2340") && digits.length > 13) digits = `234${digits.slice(4)}`;
  if (digits.startsWith("0") && digits.length >= 11) digits = `234${digits.slice(1)}`;
  if (digits.length === 10 && /^[789]/.test(digits)) digits = `234${digits}`;
  return digits;
}
function isOwnerPhone(value) {
  const digits = normalizePhone(value);
  return digits === "2348081840722" || digits === "08081840722";
}
function hash(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

const authToken = () => crypto.randomBytes(24).toString("hex");

app.post("/api/auth/signup", (req, res) => {
  const whatsappNumber = normalizePhone(req.body.whatsappNumber || `${req.body.countryCode || ""}${req.body.localNumber || ""}`);
  const password = String(req.body.password || "");
  if (!whatsappNumber || password.length < 6) return res.status(400).json({ error: "Enter a valid WhatsApp number and a password of at least 6 characters." });
  if (isOwnerPhone(whatsappNumber)) {
    const ownerFile = path.join(__dirname, "data", "owner.json");
    if (fs.existsSync(ownerFile)) return res.status(409).json({ error: "The owner account is already registered." });
    const owner = { whatsappNumber, authPasswordHash: hash(password), authToken: authToken() };
    fs.writeFileSync(ownerFile, JSON.stringify(owner, null, 2));
    return res.status(201).json({ role: "owner", whatsappNumber, token: owner.authToken });
  }
  const existing = fs.readdirSync(DATA_DIR).filter(f => f.endsWith(".json")).map(f => readVendor(path.basename(f, ".json"))).find(v => normalizePhone(v.whatsappNumber) === whatsappNumber);
  if (existing) return res.status(409).json({ error: "This WhatsApp number is already registered." });
  const base = slugify(req.body.shopName || `vendor-${whatsappNumber.slice(-6)}`);
  let id = base;
  let suffix = 2;
  while (readVendor(id)) id = `${base}-${suffix++}`;
  const vendor = {
    id, shopName: "", whatsappNumber, countryCode: req.body.countryCode || "+234", localNumber: req.body.localNumber || "",
    deliveryChoice: "Both Delivery and Pickup", deliveryAreas: [], pickupAddress: "", openingHours: "",
    welcomeMessage: "", location: "", menu: [], bankName: "", accountNumber: "", accountName: "",
    bankSkipped: false, botEnabled: true, connected: false, pairingCode: "", pairingCreatedAt: null,
    authPasswordHash: hash(password), authToken: authToken(), resetCodeHash: null, resetExpiresAt: null,
    blocked: false, sessions: {}, orders: []
  };
  writeVendor(vendor);
  res.status(201).json({ role: "vendor", id, whatsappNumber, token: vendor.authToken });
});

function handleLogin(req, res) {
  const whatsappNumber = normalizePhone(req.body.whatsappNumber || "");
  const password = String(req.body.password || "");
  if (isOwnerPhone(whatsappNumber)) {
    const ownerFile = path.join(__dirname, "data", "owner.json");
    if (!fs.existsSync(ownerFile)) return res.status(401).json({ error: "Account not found.", code: "ACCOUNT_NOT_FOUND" });
    const owner = JSON.parse(fs.readFileSync(ownerFile, "utf8"));
    if (normalizePhone(owner.whatsappNumber) !== whatsappNumber) return res.status(401).json({ error: "Account not found.", code: "ACCOUNT_NOT_FOUND" });
    if (owner.authPasswordHash !== hash(password)) return res.status(401).json({ error: "Wrong password.", code: "WRONG_PASSWORD" });
    owner.authToken = authToken();
    fs.writeFileSync(ownerFile, JSON.stringify(owner, null, 2));
    return res.json({ role: "owner", whatsappNumber: normalizePhone(owner.whatsappNumber), token: owner.authToken });
  }
  const vendor = fs.readdirSync(DATA_DIR).filter(f => f.endsWith(".json")).map(f => readVendor(path.basename(f, ".json"))).find(v => normalizePhone(v.whatsappNumber) === whatsappNumber);
  if (!vendor) return res.status(401).json({ error: "Account not found.", code: "ACCOUNT_NOT_FOUND" });
  if (vendor.authPasswordHash !== hash(password)) return res.status(401).json({ error: "Wrong password.", code: "WRONG_PASSWORD" });
  vendor.authToken = authToken();
  writeVendor(vendor);
  res.json({ role: "vendor", id: vendor.id, whatsappNumber: normalizePhone(vendor.whatsappNumber), token: vendor.authToken });
}

app.post("/api/auth/login", handleLogin);
app.post("/api/login", handleLogin);

app.post("/api/auth/session", (req, res) => {
  const token = String(req.body.token || "");
  if (!token) return res.status(401).json({ error: "Not logged in." });
  const ownerFile = path.join(__dirname, "data", "owner.json");
  if (fs.existsSync(ownerFile)) {
    const owner = JSON.parse(fs.readFileSync(ownerFile, "utf8"));
    if (owner.authToken === token) return res.json({ role: "owner", whatsappNumber: normalizePhone(owner.whatsappNumber), token });
  }
  const vendor = fs.readdirSync(DATA_DIR).filter(f => f.endsWith(".json")).map(f => readVendor(path.basename(f, ".json"))).find(v => v.authToken === token);
  if (!vendor) return res.status(401).json({ error: "Session expired." });
  res.json({ role: "vendor", id: vendor.id, whatsappNumber: normalizePhone(vendor.whatsappNumber), token });
});

app.post("/api/auth/logout", (req, res) => {
  const token = String(req.body.token || "");
  const ownerFile = path.join(__dirname, "data", "owner.json");
  if (fs.existsSync(ownerFile)) {
    const owner = JSON.parse(fs.readFileSync(ownerFile, "utf8"));
    if (owner.authToken === token) { owner.authToken = ""; fs.writeFileSync(ownerFile, JSON.stringify(owner, null, 2)); }
  }
  const vendor = fs.readdirSync(DATA_DIR).filter(f => f.endsWith(".json")).map(f => readVendor(path.basename(f, ".json"))).find(v => v.authToken === token);
  if (vendor) { vendor.authToken = ""; writeVendor(vendor); }
  res.json({ loggedOut: true });
});

app.post("/api/auth/forgot/send", async (req, res) => {
  const whatsappNumber = normalizePhone(req.body.whatsappNumber || "");
  if (isOwnerPhone(whatsappNumber)) {
    const ownerFile = path.join(__dirname, "data", "owner.json");
    if (!fs.existsSync(ownerFile)) return res.status(404).json({ error: "No account uses that WhatsApp number." });
    const owner = JSON.parse(fs.readFileSync(ownerFile, "utf8"));
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
    owner.resetCodeHash = hash(code);
    owner.resetExpiresAt = Date.now() + 10 * 60 * 1000;
    fs.writeFileSync(ownerFile, JSON.stringify(owner, null, 2));
    if (process.env.META_WHATSAPP_TOKEN && process.env.META_PHONE_NUMBER_ID) {
      try { await sendMetaWhatsApp(owner.whatsappNumber, `Your AUTO RA password reset code is ${code}. It expires in 10 minutes.`); }
      catch (error) { console.error(error); return res.status(502).json({ error: "The reset code could not be sent to WhatsApp." }); }
    }
    return res.json({ sent: true, ...(process.env.META_WHATSAPP_TOKEN ? {} : { developmentCode: code }) });
  }
  const vendor = fs.readdirSync(DATA_DIR).filter(f => f.endsWith(".json")).map(f => readVendor(path.basename(f, ".json"))).find(v => normalizePhone(v.whatsappNumber) === whatsappNumber);
  if (!vendor) return res.status(404).json({ error: "No account uses that WhatsApp number." });
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
  vendor.resetCodeHash = hash(code);
  vendor.resetExpiresAt = Date.now() + 10 * 60 * 1000;
  writeVendor(vendor);
  if (process.env.META_WHATSAPP_TOKEN && process.env.META_PHONE_NUMBER_ID) {
    try { await sendMetaWhatsApp(vendor.whatsappNumber, `Your AUTO RA password reset code is ${code}. It expires in 10 minutes.`); }
    catch (error) { console.error(error); return res.status(502).json({ error: "The reset code could not be sent to WhatsApp." }); }
  }
  res.json({ sent: true, ...(process.env.META_WHATSAPP_TOKEN ? {} : { developmentCode: code }) });
});

app.post("/api/auth/forgot/reset", (req, res) => {
  const whatsappNumber = normalizePhone(req.body.whatsappNumber || "");
  const code = String(req.body.code || "");
  const password = String(req.body.password || "");
  if (password.length < 6) return res.status(400).json({ error: "Password must be at least 6 characters." });
  if (isOwnerPhone(whatsappNumber)) {
    const ownerFile = path.join(__dirname, "data", "owner.json");
    if (!fs.existsSync(ownerFile)) return res.status(400).json({ error: "Reset code expired or account not found." });
    const owner = JSON.parse(fs.readFileSync(ownerFile, "utf8"));
    if (!owner.resetCodeHash || !owner.resetExpiresAt || Date.now() > owner.resetExpiresAt) return res.status(400).json({ error: "Reset code expired or account not found." });
    if (owner.resetCodeHash !== hash(code)) return res.status(400).json({ error: "Incorrect reset code." });
    owner.authPasswordHash = hash(password);
    owner.resetCodeHash = null;
    owner.resetExpiresAt = null;
    fs.writeFileSync(ownerFile, JSON.stringify(owner, null, 2));
    return res.json({ reset: true });
  }
  const vendor = fs.readdirSync(DATA_DIR).filter(f => f.endsWith(".json")).map(f => readVendor(path.basename(f, ".json"))).find(v => normalizePhone(v.whatsappNumber) === whatsappNumber);
  if (!vendor || !vendor.resetCodeHash || !vendor.resetExpiresAt || Date.now() > vendor.resetExpiresAt) return res.status(400).json({ error: "Reset code expired or account not found." });
  if (vendor.resetCodeHash !== hash(code)) return res.status(400).json({ error: "Incorrect reset code." });
  vendor.authPasswordHash = hash(password);
  vendor.resetCodeHash = null;
  vendor.resetExpiresAt = null;
  writeVendor(vendor);
  res.json({ reset: true });
});

function sendMetaWhatsApp(to, text) {
  if (!process.env.META_WHATSAPP_TOKEN || !process.env.META_PHONE_NUMBER_ID) {
    return Promise.reject(new Error("Meta WhatsApp credentials are not configured."));
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  return fetch(`https://graph.facebook.com/v21.0/${process.env.META_PHONE_NUMBER_ID}/messages`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env.META_WHATSAPP_TOKEN}`,
      "content-type": "application/json"
    },
    signal: controller.signal,
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to,
      type: "text",
      text: { body: text }
    })
  }).finally(() => clearTimeout(timeout)).then(async (response) => {
    const body = await response.text();
    if (!response.ok) throw new Error(`Meta WhatsApp send failed (${response.status}): ${body}`);
    return JSON.parse(body);
  });
}

app.post("/api/vendors", (req, res) => {
  const base = slugify(req.body.shopName);
  let id = base;
  let suffix = 2;
  while (readVendor(id)) id = `${base}-${suffix++}`;
  const vendor = {
    id,
    shopName: req.body.shopName || "",
    whatsappNumber: String(req.body.whatsappNumber || "").replace(/\D/g, ""),
    deliveryChoice: req.body.deliveryChoice || "Both Delivery and Pickup",
    deliveryAreas: req.body.deliveryAreas || [],
    pickupAddress: req.body.pickupAddress || "",
    openingHours: req.body.openingHours || "",
    menu: req.body.menu || [],
    accountNumber: req.body.accountNumber || "",
    botEnabled: true,
    connected: false,
    passwordHash: null,
    passwordExpiresAt: null,
    passwordSentAt: null,
    sessions: {},
    orders: []
  };
  writeVendor(vendor);
  res.status(201).json(publicVendor(vendor));
});

app.get("/api/vendors/:id", (req, res) => {
  const vendor = readVendor(req.params.id);
  if (!vendor) return res.status(404).json({ error: "Vendor not found" });
  res.json(publicVendor(vendor));
});

app.put("/api/vendors/:id", (req, res) => {
  const vendor = readVendor(req.params.id);
  if (!vendor) return res.status(404).json({ error: "Vendor not found" });
  const allowed = [
    "shopName", "whatsappNumber", "deliveryChoice", "deliveryAreas", "pickupAddress",
    "openingHours", "welcomeMessage", "location", "menu", "accountNumber", "bankName",
    "accountName", "bankSkipped", "botEnabled"
  ];
  for (const key of allowed) if (Object.prototype.hasOwnProperty.call(req.body, key)) vendor[key] = req.body[key];
  writeVendor(vendor);
  res.json(publicVendor(vendor));
});

app.post("/api/vendors/:id/password/send", async (req, res) => {
  const vendor = readVendor(req.params.id);
  if (!vendor) return res.status(404).json({ error: "Vendor not found" });
  if (vendor.passwordSentAt && Date.now() - vendor.passwordSentAt < 30000) {
    return res.status(429).json({ error: "Please wait 30 seconds before resending." });
  }
  const password = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
  vendor.passwordHash = crypto.createHash("sha256").update(password).digest("hex");
  vendor.passwordExpiresAt = Date.now() + 10 * 60 * 1000;
  vendor.passwordSentAt = Date.now();
  writeVendor(vendor);
  try {
    await sendMetaWhatsApp(
      vendor.whatsappNumber,
      `Your AUTO RA password is ${password}. Enter it to connect your bot. It expires in 10 minutes.`
    );
  } catch (error) {
    console.error(error);
    return res.status(502).json({ error: "WhatsApp could not send the password. Check Meta configuration." });
  }
  res.json({ sent: true });
});

app.post("/api/vendors/:id/password/verify", (req, res) => {
  const vendor = readVendor(req.params.id);
  if (!vendor) return res.status(404).json({ error: "Vendor not found" });
  if (!vendor.passwordExpiresAt || Date.now() > vendor.passwordExpiresAt) {
    return res.status(400).json({ error: "Password expired. Resend it." });
  }
  const hash = crypto.createHash("sha256").update(String(req.body.password || "")).digest("hex");
  if (!vendor.passwordHash || hash !== vendor.passwordHash) {
    return res.status(400).json({ error: "Wrong password, try again" });
  }
  vendor.passwordVerified = true;
  writeVendor(vendor);
  res.json({ verified: true });
});

app.post("/api/vendors/:id/connect", (req, res) => {
  const vendor = readVendor(req.params.id);
  if (!vendor) return res.status(404).json({ error: "Vendor not found" });
  if (!vendor.passwordVerified) return res.status(400).json({ error: "Verify the WhatsApp password first." });
  vendor.connected = true;
  writeVendor(vendor);
  res.json({ connected: true });
});

async function handleBaileysMessage(vendor, message) {
  if (message.key?.fromMe) return;
  const from = message.key.remoteJid;
  if (!from || from.endsWith("@g.us")) return;
  const customer = from.replace(/@s\.whatsapp\.net$/, "");
  const text = message.message?.conversation ||
    message.message?.extendedTextMessage?.text ||
    message.message?.imageMessage?.caption || "";
  const trimmed = String(text).trim();
  if (!trimmed) return;
  const lower = trimmed.toLowerCase();
  if (/i have paid|i sent money|payment done|paid/.test(lower)) {
    const claims = vendor.paymentClaims || [];
    claims.unshift({
      customer,
      phone: customer,
      text: trimmed,
      status: "Awaiting Confirmation",
      createdAt: new Date().toISOString()
    });
    vendor.paymentClaims = claims;
    writeVendor(vendor);
    await sendViaBaileys(vendor, customer, "Thanks! I have sent your payment claim to the vendor to confirm. Please wait for confirmation.");
    await sendViaBaileys(vendor, vendor.whatsappNumber, `Customer ${customer} claims they have paid. Please confirm in your AUTO RA dashboard - Paid Confirmed or Not Paid.`);
    return;
  }

  let reply = null;
  if (/menu|what.*sell|available/.test(lower)) {
    reply = menuText(vendor);
  } else if (/opening|open|closing|hours/.test(lower)) {
    reply = vendor.openingHours ? `Opening hours: ${vendor.openingHours}` : "I don't have that info, let me ask the vendor for you.";
  } else if (/location|address|where.*shop/.test(lower)) {
    reply = vendor.location || "I don't have that info, let me ask the vendor for you.";
  } else if (/payment|account|bank|pay/.test(lower)) {
    reply = vendor.bankName ? `Bank: ${vendor.bankName}, Account Number: ${vendor.accountNumber}, Account Name: ${vendor.accountName}` : "I don't have that info, let me ask the vendor for you.";
  } else if (/price/.test(lower)) {
    reply = menuText(vendor);
  } else if (/^(hi|hello|hey)$/.test(lower)) {
    reply = vendor.welcomeMessage || `Welcome to ${vendor.shopName || "our shop"}.`;
  }
  if (!reply) reply = "I don't have that info, let me ask the vendor for you.";
  await sendViaBaileys(vendor, customer, reply);
}

async function startWhatsAppSession(vendor) {
  if (whatsappSockets.has(vendor.id)) return whatsappSockets.get(vendor.id);
  const baileys = await getBaileys();
  const pino = (await import("pino")).default;
  const { state, saveCreds } = await baileys.useMultiFileAuthState(path.join(WA_SESSIONS_DIR, vendor.id));
  const socket = baileys.makeWASocket({
    auth: state,
    logger: pino({ level: "silent" }),
    browser: ["AUTO RA", "Chrome", "1.0"],
    printQRInTerminal: false
  });
  whatsappSockets.set(vendor.id, socket);
  socket.ev.on("creds.update", saveCreds);
  socket.ev.on("connection.update", async update => {
    if (whatsappSockets.get(vendor.id) !== socket) return;
    if (update.connection === "open") {
      whatsappConnectionState.set(vendor.id, "open");
      const current = readVendor(vendor.id);
      if (current) { current.connected = true; writeVendor(current); }
    } else if (update.connection === "close") {
      whatsappConnectionState.set(vendor.id, "close");
      console.log(`WhatsApp session ${vendor.id} closed:`, update.lastDisconnect?.error?.message || "unknown reason");
      const current = readVendor(vendor.id);
      if (current) { current.connected = false; writeVendor(current); }
      whatsappSockets.delete(vendor.id);
    } else if (update.connection === "connecting") {
      whatsappConnectionState.set(vendor.id, "connecting");
    }
  });
  socket.ev.on("messages.upsert", async event => {
    for (const message of event.messages || []) {
      try {
        const current = readVendor(vendor.id);
        if (current && current.botEnabled && !current.blocked) await handleBaileysMessage(current, message);
      } catch (error) {
        console.error(`Baileys message handling failed for ${vendor.id}:`, error);
      }
    }
  });
  return socket;
}

function waitForWhatsAppSocket(socket, timeoutMs = 15000) {
  return Promise.race([
    socket.waitForSocketOpen(),
    new Promise((_, reject) => setTimeout(() => reject(new Error("WhatsApp connection timed out.")), timeoutMs))
  ]);
}

async function resetWhatsAppSession(vendorId) {
  const socket = whatsappSockets.get(vendorId);
  if (socket) {
    whatsappSockets.delete(vendorId);
    whatsappConnectionState.delete(vendorId);
    try { socket.end?.(new Error("Fresh pairing requested")); } catch (_) {}
  }
  const sessionDir = path.join(WA_SESSIONS_DIR, vendorId);
  if (fs.existsSync(sessionDir)) fs.rmSync(sessionDir, { recursive: true, force: true });
  fs.mkdirSync(sessionDir, { recursive: true });
}

app.post("/api/vendors/:id/pairing", async (req, res) => {
  const vendor = readVendor(req.params.id);
  if (!vendor) return res.status(404).json({ error: "Vendor not found" });
  if (!vendor.bankSkipped && (!vendor.bankName || !vendor.accountNumber || !vendor.accountName)) {
    return res.status(400).json({ error: "Bank details are compulsory before connecting WhatsApp." });
  }
  await resetWhatsAppSession(vendor.id);
  try {
    let phone = normalizePhone(vendor.whatsappNumber);
    if (!phone) return res.status(400).json({ error: "Vendor WhatsApp number is missing." });
    if (phone.startsWith("234")) phone = phone;
    else if (phone.startsWith("0") && phone.length >= 11) phone = `234${phone.slice(1)}`;
    phone = phone.replace(/\D/g, "");
    if (!/^\d{8,15}$/.test(phone)) {
      return res.status(400).json({ error: `Invalid vendor WhatsApp number: ${phone || "(empty)"}.` });
    }
    const socket = await startWhatsAppSession(vendor);
    await waitForWhatsAppSocket(socket);
    const pairingCodeRaw = await socket.requestPairingCode(phone);
    const pairingCode = String(pairingCodeRaw || "").replace(/[^A-Z0-9]/gi, "").toUpperCase();
    if (!/^[A-Z0-9]{8}$/.test(pairingCode)) {
      return res.status(502).json({ error: `Baileys returned an invalid pairing code: ${pairingCodeRaw || "(empty)"}.` });
    }
    vendor.pairingCode = pairingCode;
    vendor.pairingCreatedAt = Date.now();
    writeVendor(vendor);
    res.json({ pairingCode });
  } catch (error) {
    const detail = error?.message || error?.toString?.() || "Unknown Baileys pairing error";
    console.error("WhatsApp pairing failed:", detail, error);
    const userDetail = String(detail).includes("1006")
      ? "WhatsApp closed the connection unexpectedly (1006). Check internet/VPN/proxy/firewall and restart the Node server; Baileys could not reach WhatsApp."
      : detail;
    res.status(502).json({ error: `Could not create WhatsApp pairing code: ${userDetail}` });
  }
});

app.post("/api/vendors/:id/complete-pairing", (req, res) => {
  const vendor = readVendor(req.params.id);
  if (!vendor) return res.status(404).json({ error: "Vendor not found" });
  const connected = whatsappConnectionState.get(vendor.id) === "open";
  if (!connected) return res.status(409).json({ error: "WhatsApp is not connected yet. Enter the pairing code in WhatsApp and wait for the connection." });
  vendor.connected = true;
  writeVendor(vendor);
  res.json({ connected: true });
});

app.get("/api/vendors/:id/whatsapp/status", (req, res) => {
  const vendor = readVendor(req.params.id);
  if (!vendor) return res.status(404).json({ error: "Vendor not found" });
  const state = whatsappConnectionState.get(vendor.id);
  const connected = state === "open" || (whatsappSockets.get(req.params.id)?.user && state !== "close");
  res.json({
    connected: Boolean(connected),
    state: connected ? "open" : (state || "not_started"),
    pairingCode: connected ? null : (vendor.pairingCode || null)
  });
});

app.get("/api/owner/vendors", (req, res) => {
  const vendors = fs.readdirSync(DATA_DIR).filter(f => f.endsWith(".json")).map(f => readVendor(path.basename(f, ".json"))).filter(Boolean);
  res.json(vendors.map(publicVendor));
});

app.post("/api/owner/vendors/:id/block", (req, res) => {
  const vendor = readVendor(req.params.id);
  if (!vendor) return res.status(404).json({ error: "Vendor not found" });
  vendor.blocked = Boolean(req.body.blocked);
  if (vendor.blocked) vendor.botEnabled = false;
  writeVendor(vendor);
  res.json(publicVendor(vendor));
});

app.post("/api/vendors/:id/orders/:number/payment-status", (req, res) => {
  const vendor = readVendor(req.params.id);
  if (!vendor) return res.status(404).json({ error: "Vendor not found" });
  const allowed = ["Paid Confirmed", "Not Paid", "Promise to Pay"];
  if (!allowed.includes(req.body.status)) return res.status(400).json({ error: "Invalid payment status." });
  const order = (vendor.orders || []).find(o => o.number === req.body.number || o.number === req.params.number);
  if (!order) return res.status(404).json({ error: "Order not found." });
  order.paymentStatus = req.body.status;
  writeVendor(vendor);
  if (req.body.status === "Paid Confirmed") {
    sendViaBaileys(vendor, order.customer, "Vendor has confirmed your payment. Your order is being prepared.")
      .catch(async () => sendCustomer(order.customer, "Vendor has confirmed your payment. Your order is being prepared.").catch(error => console.error(error)));
  }
  res.json(order);
});

app.post("/api/vendors/:id/payment-claims/:index/status", async (req, res) => {
  const vendor = readVendor(req.params.id);
  if (!vendor) return res.status(404).json({ error: "Vendor not found" });
  const allowed = ["Paid Confirmed", "Not Paid"];
  if (!allowed.includes(req.body.status)) return res.status(400).json({ error: "Invalid payment status." });
  const index = Number(req.params.index);
  const claim = (vendor.paymentClaims || [])[index];
  if (!claim) return res.status(404).json({ error: "Payment claim not found." });
  claim.status = req.body.status;
  writeVendor(vendor);
  try {
    await sendViaBaileys(vendor, claim.customer, req.body.status === "Paid Confirmed"
      ? "Vendor has confirmed your payment. Your order is being prepared."
      : "Vendor says this payment was not confirmed. Please check or contact the shop.");
  } catch (error) {
    console.error("Could not send payment status to customer:", error);
  }
  res.json(claim);
});

function formatMoney(value) {
  return `₦${Number(value || 0).toLocaleString("en-NG")}`;
}

function answerFaq(vendor, text) {
  const q = text.toLowerCase();
  if (/menu|food (do|have).*sell|what.*(sell|available)/.test(q)) return menuText(vendor);
  if (/delivery (price|fee|charge)/.test(q)) {
    if (!vendor.deliveryAreas?.length) return "I don't have that info, let me ask the vendor for you.";
    return "Delivery prices:\n" + vendor.deliveryAreas.map(a => `${a.area} - ${formatMoney(a.price)}`).join("\n");
  }
  if (/pickup address|where.*pick/.test(q)) return vendor.pickupAddress || "I don't have that info, let me ask the vendor for you.";
  if (/opening|open|closing|hours/.test(q)) return vendor.openingHours ? `Opening hours: ${vendor.openingHours}` : "I don't have that info, let me ask the vendor for you.";
  if (/location|address|where.*shop/.test(q)) return vendor.location || "I don't have that info, let me ask the vendor for you.";
  if (/payment|account|bank|pay/.test(q)) return vendor.bankName ? `Bank: ${vendor.bankName}, Account Number: ${vendor.accountNumber}, Account Name: ${vendor.accountName}` : "I don't have that info, let me ask the vendor for you.";
  if (/price/.test(q)) return menuText(vendor);
  return null;
}

function menuText(vendor) {
  if (!vendor.menu?.length) return "I don't have that info, let me ask the vendor for you.";
  return "Menu:\n" + vendor.menu.map((item, i) => `${i + 1}. ${item.name} - ${formatMoney(item.price)}${item.description ? `\n   ${item.description}` : ""}`).join("\n");
}

async function sendCustomer(to, text) {
  await sendMetaWhatsApp(to, text);
}

app.get("/webhooks/whatsapp", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];
  if (mode === "subscribe" && token === process.env.META_WEBHOOK_VERIFY_TOKEN) return res.status(200).send(challenge);
  res.sendStatus(403);
});

app.post("/webhooks/whatsapp", (req, res) => {
  res.sendStatus(200);
  handleWhatsAppWebhook(req).catch((error) => {
    console.error("WhatsApp webhook processing failed:", error);
  });
});

async function handleWhatsAppWebhook(req) {
  const entry = req.body.entry?.[0];
  const change = entry?.changes?.[0];
  const message = change?.value?.messages?.[0];
  if (!message) return;
  const phone = change.value.contacts?.[0]?.wa_id || message.from;
  const from = message.from;
  const text = message.text?.body || "";
  // A production number should map its Meta phone number ID to exactly one vendor.
  const vendorFiles = fs.readdirSync(DATA_DIR).filter(f => f.endsWith(".json"));
  const vendors = vendorFiles.map(f => readVendor(path.basename(f, ".json"))).filter(Boolean);
  const vendor = vendors.find(v => v.whatsappNumber === String(phone).replace(/\D/g,"")) ||
    vendors.find(v => v.connected && v.botEnabled);
  if (!vendor || !vendor.botEnabled) return;
  const session = vendor.sessions[from] || { step: "home" };
  const trimmed = text.trim();
  if (/i have paid|i sent money|payment done|paid/.test(trimmed.toLoweredCase ? trimmed.toLoweredCase() : trimmed.toLowerCase())) {
    const orderLabel = session.items?.length ? session.items.map(i => i.name).join(", ") : "their order";
    await sendCustomer(from, "Thanks! I have sent your payment claim to the vendor to confirm. Please wait for confirmation.");
    try { await sendMetaWhatsApp(vendor.whatsappNumber, `Customer ${session.phone || from} claims they have paid for ${orderLabel}. Please confirm manually - mark as Paid Confirmed or Not Paid.`); } catch (error) { console.error(error); }
    return;
  }
  const faq = answerFaq(vendor, trimmed);

  if (faq && !["awaiting_items", "awaiting_fulfilment", "awaiting_address", "awaiting_phone"].includes(session.step)) {
    await sendCustomer(from, faq);
    return;
  }
  if (!faq && trimmed && !["0","1","2","3"].includes(trimmed) && session.step === "home") {
    await sendCustomer(from, "I don't have that info, let me ask the vendor for you.");
    try { await sendMetaWhatsApp(vendor.whatsappNumber, `Customer ${from} asked: ${trimmed}. Please reply in the dashboard.`); } catch (error) { console.error(error); }
    return;
  }
  if (trimmed === "0") {
    session.step = "home";
    await sendCustomer(from, `${vendor.welcomeMessage || `Welcome to ${vendor.shopName || "our shop"}.`}\nType 1 for Menu\n2 for Prices\n3 to Order`);
  } else if (session.step === "home") {
    if (trimmed === "1") await sendCustomer(from, menuText(vendor));
    else if (trimmed === "2") await sendCustomer(from, menuText(vendor));
    else if (trimmed === "3") {
      session.step = "awaiting_items";
      await sendCustomer(from, `${menuText(vendor)}\n\nReply with item numbers separated by commas (for example: 1,3).`);
    } else await sendCustomer(from, `${vendor.welcomeMessage || `Welcome to ${vendor.shopName || "our shop"}.`}\nType 1 for Menu\n2 for Prices\n3 to Order`);
  } else if (session.step === "awaiting_items") {
    const numbers = trimmed.split(",").map(x => parseInt(x.trim(), 10)).filter(n => n > 0);
    const chosen = numbers.map(n => vendor.menu[n - 1]).filter(Boolean);
    if (!chosen.length) {
      await sendCustomer(from, "Please reply with valid menu item numbers, separated by commas.");
      return;
    }
    session.items = chosen;
    const choice = vendor.deliveryChoice;
    if (choice === "Both Delivery and Pickup") {
      session.step = "awaiting_fulfilment";
      await sendCustomer(from, "Choose fulfilment:\n1. Delivery\n2. Pickup");
      return;
    }
    session.fulfilment = choice.includes("Pickup") ? "Pickup" : "Delivery";
    if (session.fulfilment === "Delivery") {
      session.step = "awaiting_address";
      await sendCustomer(from, "Please send your delivery address, area, and phone number.");
    } else {
      session.step = "awaiting_phone";
      await sendCustomer(from, "Please send your phone number.");
    }
  } else if (session.step === "awaiting_fulfilment") {
    if (!["1", "2"].includes(trimmed)) {
      await sendCustomer(from, "Reply 1 for Delivery or 2 for Pickup.");
      return;
    }
    session.fulfilment = trimmed === "1" ? "Delivery" : "Pickup";
    if (session.fulfilment === "Delivery") {
      session.step = "awaiting_address";
      await sendCustomer(from, "Please send your delivery address, area, and phone number.");
    } else {
      session.step = "awaiting_phone";
      await sendCustomer(from, "Please send your phone number.");
    }
  } else if (session.step === "awaiting_address") {
    session.address = trimmed;
    const phoneMatch = trimmed.match(/(?:\+?234|0)\d{10,11}|(?:\+?234|0)\d{7,14}/);
    session.phone = phoneMatch?.[0] || "";
    if (!session.phone) session.step = "awaiting_phone";
    else session.step = "confirm";
    if (session.step === "awaiting_phone") await sendCustomer(from, "Please send your phone number separately.");
    else await confirmOrder(vendor, from, session);
  } else if (session.step === "awaiting_phone") {
    session.phone = trimmed;
    await confirmOrder(vendor, from, session);
  }
  vendor.sessions[from] = session;
  writeVendor(vendor);
}

async function confirmOrder(vendor, customer, session) {
  const subtotal = session.items.reduce((sum, item) => sum + Number(item.price || 0), 0);
  let fee = 0;
  if (session.fulfilment === "Delivery") {
    const area = vendor.deliveryAreas.find(a => session.address.toLowerCase().includes(a.area.toLowerCase()));
    fee = area ? Number(area.price) : 0;
  }
  const total = subtotal + fee;
  const orderNumber = `AUTO-${Date.now().toString().slice(-6)}`;
  vendor.orders.unshift({
    number: orderNumber,
    customer,
    phone: session.phone,
    items: session.items,
    fulfilment: session.fulfilment,
    address: session.address || "",
    subtotal,
    deliveryFee: fee,
    total,
    status: "New",
    paymentStatus: "Awaiting Payment",
    createdAt: new Date().toISOString()
  });
  const bank = vendor.bankName && vendor.accountNumber && vendor.accountName
    ? `Please pay ${formatMoney(total)} to Bank: ${vendor.bankName}, Account Number: ${vendor.accountNumber}, Account Name: ${vendor.accountName}. Then tell me when you have paid.`
    : "Please ask the vendor for payment details.";
  await sendCustomer(customer, `Order ${orderNumber} confirmed!\nTotal: ${formatMoney(total)}\nFulfilment: ${session.fulfilment}\n${bank}\n\nThank you.`);
  session.step = "home";
  session.items = [];
}

app.use(express.static(publicDir));
app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api") || req.path.startsWith("/webhooks")) return next();
  res.sendFile(path.join(publicDir, "index.html"));
});
app.use((req, res) => res.sendStatus(404));

async function initializeWhatsAppSessions() {
  const vendors = fs.readdirSync(DATA_DIR).filter(f => f.endsWith(".json")).map(f => readVendor(path.basename(f, ".json"))).filter(Boolean);
  for (const vendor of vendors) {
    const credsFile = path.join(WA_SESSIONS_DIR, vendor.id, "creds.json");
    if (fs.existsSync(credsFile)) {
      startWhatsAppSession(vendor).catch(error => console.error(`Could not restore WhatsApp session ${vendor.id}:`, error));
    }
  }
}

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`AUTO RA listening on http://localhost:${port}`);
  initializeWhatsAppSessions();
});
