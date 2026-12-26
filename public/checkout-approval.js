const loginForm = document.querySelector("#login-form");
const statusMessage = document.querySelector("#status");
const previewSection = document.querySelector("#preview");
const itemList = document.querySelector("#items");
const approveButton = document.querySelector("#approve");
const confirmationId = new URLSearchParams(location.search).get("confirmation_id");
let csrfToken = null;

function setStatus(message) {
  statusMessage.textContent = message;
}

function formatRupees(paise) {
  return (Number(paise) / 100).toLocaleString("en-IN", {
    style: "currency",
    currency: "INR",
  });
}

async function readJson(response) {
  let body;
  try {
    body = await response.json();
  } catch {
    throw new Error("Twiggy returned an unreadable response.");
  }
  if (!response.ok) {
    throw new Error(body.error?.message ?? "Twiggy could not complete this request.");
  }
  return body;
}

async function loadOrderPreview() {
  const response = await fetch(
    `/api/browser/checkout-previews/${encodeURIComponent(confirmationId)}`,
    { credentials: "same-origin" },
  );
  const preview = await readJson(response);
  itemList.replaceChildren();
  for (const item of preview.items) {
    const line = document.createElement("li");
    line.textContent = `${item.quantity} × ${item.name} — ${formatRupees(item.line_total_paise)}`;
    itemList.append(line);
  }
  document.querySelector("#restaurant").textContent =
    `${preview.restaurant.name} (${preview.restaurant.id})`;
  document.querySelector("#address").textContent =
    `Deliver to: ${preview.address.line1}, ${preview.address.city}`;
  document.querySelector("#total").textContent =
    `Total: ${formatRupees(preview.total_paise)}`;
  const reasons = [];
  if (preview.total_paise > preview.default_budget_paise) {
    reasons.push("This is above your default budget.");
  }
  if (preview.total_paise > 200_000) {
    reasons.push("This is above ₹2,000 and needs an additional confirmation.");
  }
  document.querySelector("#budget-reason").textContent = reasons.join(" ");
  previewSection.hidden = false;
  loginForm.hidden = true;
  setStatus("Review each item and the exact total before approving.");
}

async function restoreSession() {
  const response = await fetch("/api/browser/session", {
    credentials: "same-origin",
  });
  if (response.status === 401) {
    return false;
  }
  const session = await readJson(response);
  csrfToken = session.csrf_token;
  return true;
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const email = loginForm.elements.email.value;
  const password = loginForm.elements.password.value;
  loginForm.elements.password.value = "";
  try {
    const response = await fetch("/api/browser/session", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const session = await readJson(response);
    csrfToken = session.csrf_token;
    await loadOrderPreview();
  } catch (error) {
    setStatus(error.message);
  }
});

approveButton.addEventListener("click", async () => {
  if (!window.confirm("Approve this exact order total?")) {
    return;
  }
  approveButton.disabled = true;
  try {
    const response = await fetch(
      `/api/browser/checkout-previews/${encodeURIComponent(confirmationId)}/approve`,
      {
        method: "POST",
        credentials: "same-origin",
        headers: { "x-csrf-token": csrfToken },
      },
    );
    const result = await readJson(response);
    setStatus(`Approved ${formatRupees(result.total_paise)}. Return to Genie and confirm in a later chat turn to place the order.`);
    previewSection.hidden = true;
  } catch (error) {
    approveButton.disabled = false;
    setStatus(error.message);
  }
});

if (
  typeof confirmationId !== "string"
  || !/^[0-9a-f-]{36}$/i.test(confirmationId)
) {
  loginForm.hidden = true;
  setStatus("The order confirmation link is invalid.");
} else {
  restoreSession().then((hasSession) => {
    if (hasSession) {
      return loadOrderPreview();
    }
    return null;
  }).catch((error) => {
    setStatus(error.message);
  });
}
