import {
  formatConfirmationResendError,
  isEmailNotConfirmedError,
  resendSignupConfirmation
} from "./auth.js";

const STORAGE_KEY = "principled_planner_v2";
const HOURS = Array.from({ length: 16 }, (_, index) => `${String(index + 6).padStart(2, "0")}:00`);
const PRINCIPLES = [
  {
    title: "People Before Extraction",
    text: "Protect human dignity, fair labor, and care without shifting burnout onto someone else."
  },
  {
    title: "Watershed & Material Honesty",
    text: "Prefer durable, repairable goods and transparent supply chains over disposability."
  },
  {
    title: "Reversible Commitments",
    text: "Keep room to exit or adjust when facts are contested or incomplete."
  },
  {
    title: "Public Accountability",
    text: "Favor clear trade-offs over institutions that hide behind layers."
  },
  {
    title: "One Step for the Commons",
    text: "Small daily choices compound; leave a record future-you can revisit."
  }
];
const config = window.PLANNER_CONFIG || {};
const app = document.getElementById("app");
const accountDialog = document.getElementById("account-dialog");
const shareDialog = document.getElementById("share-dialog");
const archiveDialog = document.getElementById("archive-dialog");
const toastElement = document.getElementById("toast");
let state = loadLocalState();
let activeOwnerId = "";
let activeRole = "owner";
let cloudClient = null;
let cloudSession = null;
let cloudCalendars = [];
let cloudSyncEnabled = false;
let cloudState = "local";
let cloudMessage = "";
let cloudTimer = null;
let toastTimer = null;
let accountMode = "signin";
let accountError = "";
let accountNotice = "";
let accountEmail = "";
let emailConfirmationPending = false;
let confirmationSending = false;
let shareError = "";
let shareAssets = { invites: [], publicLinks: [] };
let managedLinks = {};
let selectedShareIndexes = new Set();
let archiveSearch = "";
let archiveDate = "";
let archiveAboutOpen = false;
let researchError = "";
let researchPending = false;
let optionalToolsOpen = false;
let attachedPhotoName = "";
let installPrompt = null;
let incomingShares = [];
let pendingInviteToken = new URLSearchParams(location.search).get("invite") || "";
let publicShareToken = new URLSearchParams(location.search).get("share") || "";
let publicShareState = { status: publicShareToken ? "loading" : "none", data: null, error: "" };

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function todayIso() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function validTimestamp(value) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(String(value || ""))) return "";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString();
}

function cleanResearchSources(value) {
  if (!Array.isArray(value)) return [];
  const usedIds = new Set();
  return value.slice(0, 8).map((source, index) => {
    if (!source || typeof source !== "object") return null;
    let url;
    try {
      url = new URL(String(source.url || ""));
    } catch {
      return null;
    }
    if (url.protocol !== "https:" || url.username || url.password) return null;
    const numericId = Number(source.id);
    const id = Number.isSafeInteger(numericId) && numericId > 0 ? numericId : index + 1;
    if (usedIds.has(id)) return null;
    usedIds.add(id);
    return {
      id,
      title: String(source.title || url.hostname).slice(0, 300),
      url: url.href.slice(0, 2048),
      snippet: String(source.snippet || "").slice(0, 1000),
      date: String(source.date || "").slice(0, 40),
      lastUpdated: String(source.lastUpdated || "").slice(0, 40)
    };
  }).filter(Boolean);
}

function cleanReview(source) {
  const sources = cleanResearchSources(source && source.sources);
  const retrievedAt = validTimestamp(source && source.retrievedAt);
  const isResearch = source && source.reviewMode === "research" && retrievedAt && sources.length > 0;
  return {
    reviewMode: isResearch ? "research" : "local",
    retrievedAt: isResearch ? retrievedAt : "",
    sources: isResearch ? sources : [],
    reviewSubject: String(source && source.reviewSubject || "").slice(0, 300),
    reviewTab: source && source.reviewTab === "policy" ? "policy" : "product"
  };
}

function isResearchReview(review) {
  return Boolean(review && review.reviewMode === "research" &&
    validTimestamp(review.retrievedAt) && Array.isArray(review.sources) && review.sources.length);
}

function reviewModeLabel(review) {
  return isResearchReview(review)
    ? `AI-assisted web research · retrieved ${formatTimestamp(review.retrievedAt)}`
    : "Local heuristic · not current research";
}

function formatTimestamp(value) {
  const timestamp = validTimestamp(value);
  if (!timestamp) return "time unavailable";
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return `${new Date(timestamp).toLocaleString()}${zone ? ` (${zone})` : " (local time)"}`;
}

function renderCitedText(value, sources, prefix) {
  const safeText = escapeHtml(value || "");
  const validIds = new Set((Array.isArray(sources) ? sources : []).map((source) => Number(source.id)));
  return safeText.replace(/\[(\d+)\]/g, (citation, id) =>
    validIds.has(Number(id))
      ? `<a class="source-citation" href="#${escapeHtml(prefix)}-${id}" aria-label="Open source ${id}">[${id}]</a>`
      : citation);
}

function renderReviewProvenance(review, prefix, expanded = false) {
  if (!isResearchReview(review)) {
    return `<p class="review-origin">Local heuristic · not current research.</p>`;
  }
  const sources = cleanResearchSources(review.sources);
  return `<div class="research-provenance">
    <p class="review-origin">AI-assisted web research · Retrieved <time datetime="${escapeHtml(validTimestamp(review.retrievedAt))}">${escapeHtml(formatTimestamp(review.retrievedAt))}</time></p>
    <p class="disclaimer">Search results may lag or omit relevant information. The retrieval time does not guarantee coverage through today; check source dates and primary material.</p>
    <details class="source-details"${expanded ? " open" : ""}>
      <summary>Sources (${sources.length})</summary>
      <ol>${sources.map((source) => `<li id="${escapeHtml(prefix)}-${source.id}">
        <a href="${escapeHtml(source.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(source.title)}</a>
        ${source.date ? `<span>Published ${escapeHtml(source.date)}</span>` : ""}
        ${source.lastUpdated ? `<span>Updated ${escapeHtml(source.lastUpdated)}</span>` : ""}
        ${source.snippet ? `<p>${escapeHtml(source.snippet)}</p>` : ""}
      </li>`).join("")}</ol>
    </details>
  </div>`;
}

function shiftDate(iso, days) {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function shiftMonth(iso, months) {
  const [year, month, day] = iso.split("-").map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target.toISOString().slice(0, 10);
}

function formatDate(iso, options = { weekday: "long", month: "long", day: "numeric", year: "numeric" }) {
  if (!validDate(iso)) return iso;
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString(undefined, options);
}

function createPage() {
  return {
    blocks: {},
    todos: [],
    notes: "",
    checkPane: {
      tab: "product",
      requestMode: "local",
      reviewMode: "local",
      subject: "",
      scanValue: "",
      reviewSubject: "",
      reviewTab: "product",
      retrievedAt: "",
      sources: [],
      verdict: "Awaiting Review",
      overrideMode: false,
      readout: "Check a company, product, person, policy, or event against your principles. This runs locally on this device.",
      loggedChecks: []
    }
  };
}

function defaultState() {
  return {
    currentDate: todayIso(),
    pageMode: "day",
    horizonYears: 3,
    multiYearPlans: [],
    pages: {}
  };
}

function cleanPage(source) {
  const page = source && typeof source === "object" ? source : {};
  const blocks = {};
  if (page.blocks && typeof page.blocks === "object") {
    Object.entries(page.blocks).slice(0, 64).forEach(([hour, value]) => {
      if (/^\d{2}:\d{2}$/.test(hour) && typeof value === "string") blocks[hour] = value.slice(0, 500);
    });
  }
  const check = page.checkPane && typeof page.checkPane === "object" ? page.checkPane : {};
  const review = cleanReview(check);
  return {
    blocks,
    todos: Array.isArray(page.todos) ? page.todos.slice(0, 200).map((todo, index) => ({
      id: String(todo && todo.id || `task-${index}`).slice(0, 100),
      text: String(todo && todo.text || "").slice(0, 500),
      done: Boolean(todo && todo.done)
    })) : [],
    notes: String(page.notes || "").slice(0, 12000),
    checkPane: {
      tab: check.tab === "policy" ? "policy" : "product",
      requestMode: check.requestMode === "research" ? "research" : "local",
      ...review,
      subject: String(check.subject || "").slice(0, 300),
      scanValue: String(check.scanValue || "").slice(0, 300),
      verdict: ["Awaiting Review", "Aligned", "Mixed / Watch", "Extractive"].includes(check.verdict)
        ? check.verdict
        : "Awaiting Review",
      overrideMode: Boolean(check.overrideMode),
      readout: String(check.readout || "").slice(0, 4000),
      loggedChecks: Array.isArray(check.loggedChecks) ? check.loggedChecks.slice(0, 500).map((item, index) => ({
        ...cleanReview(item),
        id: String(item && item.id || `check-${index}`).slice(0, 100),
        kind: String(item && item.kind || "Decision Check").slice(0, 80),
        subject: String(item && item.subject || "").slice(0, 300),
        verdict: String(item && item.verdict || "Logged").slice(0, 80),
        notes: String(item && item.notes || "").slice(0, 4000),
        archivedDate: validDate(item && item.archivedDate) ? item.archivedDate : "",
        savedAt: String(item && item.savedAt || "").slice(0, 50)
      })) : []
    }
  };
}

function normalizeState(source) {
  const fallback = defaultState();
  const input = source && typeof source === "object" ? source : {};
  const pages = {};
  if (input.pages && typeof input.pages === "object") {
    Object.entries(input.pages).slice(0, 2000).forEach(([date, page]) => {
      if (validDate(date)) pages[date] = cleanPage(page);
    });
  }
  return {
    currentDate: validDate(input.currentDate) ? input.currentDate : fallback.currentDate,
    pageMode: ["day", "week", "month", "year"].includes(input.pageMode) ? input.pageMode : "day",
    horizonYears: [1, 3, 5].includes(Number(input.horizonYears)) ? Number(input.horizonYears) : 3,
    multiYearPlans: Array.isArray(input.multiYearPlans) ? input.multiYearPlans.slice(0, 500).map((plan, index) => ({
      id: String(plan && plan.id || `goal-${index}`).slice(0, 100),
      year: Math.max(1900, Math.min(2200, Number(plan && plan.year) || Number(fallback.currentDate.slice(0, 4)))),
      horizon: [1, 3, 5].includes(Number(plan && plan.horizon)) ? Number(plan.horizon) : 3,
      pillar: String(plan && plan.pillar || "Stewardship").slice(0, 120),
      goal: String(plan && plan.goal || "").slice(0, 500),
      status: String(plan && plan.status || "Planned").slice(0, 40)
    })) : [],
    pages
  };
}

function loadLocalState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? normalizeState(JSON.parse(raw)) : defaultState();
  } catch (error) {
    console.error("Could not read the saved planner from this browser.", error);
    showToast("Saved planner data could not be read. The original browser data was left untouched.");
    return defaultState();
  }
}

