const app = document.getElementById("app");
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
const money = value => `₦${Number(value || 0).toLocaleString("en-NG")}`;
const codes = [["+234","Nigeria"],["+1","USA"],["+44","UK"],["+91","India"],["+27","South Africa"],["+971","UAE"]];
let auth = JSON.parse(localStorage.getItem("autoRaAuth") || "null");

const api = async (url, options = {}) => {
  const response = await fetch(url, { ...options, headers: { "content-type":"application/json", ...(options.headers || {}) } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || "Request failed.");
  return body;
};

function normalizeForApi(code, local) {
  let digits = String(local || "").replace(/\D/g,"");
  const callingCode = String(code || "").replace(/\D/g,"");
  if (callingCode === "234") {
    if (digits.startsWith("2340") && digits.length > 13) digits = digits.slice(4);
    else if (digits.startsWith("234")) digits = digits.slice(3);
    else if (digits.startsWith("0")) digits = digits.slice(1);
    return `234${digits}`;
  }
  if (digits.startsWith(callingCode)) digits = digits.slice(callingCode.length);
  if (digits.startsWith("00")) digits = digits.slice(2);
  return `${callingCode}${digits}`;
}

function navigate(path) {
  history.pushState({}, "", path);
  if (path === "/signup") return renderSignup();
  if (path === "/login") return renderLogin();
  if (path === "/forgot") return renderForgot();
  if (path === "/dashboard") return routeDashboard();
  renderHome();
}

document.querySelectorAll("[data-route]").forEach(button => button.onclick = () => navigate(button.dataset.route === "signup" ? "/signup" : "/dashboard"));
document.getElementById("brand").onclick = () => navigate("/");

function phoneField(value = "") {
  return `<div class="phone-row"><select id="countryCode" aria-label="Country code">${codes.map(([code,name]) => `<option value="${code}" ${code === "+234" ? "selected" : ""}>${code} ${name}</option>`).join("")}</select><input id="localNumber" inputmode="tel" value="${esc(value)}" placeholder="WhatsApp number"></div>`;
}

function renderHome() {
  app.innerHTML = `<section class="container hero"><div class="step">Auto Reply Agent</div><h1>Never miss a WhatsApp order</h1><p>Simple WhatsApp ordering for Nigerian shops.</p><button class="btn" id="start">Get started</button></section>`;
  document.getElementById("start").onclick = () => navigate("/signup");
}

function renderSignup() {
  app.innerHTML = `<section class="container"><div class="card"><div class="step">Step 1 of 2 · Account</div><h2>Create your account</h2><div class="form-grid">
    <label>WhatsApp Number ${phoneField()}</label>
    <label>Password<input id="password" type="password" minlength="6"></label>
  </div><p class="muted">This number is the number used for your shop bot.</p><div class="actions"><button class="btn" id="signup">Continue</button></div></div></section>`;
  document.getElementById("signup").onclick = async () => {
    try {
      const code = document.getElementById("countryCode").value;
      const local = document.getElementById("localNumber").value.trim();
      const whatsappNumber = normalizeForApi(code, local);
      const result = await api("/api/auth/signup", { method:"POST", body:JSON.stringify({ countryCode:code, localNumber:local, whatsappNumber, password:document.getElementById("password").value }) });
      auth = { token:result.token, role:result.role, id:result.id, whatsappNumber:normalizeForApi(code,local) };
      localStorage.setItem("autoRaAuth", JSON.stringify(auth));
      if (result.role === "owner") navigate("/dashboard"); else renderShopForm();
    } catch (error) { alert(error.message); }
  };
}

function renderShopForm() {
  app.innerHTML = `<section class="container"><div class="card"><div class="step">Step 2 of 3 · Shop form</div><h2>Shop information</h2><div class="form-grid">
    <label>Shop Name<input id="shopName"></label><label>Menu<textarea id="menu" placeholder="Chicken and Fried Rice&#10;₦2,000"></textarea></label>
    <label>Prices<textarea id="prices" placeholder="Chicken and Fried Rice - ₦2,000"></textarea></label>
    <label>Opening Hours<input id="openingHours"></label><label>Location<textarea id="location"></textarea></label><label>Welcome Message<textarea id="welcomeMessage"></textarea></label>
  </div><h3>Bank Details</h3><div class="form-grid"><label>Bank Name<input id="bankName"></label><label>Account Number<input id="bankAccountNumber"></label><label>Account Name<input id="bankAccountName"></label></div>
  <div class="actions"><button class="btn" id="saveShop">Save shop & continue</button></div></div></section>`;
  document.getElementById("saveShop").onclick = async () => {
    const bankName = document.getElementById("bankName").value.trim();
    const accountNumber = document.getElementById("bankAccountNumber").value.trim();
    const accountName = document.getElementById("bankAccountName").value.trim();
    let bankSkipped = false;
    if (!bankName || !accountNumber || !accountName) {
      if (!confirm("Bank details are compulsory. Do you really want to skip the bank details section?")) return;
      bankSkipped = true;
    }
    const menuLines = document.getElementById("menu").value.split("\n").map(x=>x.trim()).filter(Boolean);
    const priceLines = document.getElementById("prices").value.split("\n").map(x=>x.trim()).filter(Boolean);
    const menu = menuLines.map((name,i) => {
      const priceText = (priceLines[i] || "").match(/₦[\s]?([\d,]+)/)?.[1] || "0";
      return { name:name.replace(/\s*[—-]\s*₦[\d,.]+$/, "").trim(), price:Number(priceText.replace(/,/g,"")), description:"" };
    });
    try {
      await api(`/api/vendors/${auth.id}`, { method:"PUT", body:JSON.stringify({
        shopName:document.getElementById("shopName").value.trim(), openingHours:document.getElementById("openingHours").value.trim(),
        location:document.getElementById("location").value.trim(), welcomeMessage:document.getElementById("welcomeMessage").value.trim(),
        menu, bankName, accountNumber, accountName, bankSkipped
      }) });
      renderPairing();
    } catch (error) { alert(error.message); }
  };
}

async function renderPairing() {
  let pairing;
  try { pairing = await api(`/api/vendors/${auth.id}/pairing`, { method:"POST" }); }
  catch (error) { alert(error.message); return; }
  app.innerHTML = `<section class="container"><div class="card password-box"><div class="step">Step 3 of 3 · Connect WhatsApp</div><h2>Link this WhatsApp number</h2>
    <p>Enter this code in WhatsApp > Settings > Linked Devices > Link a Device > Link with phone number.</p><div class="pairing-code">${esc(pairing.pairingCode)}</div>
    <p id="pairingStatus" class="muted">Waiting for WhatsApp linking…</p></div></section>`;
  const poll = setInterval(async () => {
    try {
      const status = await api(`/api/vendors/${auth.id}/whatsapp/status`);
      if (status.connected) {
        clearInterval(poll);
        document.getElementById("pairingStatus").textContent = "Connected";
        setTimeout(() => navigate("/dashboard"), 700);
      }
    } catch (_) {}
  }, 2000);
}

function renderLogin() {
  app.innerHTML = `<section class="container"><div class="card"><h2>Login</h2>
    <form id="loginForm" novalidate>
      <div class="form-grid"><label>WhatsApp Number ${phoneField()}</label><label>Password<input id="password" type="password"></label></div>
      <p id="loginError" class="error" role="alert" aria-live="polite"></p>
      <div class="actions"><button class="btn secondary" type="button" id="forgot">Forgot Password</button><button class="btn" type="submit" id="login">Login</button></div>
    </form></div></section>`;
  document.getElementById("forgot").onclick = () => navigate("/forgot");
  document.getElementById("loginForm").onsubmit = async event => {
    event.preventDefault();
    try {
      const code = document.getElementById("countryCode").value;
      const enteredNumber = document.getElementById("localNumber").value.trim();
      const enteredPassword = document.getElementById("password").value;
      if (!enteredNumber) { document.getElementById("loginError").textContent = "Enter your WhatsApp number."; return; }
      if (!enteredPassword) { document.getElementById("loginError").textContent = "Enter your password."; return; }
      document.getElementById("login").disabled = true;
      document.getElementById("login").textContent = "Logging in...";
      const result = await api("/api/login", { method:"POST", body:JSON.stringify({ whatsappNumber:normalizeForApi(code,enteredNumber), password:enteredPassword }) });
      auth = { token:result.token, role:result.role, id:result.id, whatsappNumber:result.whatsappNumber };
      localStorage.setItem("autoRaAuth", JSON.stringify(auth));
      navigate("/dashboard");
    } catch (error) {
      document.getElementById("loginError").textContent = error.message;
      document.getElementById("login").disabled = false;
      document.getElementById("login").textContent = "Login";
    }
  };
}

let forgotNumber = "";
function renderForgot() {
  app.innerHTML = `<section class="container"><div class="card"><h2>Forgot Password</h2><div class="form-grid"><label>WhatsApp Number ${phoneField()}</label></div><div class="actions"><button class="btn" id="sendCode">Send 6-digit code</button></div><p id="forgotMessage"></p></div></section>`;
  document.getElementById("sendCode").onclick = async () => {
    try {
      const code = document.getElementById("countryCode").value;
      forgotNumber = normalizeForApi(code,document.getElementById("localNumber").value);
      const result = await api("/api/auth/forgot/send", { method:"POST", body:JSON.stringify({ whatsappNumber:forgotNumber }) });
      document.getElementById("forgotMessage").textContent = result.developmentCode ? `Demo code: ${result.developmentCode}` : "Code sent to WhatsApp.";
      renderReset();
    } catch (error) { document.getElementById("forgotMessage").textContent = error.message; }
  };
}

function renderReset() {
  app.innerHTML = `<section class="container"><div class="card"><h2>Reset Password</h2><div class="form-grid"><label>6-digit code<input id="resetCode" maxlength="6"></label><label>New password<input id="newPassword" type="password"></label></div><div class="actions"><button class="btn" id="savePassword">Save</button></div></div></section>`;
  document.getElementById("savePassword").onclick = async () => {
    try {
      await api("/api/auth/forgot/reset", { method:"POST", body:JSON.stringify({ whatsappNumber:forgotNumber, code:document.getElementById("resetCode").value, password:document.getElementById("newPassword").value }) });
      navigate("/login");
    } catch (error) { alert(error.message); }
  };
}

async function routeDashboard() {
  if (!auth?.token) return renderLogin();
  try {
    const session = await api("/api/auth/session", { method:"POST", body:JSON.stringify({ token:auth.token }) });
    auth = { ...auth, ...session }; localStorage.setItem("autoRaAuth", JSON.stringify(auth));
    if (session.role === "owner") renderOwnerDashboard(); else renderVendorDashboard();
  } catch (error) { localStorage.removeItem("autoRaAuth"); auth = null; renderLogin(); }
}

async function renderVendorDashboard() {
  const vendor = await api(`/api/vendors/${auth.id}`);
  let whatsappStatus = { connected:false };
  try { whatsappStatus = await api(`/api/vendors/${auth.id}/whatsapp/status`); } catch (_) {}
  app.innerHTML = `<section class="container"><div class="dashboard-head"><div><div class="step">Vendor Dashboard</div><h1>${esc(vendor.shopName || "My Shop")}</h1></div><button class="btn secondary" id="logout">Log out</button></div>
    <div class="stats"><div class="stat">Orders<strong>${(vendor.orders||[]).length}</strong></div><div class="stat">Bot<strong>${vendor.botEnabled ? "ON":"OFF"}</strong></div><div class="stat">WhatsApp<strong>${whatsappStatus.connected ? "Connected":"Not connected"}</strong></div></div>
    ${whatsappStatus.connected ? "" : `<div class="card"><h2>Connect WhatsApp</h2><p>Generate a real pairing code and enter it on your WhatsApp Linked Devices screen.</p><div id="dashboardPairing"></div><div class="actions"><button class="btn" id="connectWhatsApp">Generate pairing code</button></div></div>`}
    <div class="card table-wrap"><h2>Payment Claims</h2><table class="table"><thead><tr><th>Customer</th><th>Claim</th><th>Status</th><th>Action</th></tr></thead><tbody>${(vendor.paymentClaims||[]).map((claim,i)=>`<tr><td>${esc(claim.customer)}</td><td>${esc(claim.text)}</td><td>${esc(claim.status||"Awaiting Confirmation")}</td><td><button class="status-btn claim-status" data-index="${i}" data-status="Paid Confirmed">Paid Confirmed</button><button class="status-btn claim-status" data-index="${i}" data-status="Not Paid">Not Paid</button></td></tr>`).join("") || '<tr><td colspan="4" class="muted">No payment claims yet</td></tr>'}</tbody></table></div>
    <div class="card table-wrap"><h2>New Orders</h2><table class="table"><thead><tr><th>Order</th><th>Customer</th><th>Total</th><th>Payment</th><th>Action</th></tr></thead><tbody>${(vendor.orders||[]).map(o=>`<tr><td>${esc(o.number)}</td><td>${esc(o.customer)}<br>${esc(o.phone||"")}</td><td>${money(o.total)}</td><td>${esc(o.paymentStatus||"Awaiting Payment")}</td><td>${["Paid Confirmed","Not Paid","Promise to Pay"].map(s=>`<button class="status-btn" data-number="${esc(o.number)}" data-status="${s}">${s}</button>`).join("")}</td></tr>`).join("") || '<tr><td colspan="5" class="muted">No orders yet</td></tr>'}</tbody></table></div>
    <div class="actions"><button class="btn" id="editShop">Change shop / menu / bank details</button></div></section>`;
  document.getElementById("logout").onclick = logout;
  if (document.getElementById("connectWhatsApp")) document.getElementById("connectWhatsApp").onclick = async () => {
    const button = document.getElementById("connectWhatsApp");
    button.disabled = true;
    try {
      const pairing = await api(`/api/vendors/${auth.id}/pairing`, { method:"POST" });
      document.getElementById("dashboardPairing").innerHTML = `<p>Enter this code in WhatsApp:</p><div class="pairing-code">${esc(pairing.pairingCode)}</div><p id="dashboardPairingStatus" class="muted">Waiting for WhatsApp linking…</p>`;
      const poll = setInterval(async () => {
        try {
          const status = await api(`/api/vendors/${auth.id}/whatsapp/status`);
          if (status.connected) { clearInterval(poll); renderVendorDashboard(); }
        } catch (_) {}
      }, 2000);
    } catch (error) {
      button.disabled = false;
      document.getElementById("dashboardPairing").innerHTML = `<p class="error">${esc(error.message || "Could not create a WhatsApp pairing code.")}</p>`;
    }
  };
  document.getElementById("editShop").onclick = renderShopForm;
  document.querySelectorAll(".status-btn").forEach(button => button.onclick = async () => {
    if (button.classList.contains("claim-status")) return;
    await api(`/api/vendors/${auth.id}/orders/${encodeURIComponent(button.dataset.number)}/payment-status`, { method:"POST", body:JSON.stringify({ number:button.dataset.number,status:button.dataset.status }) });
    renderVendorDashboard();
  });
  document.querySelectorAll(".claim-status").forEach(button => button.onclick = async () => {
    await api(`/api/vendors/${auth.id}/payment-claims/${button.dataset.index}/status`, { method:"POST", body:JSON.stringify({ status:button.dataset.status }) });
    renderVendorDashboard();
  });
}

async function renderOwnerDashboard() {
  const vendors = await api("/api/owner/vendors");
  app.innerHTML = `<section class="container"><div class="dashboard-head"><div><div class="step">Owner Dashboard</div><h1>Vendors</h1></div><button class="btn secondary" id="logout">Log out</button></div>
    <div class="card table-wrap"><table class="table"><thead><tr><th>Shop</th><th>WhatsApp</th><th>Status</th><th>Action</th></tr></thead><tbody>${vendors.map(v=>`<tr><td>${esc(v.shopName||"Not set")}</td><td>${esc(v.whatsappNumber)}</td><td>${v.blocked?"Blocked":"Active"}</td><td><button class="btn ${v.blocked?"":"danger"} block-btn" data-id="${esc(v.id)}" data-blocked="${v.blocked?"false":"true"}">${v.blocked?"Unblock / disconnect":"Block / disconnect"}</button></td></tr>`).join("")}</tbody></table></div></section>`;
  document.getElementById("logout").onclick = logout;
  document.querySelectorAll(".block-btn").forEach(button => button.onclick = async () => {
    await api(`/api/owner/vendors/${encodeURIComponent(button.dataset.id)}/block`, { method:"POST", body:JSON.stringify({ blocked:button.dataset.blocked==="true" }) });
    renderOwnerDashboard();
  });
}

async function logout() {
  await api("/api/auth/logout", { method:"POST", body:JSON.stringify({ token:auth?.token }) }).catch(()=>{});
  localStorage.removeItem("autoRaAuth"); auth = null; navigate("/login");
}

const path = location.pathname;
if (path === "/signup") renderSignup();
else if (path === "/login") renderLogin();
else if (path === "/forgot") renderForgot();
else if (path === "/dashboard") routeDashboard();
else renderHome();