function getPage(date = state.currentDate) {
  if (!state.pages[date]) state.pages[date] = createPage();
  return state.pages[date];
}

function canEdit() {
  return activeRole !== "viewer";
}

function localSave() {
  try {
    const key = cloudSession
      ? `${STORAGE_KEY}:${cloudSession.user.id}:${activeOwnerId || "local"}`
      : STORAGE_KEY;
    localStorage.setItem(key, JSON.stringify(state));
    return true;
  } catch (error) {
    console.error("Could not save planner data in this browser.", error);
    showToast("This device could not save the planner. Export a backup and free browser storage.");
    return false;
  }
}

function readAccountLocal(userId, ownerId) {
  try {
    const raw = localStorage.getItem(`${STORAGE_KEY}:${userId}:${ownerId}`);
    return raw ? normalizeState(JSON.parse(raw)) : null;
  } catch (error) {
    console.error("Could not read this account's local planner copy.", error);
    showToast("This account's local planner copy could not be read. The saved data was left untouched.");
    return null;
  }
}

function calendarChoices() {
  if (!cloudSession) return [];
  const hasCloudPlanner = cloudCalendars.some((calendar) => calendar.ownerId === cloudSession.user.id);
  return hasCloudPlanner
    ? cloudCalendars
    : [{ ownerId: cloudSession.user.id, role: "local" }, ...cloudCalendars];
}

function save() {
  localSave();
  if (cloudSyncEnabled && canEdit() && cloudSession && navigator.onLine) queueCloudSave();
  renderStatus();
}

function showToast(message) {
  toastElement.textContent = message;
  toastElement.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastElement.classList.remove("is-visible"), 3600);
}

function configured() {
  return /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(String(config.supabaseUrl || "")) &&
    String(config.supabaseAnonKey || "").length > 20 &&
    !String(config.supabaseAnonKey).includes("YOUR-SUPABASE");
}

async function getClient() {
  if (!configured()) throw new Error("Supabase is not configured. Edit config.js with your project's URL and public anon key.");
  if (cloudClient) return cloudClient;
  try {
    const sdk = await import("https://esm.sh/@supabase/supabase-js@2?bundle");
    cloudClient = sdk.createClient(config.supabaseUrl, config.supabaseAnonKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    });
    cloudClient.auth.onAuthStateChange((_event, session) => {
      setTimeout(() => handleSessionChange(session), 0);
    });
    return cloudClient;
  } catch (error) {
    cloudState = "error";
    cloudMessage = "The Supabase client could not load. Check the connection, then retry.";
    renderStatus();
    throw new Error(`${cloudMessage} ${error && error.message ? error.message : ""}`.trim());
  }
}

function queueCloudSave() {
  clearTimeout(cloudTimer);
  cloudState = "saving";
  cloudMessage = "Saving changes to your private cloud calendar…";
  renderStatus();
  cloudTimer = setTimeout(() => syncCurrentState(), 900);
}

async function syncCurrentState() {
  if (!cloudSyncEnabled || !cloudSession || !activeOwnerId || !canEdit()) return;
  if (!navigator.onLine) {
    cloudState = "offline";
    cloudMessage = "Saved on this device. Cloud sync will resume when you reconnect.";
    renderStatus();
    return;
  }
  try {
    const client = await getClient();
    const result = activeOwnerId === cloudSession.user.id
      ? await client.from("planner_data").upsert(
        { owner_id: activeOwnerId, state: state },
        { onConflict: "owner_id" }
      )
      : await client.from("planner_data").update({ state: state }).eq("owner_id", activeOwnerId);
    if (result.error) throw result.error;
    cloudState = "synced";
    cloudMessage = "Changes are saved on this device and in your private cloud calendar.";
  } catch (error) {
    console.error("Cloud save failed.", error);
    cloudState = "error";
    cloudMessage = error.message || "Cloud save failed. Your local copy is unchanged.";
  }
  renderStatus();
}

async function refreshCloud(preferredOwnerId = "") {
  if (!cloudSession) return;
  cloudState = "loading";
  cloudMessage = "Loading calendars you can access…";
  render();
  try {
    const client = await getClient();
    const [dataResult, memberResult] = await Promise.all([
      client.from("planner_data").select("owner_id,state,updated_at").order("updated_at", { ascending: false }),
      client.from("calendar_members").select("owner_id,role").eq("user_id", cloudSession.user.id)
    ]);
    if (dataResult.error) throw dataResult.error;
    if (memberResult.error) throw memberResult.error;
    const roles = new Map((memberResult.data || []).map((member) => [member.owner_id, member.role]));
    cloudCalendars = (dataResult.data || []).map((row) => ({
      ownerId: row.owner_id,
      state: normalizeState(row.state),
      role: row.owner_id === cloudSession.user.id ? "owner" : roles.get(row.owner_id) || "viewer",
      updatedAt: row.updated_at
    }));
    let chosen = cloudCalendars.find((calendar) => calendar.ownerId === preferredOwnerId) ||
      cloudCalendars.find((calendar) => calendar.ownerId === activeOwnerId) ||
      cloudCalendars.find((calendar) => calendar.ownerId === cloudSession.user.id);
    if (chosen) {
      activeOwnerId = chosen.ownerId;
      activeRole = chosen.role;
      state = normalizeState(chosen.state);
      cloudSyncEnabled = chosen.role !== "viewer";
      localSave();
      cloudState = "synced";
      cloudMessage = chosen.role === "viewer"
        ? "Viewing a shared calendar. Changes are disabled."
        : "Calendar loaded from your private cloud.";
    } else {
      activeOwnerId = cloudSession.user.id;
      activeRole = "owner";
      state = readAccountLocal(cloudSession.user.id, cloudSession.user.id) || state;
      cloudSyncEnabled = false;
      cloudState = "local";
      cloudMessage = "This is your local planner. Choose Sync local planner to cloud to upload it.";
    }
    await loadIncomingShares();
    render();
  } catch (error) {
    console.error("Could not load cloud calendars.", error);
    cloudState = "error";
    cloudMessage = `${error.message || "Cloud calendar load failed."} Your device copy is still available.`;
    render();
    showToast("Cloud calendar could not be loaded. Your local planner is unchanged.");
  }
}

async function loadIncomingShares() {
  if (!cloudSession) {
    incomingShares = [];
    return;
  }
  const client = await getClient();
  const result = await client.from("shared_invites")
    .select("id,owner_id,scope,payload,role,created_at")
    .eq("recipient_user_id", cloudSession.user.id)
    .eq("scope", "items")
    .is("revoked_at", null)
    .order("created_at", { ascending: false });
  if (result.error) throw result.error;
  incomingShares = result.data || [];
}

async function handleSessionChange(session) {
  cloudSession = session;
  accountError = "";
  if (session) {
    accountEmail = "";
    emailConfirmationPending = false;
    accountNotice = "";
    try {
      const localKey = `${STORAGE_KEY}:${session.user.id}:${session.user.id}`;
      if (localStorage.getItem(localKey) === null) localStorage.setItem(localKey, JSON.stringify(state));
    } catch (error) {
      console.error("Could not preserve a local planner copy for this account.", error);
      showToast("Your local planner could not be copied to this account's device-only draft.");
    }
    managedLinks = loadManagedLinks(session.user.id);
    await refreshCloud();
    if (pendingInviteToken) await acceptPendingInvite();
  } else {
    cloudCalendars = [];
    incomingShares = [];
    cloudSyncEnabled = false;
    activeRole = "owner";
    activeOwnerId = "";
    managedLinks = {};
    state = loadLocalState();
    shareAssets = { invites: [], publicLinks: [] };
    cloudState = configured() ? "local" : "unconfigured";
    cloudMessage = configured()
      ? pendingInviteToken
        ? "Invitation link detected. Sign in with the invited, verified email address to accept it."
        : "Your planner is saved on this device. Sign in to enable cloud sync and sharing."
      : "Optional cloud sync and sharing need setup.";
    render();
  }
}

async function initializeCloud() {
  if (!configured()) {
    cloudState = "unconfigured";
    cloudMessage = "Optional cloud sync and sharing need setup.";
    renderStatus();
    if (publicShareToken) loadPublicShare();
    return;
  }
  if (!navigator.onLine) {
    cloudState = "offline";
    cloudMessage = "Offline. Your planner is available on this device; cloud features need a connection.";
    renderStatus();
    if (publicShareToken) {
      publicShareState = { status: "error", data: null, error: "Reconnect to open this read-only share." };
      render();
    }
    return;
  }
  try {
    const client = await getClient();
    const result = await client.auth.getSession();
    if (result.error) throw result.error;
    await handleSessionChange(result.data.session);
    if (publicShareToken) await loadPublicShare();
  } catch (error) {
    console.error("Cloud startup failed.", error);
    cloudState = "error";
    cloudMessage = error.message || "Cloud services could not start. Local planning remains available.";
    renderStatus();
    if (publicShareToken) {
      publicShareState = { status: "error", data: null, error: cloudMessage };
      render();
    }
  }
}

async function loadPublicShare() {
  publicShareState = { status: "loading", data: null, error: "" };
  render();
  try {
    const client = await getClient();
    const result = await client.rpc("get_public_share", { p_share_token_hash: await hashToken(publicShareToken) });
    if (result.error) throw result.error;
    if (!result.data) throw new Error("This public link has been revoked or does not exist.");
    publicShareState = { status: "ready", data: result.data, error: "" };
  } catch (error) {
    publicShareState = { status: "error", data: null, error: error.message || "Could not open this public link." };
  }
  render();
}

async function acceptPendingInvite() {
  if (!pendingInviteToken || !cloudSession) return;
  try {
    const client = await getClient();
    const result = await client.rpc("accept_planner_invite", { p_invite_token_hash: await hashToken(pendingInviteToken) });
    if (result.error) throw result.error;
    const invite = result.data;
    pendingInviteToken = "";
    const url = new URL(location.href);
    url.searchParams.delete("invite");
    history.replaceState(null, "", url);
    if (invite && invite.scope === "calendar") {
      await refreshCloud(invite.owner_id);
      showToast("Invitation accepted. The shared calendar is ready.");
    } else {
      await loadIncomingShares();
      render();
      showToast("Invitation accepted. The selected items are available below.");
    }
    accountNotice = "";
  } catch (error) {
    accountError = error.message || "This invitation could not be accepted.";
    renderAccountDialog();
    showToast("Invitation was not accepted. Check the email address and try again.");
  }
}

function renderStatus() {
  const statusText = {
    local: "On this device",
    unconfigured: "Local-only",
    loading: "Loading cloud",
    saving: "Saving",
    synced: "Cloud synced",
    offline: "Offline",
    error: "Cloud issue"
  }[cloudState] || "On this device";
  const status = document.getElementById("cloud-status");
  if (!status) return;
  status.innerHTML = `<span class="status-label"><span class="status-dot" aria-hidden="true"></span><strong>${escapeHtml(statusText)}</strong></span><span>${escapeHtml(cloudMessage)}</span>`;
}

function calendarPicker() {
  const choices = calendarChoices();
  if (choices.length < 2) return "";
  return `<label class="sr-only" for="calendar-picker">Choose a calendar</label>
    <select id="calendar-picker" class="select calendar-picker" aria-label="Choose a calendar">
      ${choices.map((calendar) => `<option value="${escapeHtml(calendar.ownerId)}" ${calendar.ownerId === activeOwnerId ? "selected" : ""}>${calendar.role === "local" ? "My local planner (not synced)" : calendar.role === "owner" ? "My cloud calendar" : `Shared calendar (${escapeHtml(calendar.role)})`}</option>`).join("")}
    </select>`;
}

function renderHeader() {
  const date = state.currentDate;
  const heading = state.pageMode === "year"
    ? `${date.slice(0, 4)} planning`
    : state.pageMode === "month"
      ? formatDate(`${date.slice(0, 7)}-01`, { month: "long", year: "numeric" })
      : state.pageMode === "week"
        ? `Week of ${formatDate(mondayOf(date), { month: "short", day: "numeric" })}`
        : formatDate(date, { weekday: "long", month: "long", day: "numeric" });
  const modes = ["day", "week", "month", "year"];
  return `<header class="app-header">
    <div class="header-inner">
      <a class="brand" href="./" aria-label="The Principled Planner home">
        <img class="brand-mark" src="./assets/icon.svg" alt="">
        <span><span class="brand-name">The Principled Planner</span><span class="brand-caption">Plan with your principles in view</span></span>
      </a>
      <div class="header-actions">
        <button class="button button-quiet" data-action="open-account" type="button">Account</button>
        <button class="button button-quiet" data-action="open-share" type="button">Share</button>
      </div>
    </div>
  </header>
  <div class="page-wrap">
    <p class="planner-intro">Start with today in a day planner guided by your principles. Optional: longer-range views, Decision Check (local heuristic or cited web research when configured), archive, sync, and sharing.</p>
    <div class="datebar">
      <div><h1 class="date-title">${escapeHtml(heading)}</h1><div class="date-subtitle">${escapeHtml(date)} ${cloudSession ? `· ${activeOwnerId === cloudSession.user.id && !cloudCalendars.some((calendar) => calendar.ownerId === activeOwnerId) ? "My local planner" : activeRole === "owner" ? "My cloud calendar" : `Shared · ${activeRole}`}` : "· Private on this device"}</div></div>
      <div class="date-nav" aria-label="Date navigation">
        <button class="button small-button" type="button" data-action="step" data-step="-1" aria-label="Previous ${escapeHtml(state.pageMode)}">←</button>
        <button class="button small-button" type="button" data-action="today">Today</button>
        <button class="button small-button" type="button" data-action="step" data-step="1" aria-label="Next ${escapeHtml(state.pageMode)}">→</button>
      </div>
      <nav class="view-switcher" aria-label="Calendar view">
        ${modes.map((mode) => `<button class="mode-button" type="button" data-action="mode" data-mode="${mode}" aria-pressed="${state.pageMode === mode}">${mode[0].toUpperCase()}${mode.slice(1)}</button>`).join("")}
      </nav>
    </div>
    <div class="status-row" id="cloud-status" role="status" aria-live="polite"></div>
    <div class="status-actions">
      <span>${cloudSession ? `Signed in as ${escapeHtml(cloudSession.user.email || "account")}` : "Local planner data stays in this browser"}</span>
      ${calendarPicker()}
    </div>`;
}

function mondayOf(iso) {
  const date = new Date(`${iso}T12:00:00Z`);
  const day = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - day);
  return date.toISOString().slice(0, 10);
}

function pageCounts(iso) {
  const page = state.pages[iso];
  if (!page) return { blocks: 0, tasks: 0, checks: 0 };
  return {
    blocks: Object.values(page.blocks || {}).filter((value) => String(value).trim()).length,
    tasks: (page.todos || []).length,
    checks: page.checkPane && Array.isArray(page.checkPane.loggedChecks) ? page.checkPane.loggedChecks.length : 0
  };
}

function renderOverview() {
  const date = state.currentDate;
  let dates = [];
  let columns = "calendar-overview";
  let label = "";
  if (state.pageMode === "week") {
    const monday = mondayOf(date);
    dates = Array.from({ length: 7 }, (_, index) => shiftDate(monday, index));
    columns += " week-overview";
    label = "Weekly overview";
  } else if (state.pageMode === "month") {
    const first = `${date.slice(0, 7)}-01`;
    const offset = (new Date(`${first}T12:00:00Z`).getUTCDay() + 6) % 7;
    const start = shiftDate(first, -offset);
    dates = Array.from({ length: 42 }, (_, index) => shiftDate(start, index));
    columns += " month-overview";
    label = "Monthly overview";
  }
  if (!dates.length) return "";
  return `<section class="panel">
    <div class="section-heading"><h2>${label}</h2><p>Select a date to open its plan</p></div>
    <div class="weekday-labels" aria-hidden="true">${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((day) => `<span>${day}</span>`).join("")}</div>
    <div class="${columns}">${dates.map((iso) => {
      const counts = pageCounts(iso);
      const sameMonth = iso.slice(0, 7) === date.slice(0, 7);
      return `<button class="calendar-cell ${sameMonth ? "" : "is-other"}" type="button" data-action="jump-date" data-date="${iso}" aria-current="${iso === date ? "date" : "false"}">
        <strong>${state.pageMode === "week" ? escapeHtml(formatDate(iso, { weekday: "short", day: "numeric" })) : Number(iso.slice(8, 10))}</strong>
        <span>${counts.blocks} events · ${counts.tasks} tasks · ${counts.checks} checks</span>
      </button>`;
    }).join("")}</div>
  </section>`;
}

function renderYearOverview() {
  const year = Number(state.currentDate.slice(0, 4));
  const months = Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, "0")}-01`);
  return `<section class="panel">
    <div class="section-heading"><h2>Year at a glance</h2><p>Choose a month to open its calendar</p></div>
    <div class="calendar-overview year-overview">${months.map((iso) => {
      const count = Object.keys(state.pages).filter((key) => key.startsWith(iso.slice(0, 7))).length;
      return `<button class="calendar-cell" type="button" data-action="jump-date" data-date="${iso}">
        <strong>${escapeHtml(formatDate(iso, { month: "long" }))}</strong><span>${count} planned ${count === 1 ? "day" : "days"}</span>
      </button>`;
    }).join("")}</div>
  </section>`;
}

function renderSchedule(page) {
  const readonly = canEdit() ? "" : "readonly";
  return `<section class="panel">
    <div class="section-heading"><h2>Plan for ${escapeHtml(formatDate(state.currentDate, { month: "short", day: "numeric" }))}</h2><p>Time blocks</p></div>
    <div class="schedule-sheet">
      <div class="sheet-head"><strong>Time-block schedule</strong><span>${escapeHtml(state.currentDate)}</span></div>
      ${HOURS.map((hour) => `<label class="time-row">
        <span class="time-label">${hour}</span>
        <input class="sheet-input" data-hour="${hour}" type="text" maxlength="500" value="${escapeHtml(page.blocks[hour] || "")}" placeholder="Add a focus or event" aria-label="${hour} schedule entry" ${readonly}>
      </label>`).join("")}
    </div>
  </section>`;
}

function renderTasks(page) {
  const disabled = canEdit() ? "" : "disabled";
  return `<section class="panel">
    <div class="section-heading"><h2>Tasks</h2><p>${page.todos.length} on this day</p></div>
    ${page.todos.length ? `<ul class="task-list">${page.todos.map((task) => `<li class="task-row ${task.done ? "is-done" : ""}">
      <input type="checkbox" data-action="toggle-task" data-task-id="${escapeHtml(task.id)}" ${task.done ? "checked" : ""} ${disabled} aria-label="${task.done ? "Mark incomplete" : "Mark complete"}: ${escapeHtml(task.text)}">
      <span class="task-text">${escapeHtml(task.text)}</span>
      <button class="icon-button small-button" type="button" data-action="remove-task" data-task-id="${escapeHtml(task.id)}" aria-label="Remove task" ${disabled}>×</button>
    </li>`).join("")}</ul>` : `<p class="empty-state">No tasks yet. Add one small next step.</p>`}
    <form class="inline-form" id="todo-form">
      <input class="field" id="todo-input" type="text" maxlength="500" placeholder="Add a task…" ${disabled} aria-label="New task">
      <button class="button button-primary" type="submit" ${disabled}>Add</button>
    </form>
  </section>`;
}

function renderNotes(page) {
  return `<section class="panel">
    <div class="section-heading"><h2>Notes</h2><span class="notes-count">${page.notes.length}/12000</span></div>
    <textarea class="textarea" data-notes maxlength="12000" placeholder="Capture context, ideas, or the thing you want to remember." ${canEdit() ? "" : "readonly"}>${escapeHtml(page.notes)}</textarea>
  </section>`;
}

function renderGoals() {
  const year = Number(state.currentDate.slice(0, 4));
  const disabled = canEdit() ? "" : "disabled";
  return `<section class="panel">
    <div class="section-heading"><h2>Long-range anchors</h2><p>Plans connected to ${year}</p></div>
    <div class="segmented" aria-label="Planning horizon">
      ${[1, 3, 5].map((horizon) => `<button type="button" data-action="horizon" data-horizon="${horizon}" aria-pressed="${state.horizonYears === horizon}">${horizon} year${horizon === 1 ? "" : "s"}</button>`).join("")}
    </div>
    <form class="form-stack" id="plan-form">
      <div class="field-group"><label class="label" for="plan-pillar">Area</label><input class="field" id="plan-pillar" type="text" maxlength="120" placeholder="e.g. Community, home, work" ${disabled}></div>
      <div class="field-group"><label class="label" for="plan-goal">Long-range goal</label><input class="field" id="plan-goal" type="text" maxlength="500" placeholder="A meaningful direction to keep in view" ${disabled}></div>
      <button class="button button-primary" type="submit" ${disabled}>Add anchor</button>
    </form>
    ${state.multiYearPlans.length ? `<div class="check-list">${state.multiYearPlans.map((plan) => `<article class="check-item">
      <div class="check-item-head"><span>${escapeHtml(plan.year)} · ${escapeHtml(plan.horizon)}y · ${escapeHtml(plan.pillar)}</span><button class="text-button" type="button" data-action="remove-goal" data-goal-id="${escapeHtml(plan.id)}" ${disabled}>Remove</button></div>
      <p>${escapeHtml(plan.goal)}</p>
    </article>`).join("")}</div>` : `<p class="empty-state">Your longer horizon starts with one direction, not a perfect plan.</p>`}
  </section>`;
}

function getPrinciple(iso) {
  const day = Math.abs(new Date(`${iso}T12:00:00Z`).getUTCDate());
  return PRINCIPLES[day % PRINCIPLES.length];
}

function renderDecisionCheck(page) {
  const check = page.checkPane;
  const disabled = canEdit() ? "" : "disabled";
  const pendingDisabled = !canEdit() || researchPending;
  const readonly = pendingDisabled ? "readonly" : "";
  const inputDisabled = pendingDisabled ? "disabled" : "";
  const selectedResearch = check.requestMode === "research";
  const researchUnavailable = !configured() || !cloudSession || !navigator.onLine;
  const researchMessage = !selectedResearch
    ? "Local heuristic stays on this device and does not search the web."
    : !configured()
      ? "Live research needs a configured Supabase project and a deployed Decision Check function."
      : !cloudSession
        ? "Sign in to a configured Supabase account to request live research."
        : !navigator.onLine
          ? "Reconnect to request live research. The local heuristic remains available offline."
          : "The subject, optional reference, selected lens, fixed principles, and request time are sent to Perplexity—not the planner or photos. Provider retention may apply; do not enter sensitive personal data.";
  const review = check;
  const readoutPrefix = "active-source";
  return `<section class="panel" id="decision-check">
    <div class="section-heading"><div><h2 class="panel-title">Decision Check</h2><p class="panel-subtitle">Local heuristic by default; optional cited web research when configured.</p></div><button class="text-button" type="button" data-action="toggle-about">${archiveAboutOpen ? "Hide details" : "How it works"}</button></div>
    ${archiveAboutOpen ? `<div class="notice">Local mode uses transparent keyword heuristics and does not search the web. Optional live mode sends the subject, reference, selected lens, fixed principles, and request time to the configured research provider, and returns an AI-generated summary with citations. Search can lag or miss context; verify sources. Neither mode is a factual guarantee.</div>` : ""}
    <div class="segmented" aria-label="Decision Check lens">
      <button type="button" data-action="check-tab" data-tab="product" aria-pressed="${check.tab === "product"}">Company / product</button>
      <button type="button" data-action="check-tab" data-tab="policy" aria-pressed="${check.tab === "policy"}">Person / policy</button>
    </div>
    <form class="check-form" id="check-form">
      <div class="field-group"><label class="label" for="check-mode">Review mode</label><select class="select" id="check-mode" ${pendingDisabled ? "disabled" : ""}><option value="local" ${check.requestMode === "local" ? "selected" : ""}>Local heuristic · offline</option><option value="research" ${selectedResearch ? "selected" : ""}>Live web research · cited sources</option></select></div>
      <input class="field" data-check-subject maxlength="300" type="text" value="${escapeHtml(check.subject)}" placeholder="${check.tab === "policy" ? "Person, bill, or event…" : "Company, product, model, or URL…"}" ${readonly} ${inputDisabled} aria-label="Decision subject">
      <input class="field" data-check-scan maxlength="300" type="text" value="${escapeHtml(check.scanValue)}" placeholder="Barcode, QR, or reference (optional)" ${readonly} ${inputDisabled} aria-label="Barcode or reference">
      <div class="photo-row">
        <label class="button small-button" for="photo-input">${attachedPhotoName ? "Choose another photo" : "Attach photo (device only)"}</label>
        <input id="photo-input" type="file" accept="image/*" capture="environment" hidden ${pendingDisabled ? "disabled" : ""}>
        ${attachedPhotoName ? `<span>${escapeHtml(attachedPhotoName)} · not uploaded</span><button class="text-button" type="button" data-action="remove-photo" ${pendingDisabled ? "disabled" : ""}>Remove</button>` : ""}
      </div>
      <div class="notice${selectedResearch && researchUnavailable ? " notice-warning" : ""}" role="status" aria-live="polite">${researchPending ? "Searching the web for cited sources…" : escapeHtml(researchMessage)}</div>
      ${researchError ? `<div class="notice notice-warning" role="alert">${escapeHtml(researchError)}</div>` : ""}
      <div class="check-actions">
        <button class="button button-primary" type="submit" ${pendingDisabled || (selectedResearch && researchUnavailable) ? "disabled" : ""}>${researchPending ? "Researching…" : selectedResearch ? "Research with sources" : "Check locally"}</button>
        <button class="button" type="button" data-action="log-check" ${disabled || researchPending ? "disabled" : ""}>Save to archive</button>
      </div>
    </form>
    <div class="verdict-box">
      <div class="verdict-top"><span class="eyebrow">${isResearchReview(review) ? "AI-assisted sourced review" : "Local heuristic"}</span><span class="verdict-tag" data-verdict="${escapeHtml(check.verdict)}">${escapeHtml(check.verdict)}</span></div>
      ${check.reviewSubject ? `<p class="review-subject">Review for: ${escapeHtml(check.reviewSubject)}</p>` : ""}
      ${check.overrideMode ? `<label class="label" for="verdict-select">Set your own verdict</label><select class="select" id="verdict-select">${["Awaiting Review", "Aligned", "Mixed / Watch", "Extractive"].map((verdict) => `<option value="${verdict}" ${check.verdict === verdict ? "selected" : ""}>${verdict}</option>`).join("")}</select>` : ""}
      <p class="verdict-copy">${renderCitedText(check.readout, check.sources, readoutPrefix)}</p>
      ${renderReviewProvenance(review, readoutPrefix, isResearchReview(review))}
      ${isResearchReview(review) ? `<p class="disclaimer">AI-generated summary; verify citations and primary sources before relying on it.</p>` : `<p class="disclaimer">A heuristic prompt, not a factual finding. Verify ownership, labor disclosures, repairability, and primary sources yourself.</p>`}
      <button class="text-button" type="button" data-action="toggle-verdict" ${disabled}>${check.overrideMode ? "Finish editing verdict" : "Override verdict"}</button>
    </div>
    <div class="section-heading section-top-space"><h3>Saved checks · ${check.loggedChecks.length}</h3><button class="text-button" type="button" data-action="open-archive">Full archive</button></div>
    ${check.loggedChecks.length ? `<div class="check-list">${check.loggedChecks.slice(0, 4).map((item, index) => {
    const prefix = `saved-${index}`;
    return `<article class="check-item">
      <div class="check-item-head"><span>${escapeHtml(item.subject)}</span><span class="verdict-tag" data-verdict="${escapeHtml(item.verdict)}">${escapeHtml(item.verdict)}</span></div>
      <p class="review-origin">${escapeHtml(reviewModeLabel(item))}</p>
      ${item.notes ? `<p>${renderCitedText(item.notes, item.sources, prefix)}</p>` : ""}
      ${renderReviewProvenance(item, prefix)}
    </article>`;
  }).join("")}</div>` : `<p class="empty-state">Saved checks will appear here, connected to this date.</p>`}
    <div class="dialog-actions">
      <button class="button small-button" type="button" data-action="report-download">Download report</button>
      <button class="button small-button" type="button" data-action="report-email">Prepare email draft</button>
    </div>
  </section>`;
}

function renderArchiveDialog() {
  const groups = Object.keys(state.pages).sort().reverse().map((date) => ({
    date,
    items: (state.pages[date].checkPane.loggedChecks || []).filter((item) => {
      const text = `${date} ${item.subject} ${item.verdict} ${item.notes}`.toLowerCase();
      return (!archiveSearch || text.includes(archiveSearch.toLowerCase())) && (!archiveDate || date === archiveDate);
    })
  })).filter((group) => group.items.length);
  const dates = Object.keys(state.pages).filter((date) => state.pages[date].checkPane.loggedChecks.length).sort().reverse();
  archiveDialog.innerHTML = `<div class="dialog-head"><div><h2 id="archive-dialog-title">Decision Check archive</h2><p>Search saved reviews and open their original planning date.</p></div><button class="icon-button" type="button" data-action="close-archive" aria-label="Close archive">×</button></div>
    <div class="dialog-body">
      <div class="inline-form"><input class="field" data-archive-search placeholder="Search subject, verdict, notes, or date" value="${escapeHtml(archiveSearch)}"><select class="select" data-archive-date><option value="">All dates</option>${dates.map((date) => `<option value="${date}" ${date === archiveDate ? "selected" : ""}>${escapeHtml(formatDate(date))}</option>`).join("")}</select></div>
      ${groups.length ? groups.map((group) => `<section class="panel"><div class="section-heading"><h3>${escapeHtml(formatDate(group.date))}</h3><button class="text-button" type="button" data-action="jump-date" data-date="${group.date}">Open day</button></div>${group.items.map((item, index) => {
    const prefix = `archive-${group.date}-${index}`;
    return `<article class="check-item"><div class="check-item-head"><span>${escapeHtml(item.subject)}</span><span>${escapeHtml(item.verdict)}</span></div><p>${renderCitedText(item.notes || "No notes saved.", item.sources, prefix)}</p>${renderReviewProvenance(item, prefix)}</article>`;
  }).join("")}</section>`).join("") : `<p class="empty-state">No saved checks match these filters.</p>`}
    </div>`;
}

async function resendConfirmationEmail() {
  const emailInput = accountDialog.querySelector("#account-email");
  const email = String(emailInput ? emailInput.value : accountEmail).trim();
  accountEmail = email;
  accountError = "";
  accountNotice = "";
  if (!email) {
    accountError = "Enter your email address before requesting another confirmation email.";
    renderAccountDialog();
    const field = accountDialog.querySelector("#account-email");
    if (field) field.focus();
    return;
  }

  const restoreFocus = accountDialog.contains(document.activeElement);
  confirmationSending = true;
  renderAccountDialog();
  const pendingButton = accountDialog.querySelector('[data-action="resend-confirmation"]');
  if (restoreFocus && pendingButton) pendingButton.focus();
  try {
    const client = await getClient();
    const result = await resendSignupConfirmation(client, email, location.href);
    if (result.error) {
      accountError = formatConfirmationResendError(result.error);
    } else {
      emailConfirmationPending = true;
      accountNotice = `A confirmation email was sent to ${email}. Click the newest link in that email to confirm your address; older links may no longer work.`;
    }
  } catch (error) {
    accountError = formatConfirmationResendError(error);
  } finally {
    confirmationSending = false;
    renderAccountDialog();
    if (restoreFocus) {
      const resendButton = accountDialog.querySelector('[data-action="resend-confirmation"]');
      if (resendButton) resendButton.focus();
    }
  }
}

function renderAccountDialog() {
  const isConfigured = configured();
  accountDialog.innerHTML = `<div class="dialog-head"><div><h2 id="account-dialog-title">Account & cloud</h2><p>${cloudSession ? `Signed in as ${escapeHtml(cloudSession.user.email || "account")}` : "Your planner works without an account. Cloud sync is optional."}</p></div><button class="icon-button" type="button" data-action="close-account" aria-label="Close account settings">×</button></div>
    <div class="dialog-body">
      ${!isConfigured ? `<div class="notice notice-warning">Cloud features are disabled until you configure the Supabase project URL and public anon key in <code>config.js</code>, then apply the SQL migration. This app never needs a service-role key.</div>` : ""}
      ${accountError ? `<div class="notice notice-warning" role="alert">${escapeHtml(accountError)}</div>` : ""}
      ${accountNotice ? `<div class="notice" role="status">${escapeHtml(accountNotice)}</div>` : ""}
      ${cloudSession ? `<div class="notice">${escapeHtml(cloudMessage)}</div>
        ${calendarChoices().length > 1 ? `<div class="field-group"><label class="label" for="account-calendar-picker">Available calendars</label><select class="select" id="account-calendar-picker">${calendarChoices().map((calendar) => `<option value="${escapeHtml(calendar.ownerId)}" ${calendar.ownerId === activeOwnerId ? "selected" : ""}>${calendar.role === "local" ? "My local planner (not synced)" : calendar.role === "owner" ? "My cloud calendar" : `Shared calendar (${escapeHtml(calendar.role)})`}</option>`).join("")}</select></div>` : ""}
        ${!cloudSyncEnabled && activeRole === "owner" ? `<button class="button button-primary" type="button" data-action="sync-local">Sync local planner to cloud</button>` : ""}
        <div class="dialog-actions"><button class="button" type="button" data-action="refresh-cloud">Refresh calendars</button><button class="button button-danger" type="button" data-action="signout">Sign out</button></div>
      ` : `<form class="form-stack" id="account-form" data-auth-mode="${accountMode}">
        <div class="field-group"><label class="label" for="account-email">Email</label><input class="field" id="account-email" name="email" type="email" autocomplete="email" value="${escapeHtml(accountEmail)}" required ${isConfigured ? "" : "disabled"}></div>
        <div class="field-group"><label class="label" for="account-password">Password</label><input class="field" id="account-password" name="password" type="password" autocomplete="${accountMode === "signup" ? "new-password" : "current-password"}" minlength="8" required ${isConfigured ? "" : "disabled"}></div>
        <button class="button button-primary" type="submit" ${isConfigured ? "" : "disabled"}>${accountMode === "signup" ? "Create account" : "Sign in"}</button>
        <button class="text-button" type="button" data-action="toggle-auth">${accountMode === "signup" ? "I already have an account" : "Create a new account"}</button>
      </form>`}
      ${!cloudSession && emailConfirmationPending ? `<div class="field-group">
        <button class="button button-quiet" type="button" data-action="resend-confirmation" aria-describedby="resend-confirmation-help" aria-busy="${confirmationSending}" ${isConfigured && !confirmationSending ? "" : "disabled"}>${confirmationSending ? "Sending confirmation email…" : "Resend confirmation email"}</button>
        <p class="disclaimer" id="resend-confirmation-help">A fresh link will be sent to the email address above. Click the newest link; older links may no longer work.</p>
      </div>` : ""}
      <div class="dialog-actions"><button class="button small-button" type="button" data-action="export-backup">Export backup</button><button class="button small-button" type="button" data-action="import-backup">Import backup</button><button class="button small-button" type="button" data-action="install-app" id="install-button" ${installPrompt ? "" : "hidden"}>Install app</button></div>
      <p class="disclaimer">Passwords are handled by Supabase Auth. The public anon key is not a service-role secret; private access is enforced by database policies.</p>
      <p class="disclaimer">Install on iPhone/iPad: use Safari's Share menu, then Add to Home Screen. On Android, use the browser menu or the Install app button when offered.</p>
    </div>`;
}

function allShareItems() {
  const items = [];
  Object.keys(state.pages).sort().reverse().forEach((date) => {
    const page = state.pages[date];
    Object.entries(page.blocks).forEach(([time, title]) => {
      if (title.trim()) items.push({ kind: "event", date, time, title: title.trim(), detail: "" });
    });
    page.todos.forEach((task) => items.push({
      kind: "task", date, title: task.text, detail: task.done ? "Completed" : "Not completed", done: task.done
    }));
    page.checkPane.loggedChecks.forEach((check) => items.push({
      kind: "decision_check", date, title: check.subject, detail: check.notes, verdict: check.verdict,
      reviewMode: check.reviewMode, retrievedAt: check.retrievedAt, sources: check.sources
    }));
  });
  return items;
}

function linkManagerRows() {
  const inviteRows = shareAssets.invites.map((invite) => {
    const local = managedLinks[invite.id] || {};
    return `<div class="link-row"><div class="link-meta"><strong>${escapeHtml(invite.target_email)} · ${escapeHtml(invite.scope)} · ${escapeHtml(invite.role)}</strong><span>${invite.revoked_at ? "Revoked" : "Invite"}${local.url ? " · link saved on this device" : " · raw link is not available on this device"}</span></div><div class="dialog-actions">${local.url && !invite.revoked_at ? `<button class="button small-button" type="button" data-action="copy-link" data-url="${escapeHtml(local.url)}">Copy</button>` : ""}${!invite.revoked_at ? `<button class="button button-danger small-button" type="button" data-action="revoke-invite" data-id="${escapeHtml(invite.id)}">Revoke</button>` : ""}</div></div>`;
  }).join("");
  const publicRows = shareAssets.publicLinks.map((link) => {
    const local = managedLinks[link.id] || {};
    return `<div class="link-row"><div class="link-meta"><strong>${escapeHtml(link.title || "Selected items")}</strong><span>${link.revoked_at ? "Revoked" : "Public read-only link"}${local.url ? " · link saved on this device" : " · raw link is not available on this device"}</span></div><div class="dialog-actions">${local.url && !link.revoked_at ? `<button class="button small-button" type="button" data-action="copy-link" data-url="${escapeHtml(local.url)}">Copy</button>` : ""}${!link.revoked_at ? `<button class="button button-danger small-button" type="button" data-action="revoke-public" data-id="${escapeHtml(link.id)}">Revoke</button>` : ""}</div></div>`;
  }).join("");
  return `${shareError ? `<p class="notice notice-warning">${escapeHtml(shareError)}</p>` : ""}<section><div class="section-heading"><h3>Your invitations</h3></div>${inviteRows || `<p class="empty-state">No active invitations on this calendar yet.</p>`}</section><section><div class="section-heading"><h3>Public links</h3></div>${publicRows || `<p class="empty-state">No public links created on this calendar yet.</p>`}</section>`;
}

function renderShareDialog() {
  const items = allShareItems();
  const isReady = Boolean(cloudSession && configured() && activeRole !== "viewer");
  const selectedCount = selectedShareIndexes.size;
  shareDialog.innerHTML = `<div class="dialog-head"><div><h2 id="share-dialog-title">Share a calendar or selected items</h2><p>Only invited emails or the exact items chosen below can see shared content.</p></div><button class="icon-button" type="button" data-action="close-share" aria-label="Close sharing">×</button></div>
    <div class="dialog-body">
      ${!isReady ? `<div class="notice notice-warning">${cloudSession ? "This shared calendar is read-only for your account." : "Sign in to a configured Supabase project to create invitations and public links. Local planning remains available."}</div>` : ""}
      ${isReady && activeRole === "owner" && !cloudCalendars.some((calendar) => calendar.ownerId === activeOwnerId) ? `<div class="notice">Creating a full-calendar invitation uploads this calendar to your Supabase project. Local editing alone stays on this device.</div>` : ""}
      <section>
        <div class="section-heading"><h3>Choose items to share</h3><p>${selectedCount} selected</p></div>
        ${items.length ? `<div class="share-list">${items.map((item, index) => {
    const details = item.kind === "decision_check"
      ? `${reviewModeLabel(item)}${item.detail ? ` · ${item.detail}` : ""}`
      : item.detail || "";
    return `<label class="share-choice"><input type="checkbox" data-share-index="${index}" ${selectedShareIndexes.has(index) ? "checked" : ""} ${isReady ? "" : "disabled"}><span><strong>${escapeHtml(item.kind.replace("_", " "))} · ${escapeHtml(item.title)}</strong><small>${escapeHtml(item.date)}${item.time ? ` · ${escapeHtml(item.time)}` : ""}${details ? ` · ${escapeHtml(details)}` : ""}</small></span></label>`;
  }).join("")}</div>` : `<p class="empty-state">Add a time-block event, task, or saved Decision Check first.</p>`}
      </section>
      <form class="form-stack" id="invite-form">
        <div class="field-group"><label class="label" for="invite-email">Invitee email</label><input class="field" id="invite-email" name="email" type="email" autocomplete="email" required ${isReady ? "" : "disabled"} placeholder="person@example.com"></div>
        <div class="field-group"><label class="label" for="invite-scope">Access</label><select class="select" id="invite-scope" name="scope" ${isReady ? "" : "disabled"}><option value="calendar_view">View my full calendar</option><option value="calendar_edit">Edit my full calendar</option><option value="items">View selected items only</option></select></div>
        <button class="button button-primary" type="submit" ${isReady ? "" : "disabled"}>Create email-specific invite link</button>
      </form>
      <section>
        <div class="section-heading"><h3>Public, read-only link</h3><p>Anyone with the URL can view it</p></div>
        <button class="button" type="button" data-action="create-public" ${isReady && selectedCount > 0 ? "" : "disabled"}>Create link for ${selectedCount} selected item${selectedCount === 1 ? "" : "s"}</button>
        <p class="disclaimer">Public links contain only selected snapshots and can be revoked. Do not include anything you would not want a link-holder to read.</p>
      </section>
      <div id="share-assets">${linkManagerRows()}</div>
    </div>`;
}

function renderSharedItems() {
  if (!incomingShares.length) return "";
  return `<section class="panel shared-panel"><div class="section-heading"><h2>Shared with you</h2><p>Read-only selected content</p></div>
    ${incomingShares.map((share) => `<div class="shared-content">${(Array.isArray(share.payload) ? share.payload : []).map(renderSharedCard).join("")}</div>`).join("")}</section>`;
}

function renderSharedCard(item, index = 0) {
  const isDecision = item.kind === "decision_check";
  const review = isDecision ? cleanReview(item) : null;
  const prefix = `shared-${index}`;
  return `<article><h2>${escapeHtml(item.title || item.subject || "Shared item")} · ${escapeHtml(item.kind || "item")}</h2><p>${escapeHtml(item.date || "")}${item.time ? ` · ${escapeHtml(item.time)}` : ""}${item.verdict ? ` · ${escapeHtml(item.verdict)}` : ""}</p>${isDecision ? `<p class="review-origin">${escapeHtml(reviewModeLabel(review))}</p>` : ""}${item.detail ? `<p>${isDecision ? renderCitedText(item.detail, review.sources, prefix) : escapeHtml(item.detail)}</p>` : ""}${isDecision ? renderReviewProvenance(review, prefix) : ""}</article>`;
}

function renderPublicPage() {
  const share = publicShareState.data;
  let body = "";
  if (publicShareState.status === "loading") body = `<p class="empty-state">Opening this read-only share…</p>`;
  else if (publicShareState.status === "error") body = `<div class="notice notice-warning">${escapeHtml(publicShareState.error)}</div>`;
  else if (share) body = `<div class="notice">Read-only public view. This page contains only items the owner selected.</div><div class="shared-content">${(Array.isArray(share.content) ? share.content : []).map(renderSharedCard).join("") || `<p class="empty-state">No shared items are available.</p>`}</div>`;
  app.innerHTML = `<main class="public-page"><a class="brand" href="./"><img class="brand-mark" src="./assets/icon.svg" alt=""><span class="brand-name">The Principled Planner</span></a><h1>${escapeHtml(share && share.title || "Shared planner items")}</h1>${body}<p class="footer-note">This read-only link can be revoked by its owner.</p></main>`;
}

function render() {
  if (publicShareToken) {
    renderPublicPage();
    return;
  }
  const existingOptionalTools = app.querySelector("details.optional-tools");
  if (existingOptionalTools) optionalToolsOpen = existingOptionalTools.open;
  const page = getPage();
  const primary = state.pageMode === "year"
    ? `${renderYearOverview()}${renderGoals()}`
    : `${renderOverview()}${renderSchedule(page)}${renderTasks(page)}${renderNotes(page)}`;
  app.innerHTML = `${renderHeader()}
    <main class="workspace">
      <div class="primary-column">${primary}</div>
      <details class="optional-tools"${optionalToolsOpen ? " open" : ""}>
        <summary><strong>Optional tools</strong><span>Decision Check, archive, and daily principle</span></summary>
        <div class="optional-tools-content">
          <aside class="secondary-column">
            ${renderDecisionCheck(page)}
            <section class="panel principle-card"><h2>${escapeHtml(getPrinciple(state.currentDate).title)}</h2><p>${escapeHtml(getPrinciple(state.currentDate).text)}</p></section>
          </aside>
        </div>
      </details>
    </main>
    ${renderSharedItems()}
    <p class="footer-note">Local Decision Checks are heuristics, not research. Live research is AI-generated, may be incomplete, and is not professional advice.</p>
  </div>`;
  renderStatus();
}

function openDialog(dialog, renderer) {
  renderer();
  if (!dialog.open) dialog.showModal();
}

function selectedShareContent() {
  return allShareItems().filter((_item, index) => selectedShareIndexes.has(index));
}

function tokenString() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hashToken(token) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function rememberManagedLink(id, url, type) {
  managedLinks[id] = { url, type };
  try {
    localStorage.setItem(`planner_managed_links_${cloudSession.user.id}`, JSON.stringify(managedLinks));
  } catch (error) {
    console.error("Could not save the share URL on this device.", error);
    showToast("Link created, but this device could not remember it. Copy it now.");
  }
}

function loadManagedLinks(userId) {
  if (!userId) return {};
  try {
    return JSON.parse(localStorage.getItem(`planner_managed_links_${userId}`) || "{}");
  } catch (error) {
    console.error("Could not read saved share links.", error);
    return {};
  }
}

async function refreshShareAssets() {
  shareError = "";
  if (!cloudSession || !activeOwnerId || activeRole === "viewer") {
    shareAssets = { invites: [], publicLinks: [] };
    return;
  }
  try {
    const client = await getClient();
    const [inviteResult, publicResult] = await Promise.all([
      client.from("shared_invites").select("id,target_email,scope,role,created_at,revoked_at")
        .eq("owner_id", activeOwnerId).order("created_at", { ascending: false }),
      client.from("public_share_links").select("id,title,created_at,revoked_at")
        .eq("owner_id", activeOwnerId).order("created_at", { ascending: false })
    ]);
    if (inviteResult.error) throw inviteResult.error;
    if (publicResult.error) throw publicResult.error;
    shareAssets = { invites: inviteResult.data || [], publicLinks: publicResult.data || [] };
  } catch (error) {
    shareError = error.message || "Could not load invitation and link management.";
  }
}

async function submitInvite(form) {
  if (!cloudSession || !canEdit()) throw new Error("Sign in as the calendar owner to create an invitation.");
  const email = String(new FormData(form).get("email") || "").trim().toLowerCase();
  const scopeChoice = String(new FormData(form).get("scope") || "calendar_view");
  const scope = scopeChoice === "items" ? "items" : "calendar";
  const role = scopeChoice === "calendar_edit" ? "editor" : "viewer";
  const payload = scope === "items" ? selectedShareContent() : [];
  if (scope === "items" && !payload.length) throw new Error("Select at least one event, task, or saved Decision Check.");
  const token = tokenString();
  const client = await getClient();
  if (scope === "calendar" && activeOwnerId === cloudSession.user.id &&
      !cloudCalendars.some((calendar) => calendar.ownerId === activeOwnerId)) {
    const upload = await client.from("planner_data").insert({ owner_id: activeOwnerId, state: state });
    if (upload.error) throw upload.error;
  }
  const result = await client.rpc("create_planner_invite", {
    p_invite_token_hash: await hashToken(token),
    p_target_email: email,
    p_scope: scope,
    p_role: role,
    p_payload: payload
  });
  if (result.error) throw result.error;
  const data = Array.isArray(result.data) ? result.data[0] : result.data;
  const id = typeof data === "string" ? data : data && data.id;
  if (!id) throw new Error("Invitation was created without a link identifier. Check the database migration.");
  const url = new URL(location.href);
  url.searchParams.delete("invite");
  url.searchParams.delete("share");
  url.searchParams.set("invite", token);
  rememberManagedLink(id, url.toString(), "invite");
  if (scope === "calendar" && !cloudSyncEnabled) await refreshCloud(activeOwnerId);
  await refreshShareAssets();
  renderShareDialog();
  showToast(`Invite link created for ${email}. Copy it and send it yourself.`);
}

async function createPublicLink() {
  const content = selectedShareContent();
  if (!content.length) throw new Error("Select at least one event, task, or saved Decision Check.");
  const token = tokenString();
  const title = `${content.length} shared planner item${content.length === 1 ? "" : "s"}`;
  const client = await getClient();
  const result = await client.rpc("create_public_share", {
    p_share_token_hash: await hashToken(token),
    p_title: title,
    p_content: content
  });
  if (result.error) throw result.error;
  const data = Array.isArray(result.data) ? result.data[0] : result.data;
  const id = typeof data === "string" ? data : data && data.id;
  if (!id) throw new Error("Public link was created without a link identifier. Check the database migration.");
  const url = new URL(location.href);
  url.searchParams.delete("invite");
  url.searchParams.delete("share");
  url.searchParams.set("share", token);
  rememberManagedLink(id, url.toString(), "public");
  await refreshShareAssets();
  renderShareDialog();
  showToast("Read-only link created. Anyone with it can see these selected items.");
}

async function revokeLink(type, id) {
  const client = await getClient();
  const result = type === "invite"
    ? await client.rpc("revoke_planner_invite", { p_invite_id: id })
    : await client.rpc("revoke_public_share", { p_share_id: id });
  if (result.error) throw result.error;
  await refreshShareAssets();
  renderShareDialog();
  showToast(type === "invite" ? "Invitation revoked." : "Public link revoked.");
}

async function copyText(value) {
  if (!value) {
    showToast("This device no longer has the original link. Create a new share link.");
    return;
  }
  try {
    await navigator.clipboard.writeText(value);
    showToast("Share link copied.");
  } catch (error) {
    console.error("Clipboard copy failed.", error);
    window.prompt("Copy this share link:", value);
  }
}

function buildReport() {
  const page = getPage();
  const check = page.checkPane;
  const currentReviewSubject = check.reviewSubject || check.subject || check.scanValue || "Current day";
  const subject = currentReviewSubject;
  const currentReview = {
    reviewMode: check.reviewMode,
    retrievedAt: check.retrievedAt,
    sources: check.sources
  };
  const reviewText = (item) => {
    const lines = [`Review type: ${reviewModeLabel(item)}`];
    if (isResearchReview(item)) {
      lines.push(
        "Freshness: Sources may lag or omit relevant information; retrieval time does not guarantee coverage through today.",
        "Sources:",
        ...item.sources.map((source) => `- [${source.id}] ${source.title} — ${source.url}${source.date ? ` (published ${source.date})` : ""}${source.lastUpdated ? ` (updated ${source.lastUpdated})` : ""}`)
      );
    }
    return lines.join("\n");
  };
  const previous = [];
  Object.keys(state.pages).sort().reverse().forEach((date) => {
    if (date === state.currentDate) return;
    (state.pages[date].checkPane.loggedChecks || []).forEach((item) => {
      if (item.subject.toLowerCase().includes(subject.toLowerCase())) {
        previous.push(`${date}: ${item.subject} [${item.verdict}; ${reviewModeLabel(item)}]`);
      }
    });
  });
  return [
    "THE PRINCIPLED PLANNER — DECISION CHECK REPORT",
    `Date: ${formatDate(state.currentDate)} (${state.currentDate})`,
    `Lens: ${(check.reviewTab || check.tab) === "policy" ? "Person / policy / event" : "Company / product / model / link"}`,
    `Subject: ${currentReviewSubject}`,
    `Verdict: ${check.verdict}`,
    reviewText(currentReview),
    "",
    "REVIEW READOUT:",
    check.readout,
    "",
    "HISTORY IN CONTEXT:",
    previous.length ? previous.join("\n") : "No prior matching checks.",
    "",
    `SAVED CHECKS ON ${state.currentDate}:`,
    check.loggedChecks.length
      ? check.loggedChecks.map((item) => `- ${item.subject} (${item.verdict}; ${reviewModeLabel(item)}): ${item.notes || ""}\n${reviewText(item)}`).join("\n")
      : "None."
  ].join("\n");
}

function downloadText(filename, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1200);
}

function exportBackup() {
  downloadText(`principled-planner-${todayIso()}.json`, JSON.stringify(state, null, 2), "application/json");
  showToast("Planner backup downloaded.");
}

function researchFailureMessage(error) {
  const status = Number(error && error.context && error.context.status) || 0;
  const message = String(error && error.message || "");
  if (status === 401) return "Your Supabase session is no longer valid. Sign in again, then retry.";
  if (status === 403) return "Live research needs a verified account and an allowed app origin.";
  if (status === 404) return "The Decision Check research function is not deployed to this Supabase project.";
  if (status === 429) return "The daily research allowance or provider rate limit was reached. Try again later.";
  if (status === 503) return "The research function, usage-limit migration, or provider key is not configured.";
  if (status >= 500) return "The research provider failed to return a usable cited review.";
  if (message.includes("verifiable cited review")) return "The provider returned no verifiable citations. No new review was saved.";
  if (message.includes("unsupported freshness claim")) return "The provider returned an unsupported freshness claim. No new review was saved.";
  if (message.includes("active planner or account changed")) return "The active planner or account changed before the review finished. Nothing was saved.";
  return "Could not reach live research. No new review was created; the previous readout is unchanged.";
}

async function researchCheck(page) {
  const check = page.checkPane;
  const subject = check.subject.trim();
  const reference = check.scanValue.trim();
  const requestTab = check.tab;
  if (!subject && !reference) {
    researchError = "Enter a subject or reference before requesting live research.";
    render();
    return;
  }
  if (!configured()) {
    researchError = "Live research needs a configured Supabase project and a deployed Decision Check function.";
    render();
    return;
  }
  if (!cloudSession) {
    researchError = "Sign in to a configured Supabase account before requesting live research.";
    render();
    return;
  }
  if (!navigator.onLine) {
    researchError = "Reconnect to request live research. No offline heuristic was substituted.";
    render();
    return;
  }

  const requestState = state;
  const requestUserId = cloudSession.user.id;
  researchPending = true;
  researchError = "";
  render();
  try {
    const client = await getClient();
    const result = await client.functions.invoke("decision-research", {
      body: { subject, reference, lens: requestTab }
    });
    if (result.error) throw result.error;
    const data = result.data;
    const readout = String(data && data.readout || "").trim();
    const review = cleanReview({
      reviewMode: "research",
      retrievedAt: data && data.retrievedAt,
      sources: data && data.sources
    });
    const citations = Array.from(readout.matchAll(/\[(\d+)\]/g)).map((match) => Number(match[1]));
    const sourceIds = new Set(review.sources.map((source) => source.id));
    if (!isResearchReview(review) || !readout || readout.length > 4000 ||
      !citations.length || citations.some((id) => !sourceIds.has(id))) {
      throw new Error("The provider did not return a verifiable cited review.");
    }
    if (/\b(?:as of|current through|through|up to)\s+(?:today|now|the current date|current date)\b|\bup[- ]to[- ]date\b/i.test(readout)) {
      throw new Error("The provider returned an unsupported freshness claim.");
    }
    if (state !== requestState || !cloudSession || cloudSession.user.id !== requestUserId) {
      throw new Error("The active planner or account changed before the review finished.");
    }

    check.reviewMode = "research";
    check.retrievedAt = review.retrievedAt;
    check.sources = review.sources;
    check.reviewSubject = subject || reference;
    check.reviewTab = requestTab;
    check.readout = readout;
    check.verdict = ["Awaiting Review", "Aligned", "Mixed / Watch", "Extractive"].includes(data.verdict)
      ? data.verdict
      : "Awaiting Review";
    check.overrideMode = false;
    save();
    showToast("Cited web research is ready. Check its sources and dates.");
  } catch (error) {
    console.error("Live Decision Check failed.", error);
    researchError = researchFailureMessage(error);
  } finally {
    researchPending = false;
    render();
  }
}

function localCheck(page) {
  const check = page.checkPane;
  const subject = `${check.subject} ${check.scanValue}`.trim().toLowerCase();
  if (!subject && !attachedPhotoName) {
    showToast("Enter a subject or attach a photo first.");
    return;
  }
  if (/\b(credit union|co-?op|cooperative|library|commons|fair trade|open source|b corp)\b/i.test(subject)) {
    check.verdict = "Aligned";
    check.readout = "Some words in this entry are commonly associated with member or commons stewardship. Verify ownership, fee schedules, independent audits, and local accountability.";
  } else if (/\b(nestl[eé]|payday|shell|extractive|monopoly|sweatshop|oil|sanction|cartel)\b/i.test(subject)) {
    check.verdict = "Extractive";
    check.readout = "A keyword triggered a high-scrutiny prompt. Check supply-chain transparency, water and labor disputes, lock-in pricing, and lobbying conflicts before drawing a conclusion.";
  } else if (/https?:|www\.|\.com\b|\.org\b/i.test(subject)) {
    check.verdict = "Mixed / Watch";
    check.readout = "A link was entered. Check who owns the domain, data practices, dark patterns, and whether an open alternative exists.";
  } else {
    check.verdict = "Mixed / Watch";
    check.readout = "No local keyword signal matched. Verify ownership, labor disclosures, repairability, and primary sources before committing.";
  }
  if (check.tab === "policy") check.readout = `Policy / public-figure lens: ${check.readout}`;
  if (attachedPhotoName) check.readout += " The attached photo was not analyzed and stays on this device.";
  check.reviewMode = "local";
  check.retrievedAt = "";
  check.sources = [];
  check.reviewSubject = check.subject.trim() || check.scanValue.trim() || "Photo check (not analyzed)";
  check.reviewTab = check.tab;
  researchError = "";
  save();
  render();
  showToast("Local principle prompt ready. Verify the facts independently.");
}

function logCheck() {
  const page = getPage();
  const check = page.checkPane;
  const subject = (check.reviewSubject || check.subject || check.scanValue).trim() ||
    (attachedPhotoName ? "Photo check (not analyzed)" : "");
  if (!subject) {
    showToast("Enter a subject or run a local check first.");
    return;
  }
  check.loggedChecks.unshift({
    id: crypto.randomUUID ? crypto.randomUUID() : `check-${Date.now()}`,
    kind: check.reviewTab === "policy" ? "Person / policy" : "Company / product",
    subject,
    verdict: check.verdict,
    notes: check.readout,
    reviewMode: check.reviewMode,
    retrievedAt: check.retrievedAt,
    sources: check.sources,
    reviewSubject: subject,
    reviewTab: check.reviewTab,
    archivedDate: state.currentDate,
    savedAt: new Date().toISOString()
  });
  check.subject = "";
  check.scanValue = "";
  attachedPhotoName = "";
  save();
  render();
  showToast(`Decision Check saved to ${state.currentDate}.`);
}

function downloadReport() {
  downloadText(`planner-report-${state.currentDate}.txt`, buildReport(), "text/plain;charset=utf-8");
  showToast("Report downloaded.");
}

function prepareEmail() {
  const subject = encodeURIComponent(`Principle report — ${state.currentDate}`);
  const body = encodeURIComponent(buildReport().slice(0, 6000));
  location.href = `mailto:?subject=${subject}&body=${body}`;
  showToast("Opened your email app with a report draft. Nothing was sent.");
}

function nextDate(direction) {
  if (state.pageMode === "month") state.currentDate = shiftMonth(state.currentDate, direction);
  else if (state.pageMode === "year") state.currentDate = shiftMonth(state.currentDate, direction * 12);
  else if (state.pageMode === "week") state.currentDate = shiftDate(state.currentDate, direction * 7);
  else state.currentDate = shiftDate(state.currentDate, direction);
  attachedPhotoName = "";
  getPage();
  save();
  render();
}

function setCurrentDate(date) {
  if (!validDate(date)) return;
  state.currentDate = date;
  state.pageMode = "day";
  attachedPhotoName = "";
  getPage();
  save();
  render();
}

function handleAppClick(event) {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const action = button.dataset.action;
  if (action === "open-account") openDialog(accountDialog, renderAccountDialog);
  else if (action === "open-share") {
    selectedShareIndexes = new Set();
    openDialog(shareDialog, renderShareDialog);
    refreshShareAssets().then(renderShareDialog);
  } else if (action === "open-archive") {
    archiveSearch = "";
    archiveDate = "";
    openDialog(archiveDialog, renderArchiveDialog);
  } else if (action === "step") nextDate(Number(button.dataset.step));
  else if (action === "today") setCurrentDate(todayIso());
  else if (action === "mode") {
    state.pageMode = button.dataset.mode;
    save();
    render();
  } else if (action === "jump-date") setCurrentDate(button.dataset.date);
  else if (action === "horizon") {
    state.horizonYears = Number(button.dataset.horizon);
    save();
    render();
  } else if (action === "toggle-about") {
    archiveAboutOpen = !archiveAboutOpen;
    render();
  } else if (action === "check-tab") {
    if (!canEdit()) return;
    getPage().checkPane.tab = button.dataset.tab;
    save();
    render();
  } else if (action === "toggle-verdict") {
    if (!canEdit()) return;
    getPage().checkPane.overrideMode = !getPage().checkPane.overrideMode;
    save();
    render();
  } else if (action === "log-check") logCheck();
  else if (action === "remove-photo") {
    attachedPhotoName = "";
    render();
  } else if (action === "report-download") downloadReport();
  else if (action === "report-email") prepareEmail();
  else if (action === "remove-task") {
    if (!canEdit()) return;
    const page = getPage();
    page.todos = page.todos.filter((task) => task.id !== button.dataset.taskId);
    save();
    render();
  } else if (action === "remove-goal") {
    if (!canEdit()) return;
    state.multiYearPlans = state.multiYearPlans.filter((plan) => plan.id !== button.dataset.goalId);
    save();
    render();
  }
}

async function handleDocumentClick(event) {
  const citationLink = event.target.closest && event.target.closest("a.source-citation");
  if (citationLink) {
    const sourceId = decodeURIComponent(new URL(citationLink.href).hash.slice(1));
    const source = document.getElementById(sourceId);
    const details = source && source.closest("details.source-details");
    if (details) details.open = true;
    return;
  }
  const button = event.target.closest("[data-action]");
  if (!button || app.contains(button)) return;
  const action = button.dataset.action;
  try {
    if (action === "close-account") accountDialog.close();
    else if (action === "close-share") shareDialog.close();
    else if (action === "close-archive") archiveDialog.close();
    else if (action === "jump-date") {
      setCurrentDate(button.dataset.date);
      archiveDialog.close();
    }
    else if (action === "resend-confirmation") await resendConfirmationEmail();
    else if (action === "toggle-auth") {
      const emailInput = accountDialog.querySelector("#account-email");
      if (emailInput) accountEmail = emailInput.value.trim();
      accountMode = accountMode === "signup" ? "signin" : "signup";
      accountError = "";
      renderAccountDialog();
    } else if (action === "export-backup") exportBackup();
    else if (action === "import-backup") document.getElementById("import-file").click();
    else if (action === "install-app") {
      if (!installPrompt) return;
      installPrompt.prompt();
      await installPrompt.userChoice;
      installPrompt = null;
      renderAccountDialog();
    } else if (action === "signout") {
      const client = await getClient();
      const result = await client.auth.signOut();
      if (result.error) throw result.error;
      await handleSessionChange(null);
      accountDialog.close();
      showToast("Signed out. Your planner remains on this device.");
      render();
    } else if (action === "sync-local") {
      const client = await getClient();
      activeOwnerId = cloudSession.user.id;
      activeRole = "owner";
      const result = await client.from("planner_data").upsert(
        { owner_id: activeOwnerId, state },
        { onConflict: "owner_id" }
      );
      if (result.error) throw result.error;
      cloudSyncEnabled = true;
      cloudState = "synced";
      cloudMessage = "This device's planner was uploaded to your private cloud calendar.";
      await refreshCloud(activeOwnerId);
      renderAccountDialog();
      showToast("Local planner synced to your private cloud.");
    } else if (action === "refresh-cloud") {
      await refreshCloud();
      renderAccountDialog();
    } else if (action === "create-public") {
      await createPublicLink();
    } else if (action === "copy-link") {
      await copyText(button.dataset.url);
    } else if (action === "revoke-invite" || action === "revoke-public") {
      await revokeLink(action === "revoke-invite" ? "invite" : "public", button.dataset.id);
    }
  } catch (error) {
    console.error(`Action "${action}" failed.`, error);
    if (accountDialog.open) {
      accountError = error.message || "The action failed.";
      renderAccountDialog();
    } else if (shareDialog.open) {
      shareError = error.message || "The sharing action failed.";
      renderShareDialog();
    } else {
      showToast(error.message || "The action failed. Your local planner is unchanged.");
    }
  }
}

function handleDocumentInput(event) {
  const target = event.target;
  if (target.matches("[data-hour]")) {
    if (!canEdit()) return;
    getPage().blocks[target.dataset.hour] = target.value;
    save();
  } else if (target.matches("[data-notes]")) {
    if (!canEdit()) return;
    getPage().notes = target.value;
    const count = target.closest(".panel").querySelector(".notes-count");
    if (count) count.textContent = `${target.value.length}/12000`;
    save();
  } else if (target.matches("[data-check-subject]")) {
    if (!canEdit()) return;
    getPage().checkPane.subject = target.value;
    save();
  } else if (target.matches("[data-check-scan]")) {
    if (!canEdit()) return;
    getPage().checkPane.scanValue = target.value;
    save();
  } else if (target.matches("[data-archive-search]")) {
    archiveSearch = target.value;
    const cursor = target.selectionStart;
    renderArchiveDialog();
    const search = archiveDialog.querySelector("[data-archive-search]");
    search.focus();
    search.setSelectionRange(cursor, cursor);
  }
}

async function handleDocumentChange(event) {
  const target = event.target;
  if (target.matches("[data-action='toggle-task']")) {
    if (!canEdit()) return;
    const task = getPage().todos.find((item) => item.id === target.dataset.taskId);
    if (task) task.done = target.checked;
    save();
    render();
  } else if (target.matches("[data-share-index]")) {
    const index = Number(target.dataset.shareIndex);
    if (target.checked) selectedShareIndexes.add(index);
    else selectedShareIndexes.delete(index);
    renderShareDialog();
  } else if (target.matches("[data-archive-date]")) {
    archiveDate = target.value;
    renderArchiveDialog();
  } else if (target.id === "verdict-select") {
    getPage().checkPane.verdict = target.value;
    save();
    render();
  } else if (target.id === "check-mode") {
    getPage().checkPane.requestMode = target.value === "research" ? "research" : "local";
    researchError = "";
    save();
    render();
  } else if (target.id === "photo-input" && target.files && target.files[0]) {
    attachedPhotoName = target.files[0].name;
    render();
  } else if (target.id === "calendar-picker" || target.id === "account-calendar-picker") {
    const choice = cloudCalendars.find((calendar) => calendar.ownerId === target.value);
    if (choice) {
      activeOwnerId = choice.ownerId;
      activeRole = choice.role;
      state = normalizeState(choice.state);
      cloudSyncEnabled = choice.role !== "viewer";
      cloudState = "synced";
      cloudMessage = choice.role === "viewer"
        ? "Viewing a shared calendar. Changes are disabled."
        : "Calendar loaded from your private cloud.";
      localSave();
      render();
      if (accountDialog.open) renderAccountDialog();
      if (shareDialog.open) {
        await refreshShareAssets();
        renderShareDialog();
      }
    } else if (cloudSession && target.value === cloudSession.user.id) {
      activeOwnerId = cloudSession.user.id;
      activeRole = "owner";
      state = readAccountLocal(cloudSession.user.id, cloudSession.user.id) || state;
      cloudSyncEnabled = false;
      cloudState = "local";
      cloudMessage = "This is your local planner. Choose Sync local planner to cloud to upload it.";
      localSave();
      render();
      if (accountDialog.open) renderAccountDialog();
      if (shareDialog.open) {
        await refreshShareAssets();
        renderShareDialog();
      }
    }
  } else if (target.id === "import-file" && target.files && target.files[0]) {
    try {
      state = normalizeState(JSON.parse(await target.files[0].text()));
      activeOwnerId = "";
      cloudSyncEnabled = false;
      save();
      render();
      showToast("Backup imported to this device. Review it before syncing.");
    } catch (error) {
      console.error("Backup import failed.", error);
      showToast("That file could not be imported as a planner backup.");
    } finally {
      target.value = "";
    }
  }
}

async function handleDocumentSubmit(event) {
  const form = event.target;
  if (!form.matches("form")) return;
  event.preventDefault();
  try {
    if (form.id === "todo-form") {
      if (!canEdit()) return;
      const input = form.querySelector("#todo-input");
      const text = input.value.trim();
      if (!text) return;
      getPage().todos.push({
        id: crypto.randomUUID ? crypto.randomUUID() : `task-${Date.now()}`,
        text,
        done: false
      });
      save();
      render();
    } else if (form.id === "plan-form") {
      if (!canEdit()) return;
      const data = new FormData(form);
      const goal = String(data.get("goal") || form.querySelector("#plan-goal").value).trim();
      if (!goal) return showToast("Add a goal before saving an anchor.");
      state.multiYearPlans.unshift({
        id: crypto.randomUUID ? crypto.randomUUID() : `goal-${Date.now()}`,
        year: Number(state.currentDate.slice(0, 4)),
        horizon: state.horizonYears,
        pillar: String(form.querySelector("#plan-pillar").value || "Stewardship").trim(),
        goal,
        status: "Planned"
      });
      save();
      render();
    } else if (form.id === "check-form") {
      const page = getPage();
      if (page.checkPane.requestMode === "research") await researchCheck(page);
      else localCheck(page);
    } else if (form.id === "account-form") {
      accountError = "";
      accountNotice = "";
      const data = new FormData(form);
      const email = String(data.get("email") || "").trim();
      accountEmail = email;
      const password = String(data.get("password") || "");
      const client = await getClient();
      if (form.dataset.authMode === "signup") {
        const result = await client.auth.signUp({
          email,
          password,
          options: { emailRedirectTo: location.href }
        });
        if (result.error) throw result.error;
        if (!result.data.session) {
          emailConfirmationPending = true;
          accountNotice = "Account created. Confirm your email before signing in. Check your inbox or request a fresh link below; click the newest confirmation link.";
          renderAccountDialog();
        } else {
          cloudSession = result.data.session;
          await handleSessionChange(cloudSession);
          renderAccountDialog();
        }
      } else {
        const result = await client.auth.signInWithPassword({ email, password });
        if (result.error && isEmailNotConfirmedError(result.error)) {
          emailConfirmationPending = true;
          accountError = "This email has not been confirmed. Resend a confirmation email below, then click the newest link.";
          renderAccountDialog();
          return;
        }
        if (result.error) throw result.error;
        emailConfirmationPending = false;
        accountEmail = "";
        cloudSession = result.data.session;
        await handleSessionChange(cloudSession);
        renderAccountDialog();
      }
    } else if (form.id === "invite-form") {
      await submitInvite(form);
    }
  } catch (error) {
    if (form.id !== "account-form") console.error(`Form "${form.id}" failed.`, error);
    if (form.id === "account-form") {
      accountError = error.message || "Sign-in failed.";
      renderAccountDialog();
    } else if (form.id === "invite-form") {
      shareError = error.message || "Invitation failed.";
      renderShareDialog();
    } else {
      showToast(error.message || "Could not save that change.");
    }
  }
}

function onOnline() {
  if (cloudSession && cloudSyncEnabled) {
    cloudState = "saving";
    cloudMessage = "Connection restored. Syncing your latest changes…";
    renderStatus();
    syncCurrentState();
  } else if (!cloudSession && configured()) {
    cloudState = "local";
    cloudMessage = "Online. Sign in to use optional cloud sync and sharing.";
    renderStatus();
  }
  render();
}

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("./sw.js").catch((error) => {
    console.error("The app shell could not be cached for offline use.", error);
  });
}

function setupInstallPrompt() {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    installPrompt = event;
    if (accountDialog.open) renderAccountDialog();
  });
  window.addEventListener("appinstalled", () => {
    installPrompt = null;
    showToast("The planner is installed on this device.");
    if (accountDialog.open) renderAccountDialog();
  });
}

app.addEventListener("click", handleAppClick);
document.addEventListener("click", handleDocumentClick);
document.addEventListener("input", handleDocumentInput);
document.addEventListener("change", handleDocumentChange);
document.addEventListener("submit", handleDocumentSubmit);
window.addEventListener("online", onOnline);
window.addEventListener("offline", () => {
  if (cloudSession) {
    cloudState = "offline";
    cloudMessage = "Saved locally. Cloud sync will resume when you reconnect.";
    renderStatus();
  }
  render();
});

render();
registerServiceWorker();
setupInstallPrompt();
initializeCloud();
